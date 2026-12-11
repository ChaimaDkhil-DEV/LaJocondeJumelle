import { ThemeProvider } from '@mui/material/styles';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/api/settings';
import type { Me } from '../../src/api/types';
import { routes } from '../../src/app/routes';
import { createAppTheme } from '../../src/app/theme';
import { ToastProvider } from '../../src/components/Toast';
import { FakeMediaRecorder, installFakeMedia } from '../mocks/media-recorder';

/**
 * 023 (D4, D6) : page d'une catégorie de l'accueil vocal, la même pour les quatre boutons (« Enseignement » compris
 * depuis le 11 décembre 2026). Groupes à gauche, profils à droite, barre « Envoyer à » et message vocal en deux appuis ;
 * « + Groupe » et « Nom » pour le seul super administrateur.
 */

vi.mock('socket.io-client', () => ({ io: () => ({ on() { return this; }, disconnect() { return this; } }) }));
const outbox = new Map<string, { id: string; payload: Record<string, unknown>; categoryName: string }>();
vi.mock('idb-keyval', () => ({
  createStore: () => 'store',
  get: async (key: string) => outbox.get(key),
  set: async (key: string, value: never) => void outbox.set(key, value),
  del: async (key: string) => void outbox.delete(key),
  values: async () => [...outbox.values()],
}));

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const apiError = (status: number, code: string, message = 'Refusé.', details?: unknown) => json(status, { error: { code, message, details } });

const TEACHER: Me = {
  id: 'u1',
  username: 'enseignante',
  displayName: 'Mme Durand',
  jobTitle: null,
  role: 'EMPLOYEE',
  permissions: [],
  mustChangePassword: false,
  isTeacher: true,
  isSupervisor: false,
  voiceHomeButtons: ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'],
};
const SUPER_ADMIN: Me = { ...TEACHER, id: 'sa', displayName: 'Direction', role: 'SUPER_ADMIN', isTeacher: false };

const DIRECTORY = {
  categoryId: 'c1',
  groups: [
    { id: 'g-dir', name: 'Direction', memberIds: ['p-samir', 'p-leila'] },
    { id: 'g-sec', name: 'Secrétariat', memberIds: ['p-meriem'] },
    { id: 'g-vide', name: 'Vie scolaire', memberIds: [] as string[] },
  ],
  profiles: [
    { id: 'p-samir', displayName: 'Samir Ben Salah', jobTitle: 'Directeur' },
    { id: 'p-leila', displayName: 'Leïla Trabelsi', jobTitle: null },
    { id: 'p-meriem', displayName: 'Meriem Chaabane', jobTitle: 'Secrétaire générale' },
    { id: 'p-walid', displayName: 'Walid Ayari', jobTitle: 'Économe' },
  ],
};

/** Comptes du personnel (GET /api/admin/users) : Samir et Leïla sont dans la catégorie, Nadia non. */
const inCategory = [{ id: 'c1', name: 'Administration' }];
const STAFF = [
  { id: 'p-nadia', displayName: 'Nadia Gharbi', jobTitle: 'Comptable', role: 'EMPLOYEE', active: true, recipientCategories: [] },
  { id: 'p-samir', displayName: 'Samir Ben Salah', jobTitle: 'Directeur', role: 'ADMIN', active: true, recipientCategories: inCategory },
  { id: 'p-leila', displayName: 'Leïla Trabelsi', jobTitle: null, role: 'ADMIN', active: true, recipientCategories: inCategory },
  { id: 'p-parti', displayName: 'Ancien Employé', jobTitle: null, role: 'EMPLOYEE', active: false, recipientCategories: [] },
];
/** Membres complets du groupe : Nadia en fait partie sans être dans la catégorie, la page ne la montre donc pas. */
const ADMIN_GROUPS = [
  { id: 'g-dir', name: 'Direction', homeButton: 'ADMINISTRATION', members: [{ id: 'p-samir', displayName: 'Samir Ben Salah' }, { id: 'p-nadia', displayName: 'Nadia Gharbi' }] },
];

interface Setup {
  me?: Me;
  staff?: () => Response;
  directory?: () => unknown;
  /** Réponses successives de POST /api/requests (la dernière est répétée). */
  responses?: (() => Response | Promise<Response>)[];
  groups?: (method: string, url: string, body: Record<string, unknown>) => Response;
  settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>;
}

function renderPage(path = '/vocal/administration', setup: Setup = {}) {
  const requests: Record<string, unknown>[] = [];
  const groupCalls: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const urls: string[] = [];
  const responses = [...(setup.responses ?? [() => json(201, { id: 'r1' })])];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      urls.push(`${method} ${url}`);
      if (url === '/api/auth/me') return json(200, setup.me ?? TEACHER);
      if (url === '/api/settings/client') return json(200, { ...DEFAULT_CLIENT_SETTINGS, teacherVoiceHomeEnabled: true, ...setup.settings });
      if (url === '/api/categories/home-buttons')
        return json(200, ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING', 'TEACHING'].map((button, i) => ({ button, categoryId: `c${i + 1}`, available: true })));
      if (url.endsWith('/directory')) {
        const result = setup.directory ? setup.directory() : DIRECTORY;
        return result instanceof Response ? result : json(200, result);
      }
      if (url === '/api/files') return json(201, { id: 'f1', kind: 'VOICE', mimeType: 'audio/mp4', sizeBytes: 5, durationSeconds: 5 });
      if (url === '/api/requests' && method === 'POST') {
        requests.push(JSON.parse(init.body as string) as Record<string, unknown>);
        return (responses.length > 1 ? responses.shift()! : responses[0]!)();
      }
      if (url.startsWith('/api/admin/users')) return setup.staff ? setup.staff() : json(200, { items: STAFF, nextCursor: null });
      if (url === '/api/admin/coverage/groups' && method === 'GET') return json(200, ADMIN_GROUPS);
      if (url.startsWith('/api/admin/coverage/groups')) {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        groupCalls.push({ method, url, body });
        return setup.groups ? setup.groups(method, url, body) : json(200, []);
      }
      if (url.includes('/api/notifications')) return json(200, { items: [], nextCursor: null, unreadTotal: 0 });
      return apiError(404, 'NOT_FOUND', 'Introuvable.');
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: ['/profil', path], initialIndex: 1 });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider theme={createAppTheme('light')}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { requests, groupCalls, urls, router };
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const groups = () => screen.getByRole('group', { name: 'Groupes' });
const profiles = () => screen.getByRole('group', { name: 'Profils' });
const group = (name: RegExp) => within(groups()).getByRole('button', { name });
const profile = (name: RegExp) => within(profiles()).getByRole('button', { name });
const names = () => within(profiles()).queryAllByRole('button').map((b) => b.getAttribute('data-name'));
const target = () => screen.getByTestId('voice-target').textContent;
const micButton = () => screen.getByTestId('voice-message-button');
const lastRecorder = () => FakeMediaRecorder.instances.at(-1)!;
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

async function opened(path?: string, setup?: Setup) {
  const view = renderPage(path, setup);
  await screen.findByRole('group', { name: 'Profils' });
  return view;
}

async function record(u: ReturnType<typeof user>, ms = 5_000) {
  await u.click(micButton());
  await waitFor(() => expect(micButton()).toHaveTextContent('Enregistrement… touchez pour envoyer'));
  await tick(ms);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  outbox.clear();
  installFakeMedia({ supportedTypes: ['audio/mp4'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Page d’une catégorie : groupes et profils', () => {
  it.each([
    ['/vocal/administration', 'Administration', 'ADMINISTRATION', 'rgb(10, 18, 188)'],
    ['/vocal/surveillance', 'Surveillance', 'SURVEILLANCE', 'rgb(168, 66, 12)'],
    ['/vocal/cleaning', 'Femme de ménage', 'CLEANING', 'rgb(134, 40, 143)'],
    ['/vocal/enseignement', 'Enseignement', 'TEACHING', 'rgb(11, 107, 94)'],
  ])('%s : titre, couleur et annuaire de la catégorie, sans enregistrer à l’ouverture', async (path, title, button, color) => {
    const { urls } = await opened(path);
    const heading = screen.getByRole('heading', { level: 1, name: title });
    expect(getComputedStyle(heading.closest('header')!).backgroundColor).toBe(color);
    expect(urls).toContain(`GET /api/categories/home-buttons/${button}/directory`);
    expect(FakeMediaRecorder.instances).toHaveLength(0);
  });

  it('« Tous » d’abord avec le nombre de personnes, puis les groupes ; tous les profils, nom et fonction', async () => {
    await opened();
    expect(within(groups()).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Tous4 personnes',
      'Direction2 personnes',
      'Secrétariat1 personne',
      'Vie scolaire0 personne',
    ]);
    expect(group(/^Tous/)).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toEqual(['Samir Ben Salah', 'Leïla Trabelsi', 'Meriem Chaabane', 'Walid Ayari']);
    expect(profile(/Samir/)).toHaveTextContent('Directeur');
    expect(target()).toBe('Envoyer à : Tous les groupes');
  });

  it('choisir un groupe filtre les profils et change le destinataire', async () => {
    await opened();
    await user().click(group(/Direction/));
    expect(group(/Direction/)).toHaveAttribute('aria-pressed', 'true');
    expect(group(/^Tous/)).toHaveAttribute('aria-pressed', 'false');
    expect(names()).toEqual(['Samir Ben Salah', 'Leïla Trabelsi']);
    expect(target()).toBe('Envoyer à : Groupe Direction');
  });

  it('un appui sur un profil en fait le seul destinataire ; un second appui revient au groupe', async () => {
    await opened();
    const u = user();
    await u.click(group(/Direction/));
    await u.click(profile(/Samir/));
    expect(target()).toBe('Envoyer à : Samir Ben Salah');
    await u.click(profile(/Leïla/));
    expect(profile(/Samir/)).toHaveAttribute('aria-pressed', 'false');
    expect(profile(/Leïla/)).toHaveAttribute('aria-pressed', 'true');
    await u.click(profile(/Leïla/));
    expect(target()).toBe('Envoyer à : Groupe Direction');
    await u.click(profile(/Samir/));
    await u.click(group(/^Tous/));
    expect(target()).toBe('Envoyer à : Tous les groupes');
    expect(profile(/Samir/)).toHaveAttribute('aria-pressed', 'false');
  });

  it('groupe vide : « Aucune personne dans ce groupe », envoi impossible', async () => {
    await opened();
    await user().click(group(/Vie scolaire/));
    expect(screen.getByText('Aucune personne dans ce groupe')).toBeVisible();
    expect(micButton()).toBeDisabled();
  });

  it('la flèche revient à l’accueil ; cibles d’au moins 44 px', async () => {
    const { router } = await opened();
    const back = screen.getByRole('button', { name: 'Retour à l’accueil' });
    for (const el of [back, group(/Direction/), profile(/Samir/), micButton()]) {
      expect(parseInt(getComputedStyle(el).minHeight, 10)).toBeGreaterThanOrEqual(44);
    }
    await user().click(back);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('annuaire impossible à lire : message et « Réessayer »', async () => {
    let fail = true;
    renderPage(undefined, { directory: () => (fail ? apiError(500, 'INTERNAL') : DIRECTORY) });
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    fail = false;
    await user().click(retry);
    expect(await screen.findByRole('group', { name: 'Profils' })).toBeVisible();
  });
});

describe('Message vocal en deux appuis', () => {
  it('toute la catégorie : ni groupe ni personne dans l’envoi ; « Message envoyé ✓ », on reste sur la page', async () => {
    const { requests, router } = await opened();
    const u = user();
    await record(u);
    expect(micButton()).toHaveTextContent('0:05');
    await u.click(micButton());
    await waitFor(() => expect(micButton()).toHaveTextContent('Message envoyé ✓'));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ categoryId: 'c1', voiceFileId: 'f1' });
    expect(requests[0]).not.toHaveProperty('groupId');
    expect(requests[0]).not.toHaveProperty('recipientId');
    expect(router.state.location.pathname).toBe('/vocal/administration');
  });

  it('un groupe, puis une personne : la bonne cible à chaque fois, un clientId par message', async () => {
    const { requests } = await opened();
    const u = user();
    await u.click(group(/Direction/));
    await record(u);
    await u.click(micButton());
    await waitFor(() => expect(micButton()).toHaveTextContent('Message envoyé ✓'));
    await u.click(profile(/Samir/));
    expect(micButton()).toHaveTextContent('Message vocal');
    await record(u);
    await u.click(micButton());
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0]).toMatchObject({ groupId: 'g-dir' });
    expect(requests[0]).not.toHaveProperty('recipientId');
    expect(requests[1]).toMatchObject({ recipientId: 'p-samir' });
    expect(requests[1]).not.toHaveProperty('groupId');
    expect(requests[0]!.clientId).not.toBe(requests[1]!.clientId);
  });

  it('second message à la même cible : nouvel enregistrement, nouveau clientId', async () => {
    const { requests } = await opened();
    const u = user();
    for (let i = 0; i < 2; i++) {
      await record(u);
      await u.click(micButton());
      await waitFor(() => expect(micButton()).toHaveTextContent('Message envoyé ✓'));
    }
    expect(new Set(requests.map((r) => r.clientId)).size).toBe(2);
  });

  it('changer de destinataire pendant l’enregistrement le jette et libère le micro', async () => {
    const { requests, urls } = await opened();
    const u = user();
    await record(u);
    await u.click(profile(/Walid/));
    expect(micButton()).toHaveTextContent('Message vocal');
    expect(lastRecorder().state).toBe('inactive');
    await tick(3_000);
    expect(requests).toHaveLength(0);
    expect(urls).not.toContain('POST /api/files');
  });

  it('« Annuler » jette l’enregistrement', async () => {
    const { requests } = await opened();
    const u = user();
    await record(u);
    await u.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(micButton()).toHaveTextContent('Message vocal');
    await tick(2_000);
    expect(requests).toHaveLength(0);
  });

  it('pendant l’envoi, le choix du destinataire est verrouillé et un appui de plus n’envoie rien', async () => {
    let release!: (r: Response) => void;
    const { requests } = await opened(undefined, { responses: [() => new Promise<Response>((resolve) => (release = resolve))] });
    const u = user();
    await record(u);
    await u.click(micButton());
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(micButton()).toHaveTextContent('Envoi en cours…');
    await u.click(micButton());
    expect(profile(/Samir/)).toBeDisabled();
    expect(group(/Direction/)).toBeDisabled();
    await act(async () => release(json(201, { id: 'r1' })));
    await waitFor(() => expect(micButton()).toHaveTextContent('Message envoyé ✓'));
    expect(requests).toHaveLength(1);
    expect(profile(/Samir/)).toBeEnabled();
  });

  it('dès le second appui, avant même l’envoi : destinataires et retour verrouillés, le message ne peut pas se perdre', async () => {
    const { requests } = await opened();
    const u = user();
    await record(u);
    // Vrai navigateur : « stop » arrive un peu après l'appui.
    const rec = lastRecorder();
    const finish = rec.stop.bind(rec);
    rec.stop = () => undefined;
    await u.click(micButton());
    expect(profile(/Walid/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Retour à l’accueil' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull();
    await act(async () => finish());
    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(profile(/Walid/)).toBeEnabled());
  });

  it('message trop court : rien ne part, le choix est de nouveau libre', async () => {
    const { requests } = await opened();
    const u = user();
    await record(u, 100);
    await u.click(micButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/trop court/);
    expect(profile(/Walid/)).toBeEnabled();
    expect(requests).toHaveLength(0);
  });

  it('page quittée pendant l’envoi, puis refus définitif : la personne en est prévenue', async () => {
    let release!: (r: Response) => void;
    const { requests } = await opened(undefined, { responses: [() => new Promise<Response>((resolve) => (release = resolve))] });
    const u = user();
    await u.click(profile(/Samir/));
    await record(u);
    await u.click(micButton());
    await waitFor(() => expect(requests).toHaveLength(1));
    await u.click(screen.getByRole('button', { name: 'Retour à l’accueil' }));
    await screen.findByText('De qui avez-vous besoin ?');
    await act(async () => release(apiError(422, 'RECIPIENT_NOT_ALLOWED')));
    expect(await screen.findByText(/ne peut plus recevoir de message/)).toBeVisible();
  });

  it('après un échec passager, « Nouveau message » enregistre un autre message à la même personne', async () => {
    const { requests } = await opened(undefined, { responses: [() => apiError(500, 'INTERNAL'), () => json(201, { id: 'r2' })] });
    const u = user();
    await record(u);
    await u.click(micButton());
    await u.click(await screen.findByRole('button', { name: 'Nouveau message' }));
    await waitFor(() => expect(micButton()).toHaveTextContent('touchez pour envoyer'));
    await tick(3_000);
    await u.click(micButton());
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.clientId).not.toBe(requests[0]!.clientId);
    // Le premier reste dans la boîte d'envoi.
    expect([...outbox.keys()]).toEqual([requests[0]!.clientId]);
  });

  it('durée maximale : l’enregistrement s’arrête, rien ne part sans un appui', async () => {
    const { requests } = await opened();
    const u = user();
    await record(u, 121_000);
    await waitFor(() => expect(micButton()).toHaveTextContent('Envoyer le message'));
    expect(requests).toHaveLength(0);
    await u.click(micButton());
    await waitFor(() => expect(requests).toHaveLength(1));
  });

  it('échec passager : message gardé avec sa cible dans la boîte d’envoi ; « Réessayer » reprend le même clientId', async () => {
    const { requests } = await opened(undefined, { responses: [() => apiError(500, 'INTERNAL'), () => json(201, { id: 'r1' })] });
    const u = user();
    await u.click(group(/Direction/));
    await record(u);
    await u.click(micButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/conservé dans la boîte d’envoi/);
    const [kept] = [...outbox.values()];
    expect(kept!.payload).toMatchObject({ categoryId: 'c1', groupId: 'g-dir' });
    expect(kept!.categoryName).toBe('Administration · Direction');
    expect(micButton()).toHaveTextContent('Réessayer');
    await u.click(micButton());
    await waitFor(() => expect(micButton()).toHaveTextContent('Message envoyé ✓'));
    expect(requests[1]).toEqual(requests[0]);
    expect(outbox.size).toBe(0);
  });

  it.each([
    ['personne retirée de la catégorie', /Samir/, () => apiError(422, 'RECIPIENT_NOT_ALLOWED'), /ne peut plus recevoir/],
    ['groupe vidé', /Direction/, () => apiError(422, 'NO_CATEGORY_MEMBERS'), /Personne n’est disponible dans ce groupe/],
    ['groupe supprimé', /Direction/, () => apiError(400, 'VALIDATION_ERROR', 'x', { fields: [{ field: 'groupId', message: 'x' }] }), /Ce groupe n’est plus disponible/],
  ])('%s : refus définitif, rien dans la boîte d’envoi, annuaire relu', async (_name, who, response, message) => {
    const { urls } = await opened(undefined, { responses: [response] });
    const u = user();
    await u.click(who.source === 'Samir' ? profile(who) : group(who));
    const reads = () => urls.filter((x) => x.endsWith('/directory')).length;
    const before = reads();
    await record(u);
    await u.click(micButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(outbox.size).toBe(0);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(micButton()).toHaveTextContent('Message vocal');
  });

  it('personne retirée de la catégorie pendant la visite : jamais de repli silencieux vers un envoi plus large', async () => {
    let directory = DIRECTORY;
    const { requests } = await opened(undefined, { directory: () => directory, responses: [() => apiError(422, 'RECIPIENT_NOT_ALLOWED')] });
    const u = user();
    await u.click(profile(/Samir/));
    await record(u);
    directory = { ...DIRECTORY, profiles: DIRECTORY.profiles.slice(1), groups: [] };
    await u.click(micButton());
    await waitFor(() => expect(names()).not.toContain('Samir Ben Salah'));
    expect(screen.getByRole('alert')).toHaveTextContent(/ne peut plus recevoir/);
    expect(target()).toBe('Envoyer à : Samir Ben Salah');
    expect(micButton()).toBeDisabled();
    await u.click(profile(/Walid/));
    expect(micButton()).toBeEnabled();
    expect(requests).toHaveLength(1);
  });

  it.each([
    ['429', () => apiError(429, 'RATE_LIMITED', 'Trop de demandes.')],
    ['401', () => apiError(401, 'UNAUTHENTICATED', 'Session expirée.')],
    ['408', () => apiError(408, 'REQUEST_TIMEOUT', 'Délai dépassé.')],
    ['403', () => apiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Changez votre mot de passe.')],
    ['404', () => apiError(404, 'NOT_FOUND', 'Introuvable.')],
    ['409', () => apiError(409, 'STATE_CHANGED', 'La demande a changé.')],
    ['413', () => apiError(413, 'PAYLOAD_TOO_LARGE', 'Trop volumineux.')],
    ['réponse illisible', () => new Response('<html>pas du JSON</html>', { status: 201 })],
  ])('erreur %s : jamais perdu, gardé dans la boîte d’envoi ; « Réessayer » reprend le même clientId', async (_name, response) => {
    const { requests } = await opened('/vocal/enseignement', { responses: [response, () => json(201, { id: 'r1' })] });
    const u = user();
    await record(u);
    await u.click(micButton());
    await waitFor(() => expect(micButton()).toHaveTextContent('Réessayer'));
    expect([...outbox.keys()]).toEqual([requests[0]!.clientId]);
    await u.click(micButton());
    await waitFor(() => expect(micButton()).toHaveTextContent('Message envoyé ✓'));
    expect(requests[1]!.clientId).toBe(requests[0]!.clientId);
    expect(outbox.size).toBe(0);
  });

  it.each([
    ['catégorie vide (422)', () => apiError(422, 'NO_CATEGORY_MEMBERS'), /Personne n’est disponible/],
    ['vocal refusé (400 sur voiceFileId)', () => apiError(400, 'VALIDATION_ERROR', 'x', { fields: [{ field: 'voiceFileId', messages: ['Trop long.'] }] }), /trop long ou illisible/],
    ['autre erreur de validation (400)', () => apiError(400, 'VALIDATION_ERROR', 'Certains champs sont invalides.', { fields: [{ field: 'categoryId', messages: ['x'] }] }), /./],
  ])('%s : refus définitif, pas de « Réessayer », rien dans la boîte d’envoi', async (_name, response, message) => {
    await opened('/vocal/enseignement', { responses: [response] });
    const u = user();
    await record(u);
    await u.click(micButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(micButton()).not.toHaveTextContent('Réessayer');
    expect(outbox.size).toBe(0);
  });

  it('la durée maximale suit le réglage quand il est inférieur à 120 s ; avertit près de la limite', async () => {
    await opened('/vocal/enseignement', { settings: { voiceMaxSeconds: 30 } });
    const u = user();
    await record(u, 25_000);
    expect(await screen.findByText(/Plus que \d+ secondes/)).toBeVisible();
    await tick(9_000);
    await waitFor(() => expect(lastRecorder().state).toBe('inactive'));
    expect(micButton()).toHaveTextContent('Envoyer le message');
  });

  it('micro refusé : explication, rien n’est envoyé', async () => {
    const { requests } = await opened();
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new DOMException('non', 'NotAllowedError'));
    await user().click(micButton());
    expect(await screen.findByText('Le micro est bloqué')).toBeVisible();
    expect(micButton()).toHaveTextContent('Réessayer');
    expect(requests).toHaveLength(0);
  });
});

describe('Groupes : réservés au super administrateur', () => {
  it.each([
    ['enseignante', TEACHER],
    ['surveillant', { ...TEACHER, isTeacher: false, isSupervisor: true }],
    ['administratrice', { ...TEACHER, role: 'ADMIN' as const }],
  ])('%s : ni « + Groupe », ni « Nom », ni « Choisir les personnes »', async (_name, me) => {
    const { urls } = await opened(undefined, { me });
    await user().click(group(/Direction/));
    expect(screen.queryByRole('button', { name: 'Choisir les personnes' })).toBeNull();
    expect(urls.filter((url) => url.includes('/api/admin/'))).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Créer un groupe' })).toBeNull();
    expect(screen.queryByRole('button', { name: /renommer le groupe/i })).toBeNull();
  });

  it('« + Groupe » crée un groupe vide relié à la catégorie, puis le sélectionne', async () => {
    let directory = DIRECTORY;
    const { groupCalls } = await opened(undefined, {
      me: SUPER_ADMIN,
      directory: () => directory,
      groups: () => {
        directory = { ...DIRECTORY, groups: [...DIRECTORY.groups, { id: 'g-new', name: 'Archives', memberIds: [] }] };
        return json(201, [{ id: 'g-new', name: 'Archives' }]);
      },
    });
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Créer un groupe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau groupe' });
    await u.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect(within(dialog).getByText('Le nom est obligatoire.')).toBeVisible();
    await u.type(within(dialog).getByLabelText(/Nom du groupe/), '  Archives ');
    await u.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(target()).toBe('Envoyer à : Groupe Archives'));
    expect(groupCalls).toEqual([
      { method: 'POST', url: '/api/admin/coverage/groups', body: { name: 'Archives', homeButton: 'ADMINISTRATION', memberIds: [] } },
    ]);
    // Le groupe vide propose aussitôt d'y mettre des personnes.
    expect(screen.getByText('Aucune personne dans ce groupe')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Choisir les personnes' })).toBeEnabled();
  });

  it('« + Groupe » avec des personnes : une seule demande ; prévient pour celles qui entrent aussi dans la catégorie', async () => {
    const { groupCalls } = await opened(undefined, { me: SUPER_ADMIN, groups: () => json(201, [{ id: 'g-new', name: 'Archives' }]) });
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Créer un groupe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau groupe' });
    await u.type(within(dialog).getByLabelText(/Nom du groupe/), 'Archives');
    await u.click(within(dialog).getByRole('combobox', { name: 'Personnes du groupe' }));
    // Les personnes de la catégorie d'abord, puis le reste du personnel ; jamais un compte désactivé.
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Leïla Trabelsi', 'Samir Ben SalahDirecteur', 'Nadia GharbiComptable']);
    expect(within(screen.getByRole('group', { name: 'Reste du personnel' })).getAllByRole('option')).toHaveLength(1);
    await u.click(screen.getByRole('option', { name: /Samir/ }));
    expect(within(dialog).queryByText(/aussi dans la catégorie/)).toBeNull();
    await u.click(screen.getByRole('option', { name: /Nadia/ }));
    const notice = within(dialog).getByText(/aussi dans la catégorie/);
    expect(notice).toHaveTextContent('Nadia Gharbi');
    expect(notice).not.toHaveTextContent('Samir');
    expect(notice).toHaveTextContent(/bouton « Enseignement »/);
    await u.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() =>
      expect(groupCalls).toEqual([
        {
          method: 'POST',
          url: '/api/admin/coverage/groups',
          body: { name: 'Archives', homeButton: 'ADMINISTRATION', memberIds: ['p-samir', 'p-nadia'], addToCategory: true },
        },
      ]),
    );
  });

  it('« Enseignement » : « + Groupe » relie le groupe à Enseignement ; aucune mention d’un autre bouton', async () => {
    const { groupCalls } = await opened('/vocal/enseignement', { me: SUPER_ADMIN, groups: () => json(201, [{ id: 'g-new', name: 'Maths' }]) });
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Créer un groupe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau groupe' });
    await u.type(within(dialog).getByLabelText(/Nom du groupe/), 'Maths');
    await u.click(within(dialog).getByRole('combobox', { name: 'Personnes du groupe' }));
    await u.click(await screen.findByRole('option', { name: /Nadia/ }));
    const notice = within(dialog).getByText(/aussi dans la catégorie/);
    expect(notice).toHaveTextContent('Enseignement');
    expect(notice).not.toHaveTextContent(/bouton « Enseignement »/);
    await u.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() =>
      expect(groupCalls).toEqual([
        { method: 'POST', url: '/api/admin/coverage/groups', body: { name: 'Maths', homeButton: 'TEACHING', memberIds: ['p-nadia'], addToCategory: true } },
      ]),
    );
  });

  it('« Choisir les personnes » d’un groupe existant : part de ses vrais membres, même absents de la page', async () => {
    const { groupCalls } = await opened(undefined, { me: SUPER_ADMIN });
    const u = user();
    expect(screen.queryByRole('button', { name: 'Choisir les personnes' })).toBeNull(); // « Tous »
    await u.click(group(/Direction/));
    await u.click(screen.getByRole('button', { name: 'Choisir les personnes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Personnes du groupe Direction' });
    await u.click(await within(dialog).findByRole('combobox', { name: 'Personnes du groupe' }));
    expect(within(dialog).queryByLabelText(/Nom du groupe/)).toBeNull();
    await u.click(await screen.findByRole('option', { name: /Leïla/ }));
    await u.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(groupCalls).toEqual([
        {
          method: 'PATCH',
          url: '/api/admin/coverage/groups/g-dir',
          body: { name: 'Direction', memberIds: ['p-samir', 'p-nadia', 'p-leila'], addToCategory: true },
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('groupe supprimé pendant que la fenêtre est ouverte : modification refusée, jamais un nouveau groupe', async () => {
    let directory = DIRECTORY;
    const { groupCalls } = await opened(undefined, { me: SUPER_ADMIN, directory: () => directory, groups: () => apiError(404, 'NOT_FOUND', 'Élément introuvable.') });
    const u = user();
    await u.click(group(/Direction/));
    await u.click(screen.getByRole('button', { name: /renommer le groupe/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Renommer le groupe' });
    directory = { ...DIRECTORY, groups: DIRECTORY.groups.slice(1) };
    act(() => void window.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Groupes', hidden: true })).queryByText('Direction')).toBeNull());
    await u.type(within(dialog).getByLabelText(/Nom du groupe/), ' bis');
    await u.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('Élément introuvable.')).toBeVisible();
    expect(groupCalls.map((c) => c.method)).toEqual(['PATCH']);
  });

  it('liste du personnel illisible : le groupe peut quand même être créé, vide', async () => {
    const { groupCalls } = await opened(undefined, { me: SUPER_ADMIN, staff: () => apiError(500, 'INTERNAL') });
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Créer un groupe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau groupe' });
    expect(await within(dialog).findByText('Impossible de charger le personnel.')).toBeVisible();
    await u.type(within(dialog).getByLabelText(/Nom du groupe/), 'Archives');
    await u.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(groupCalls).toHaveLength(1));
  });

  it('« Nom » renomme le groupe choisi sans toucher à ses membres ; désactivé sur « Tous »', async () => {
    const { groupCalls } = await opened(undefined, { me: SUPER_ADMIN });
    const u = user();
    expect(screen.getByRole('button', { name: /renommer le groupe/i })).toBeDisabled();
    await u.click(group(/Direction/));
    await u.click(screen.getByRole('button', { name: /renommer le groupe/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Renommer le groupe' });
    const field = within(dialog).getByLabelText(/Nom du groupe/);
    expect(field).toHaveValue('Direction');
    await u.clear(field);
    await u.type(field, 'Direction générale');
    await u.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(groupCalls).toEqual([{ method: 'PATCH', url: '/api/admin/coverage/groups/g-dir', body: { name: 'Direction générale' } }]));
  });

  it('nom déjà pris : l’erreur du serveur reste dans la fenêtre', async () => {
    await opened(undefined, { me: SUPER_ADMIN, groups: () => apiError(409, 'CONFLICT', 'Ce nom est déjà utilisé.') });
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Créer un groupe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau groupe' });
    await u.type(within(dialog).getByLabelText(/Nom du groupe/), 'Direction');
    await u.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect(await within(dialog).findByText('Ce nom est déjà utilisé.')).toBeVisible();
  });
});
