import { ThemeProvider } from '@mui/material/styles';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/api/settings';
import type { Me } from '../../src/api/types';
import { navItemsFor } from '../../src/app/AppLayout';
import { routes } from '../../src/app/routes';
import { createAppTheme } from '../../src/app/theme';
import { formatTime } from '../../src/components/format';
import type { RequestSummary } from '../../src/features/requests/types';
import { VoiceHome } from '../../src/features/voice-home/VoiceHome';

/**
 * 022 (Task 11, D7 écran 6) : « Demandes vocales » des membres d'une catégorie diffusée — non prises d'abord, puis les
 * prises (« Prise en charge par … à … », « Aucune action de votre part. »), relues en temps réel ; entrée de menu
 * réservée aux membres ; invitation à activer les notifications.
 */

vi.mock('socket.io-client', () => ({ io: () => ({ on() { return this; }, disconnect() { return this; } }) }));
vi.mock('idb-keyval', () => ({
  createStore: () => 'store',
  get: async () => undefined,
  set: async () => undefined,
  del: async () => undefined,
  values: async () => [],
}));
const device = vi.hoisted(() => ({
  state: 'inactive' as string | null,
  busy: false,
  error: null,
  activate: async () => undefined,
  deactivate: async () => undefined,
}));
vi.mock('../../src/features/push/usePushDevice', () => ({
  usePushDevice: () => device,
  usePushSync: () => undefined,
  unsubscribeThisDevice: async () => undefined,
}));

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const MEMBER: Me = {
  id: 'u-me',
  username: 'surveillant',
  displayName: 'M. Dubois',
  jobTitle: null,
  role: 'EMPLOYEE',
  permissions: [],
  mustChangePassword: false,
  isTeacher: false,
  isSupervisor: true,
  voiceRequestMember: true,
};

function summary(id: string, over: Partial<RequestSummary> = {}): RequestSummary {
  return {
    id,
    reference: `D-2026-${id}`,
    title: 'Message vocal',
    category: { id: 'c1', name: 'Surveillance' },
    priority: 'NORMAL',
    status: 'SENT',
    requester: { id: 'u-t', displayName: `Enseignante ${id}` },
    assignee: null,
    createdAt: '2026-12-08T09:02:00.000Z',
    currentStage: null,
    currentDueAt: null,
    warnAt: null,
    overdueStage: null,
    hasVoice: true,
    unreadCount: 0,
    takenAt: null,
    ...over,
  } as RequestSummary;
}

/** Du plus récent au plus ancien, comme le serveur. Une demande prise est close dès sa prise (R18). */
const TAKEN_BY_OTHER = summary('a1', {
  status: 'CLOSED',
  createdAt: '2026-12-08T09:30:00.000Z',
  assignee: { id: 'u-other', displayName: 'Mme Martin' },
  takenAt: '2026-12-08T09:33:00.000Z',
} as Partial<RequestSummary>);
const SENT_OLD = summary('a2', { createdAt: '2026-12-08T09:10:00.000Z' });
const TAKEN_BY_ME = summary('a3', {
  status: 'CLOSED',
  createdAt: '2026-12-08T09:05:00.000Z',
  assignee: { id: 'u-me', displayName: 'M. Dubois' },
  takenAt: '2026-12-08T09:06:00.000Z',
} as Partial<RequestSummary>);
const SENT_NEW = summary('a0', { createdAt: '2026-12-08T09:40:00.000Z' });

afterEach(() => {
  vi.unstubAllGlobals();
  device.state = 'inactive';
});

function renderPage(items: () => RequestSummary[] | Response, me: Me = MEMBER) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    })),
  );
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/auth/me') return json(200, me);
      if (url === '/api/settings/client') return json(200, DEFAULT_CLIENT_SETTINGS);
      if (url.includes('/api/notifications')) return json(200, { items: [], nextCursor: null, unreadTotal: 0 });
      if (url.startsWith('/api/requests?')) {
        const result = items();
        return result instanceof Response ? result : json(200, { items: result, nextCursor: null });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: 'Introuvable.' } });
    }),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: ['/demandes/vocales'] });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={createAppTheme('light')}>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { urls, router, queryClient };
}

const cards = () => screen.getAllByRole('article');

describe('Page « Demandes vocales »', () => {
  it('s’ouvre sur /demandes/vocales (pas capturée par /demandes/:id) et demande la liste diffusée', async () => {
    const { urls } = renderPage(() => []);
    expect(await screen.findByRole('heading', { level: 1, name: 'Demandes vocales' })).toBeTruthy();
    expect(urls.some((u) => /^\/api\/requests\?.*broadcast=true/.test(u))).toBe(true);
    expect(urls.some((u) => u.startsWith('/api/requests/vocales'))).toBe(false);
  });

  it('place les demandes non prises d’abord, chaque groupe du plus récent au plus ancien', async () => {
    renderPage(() => [SENT_NEW, TAKEN_BY_OTHER, SENT_OLD, TAKEN_BY_ME]);
    await screen.findAllByRole('article');
    expect(cards().map((c) => within(c).getByRole('heading').textContent)).toEqual([
      'Enseignante a0',
      'Enseignante a2',
      'Enseignante a1',
      'Enseignante a3',
    ]);
  });

  it('une demande prise par un collègue : « Prise en charge par … à … » et « Aucune action de votre part. »', async () => {
    renderPage(() => [TAKEN_BY_OTHER]);
    const card = (await screen.findAllByRole('article'))[0]!;
    expect(within(card).getByText(`Prise en charge par Mme Martin à ${formatTime(TAKEN_BY_OTHER.takenAt as string)}`)).toBeTruthy();
    expect(within(card).getByText('Aucune action de votre part.')).toBeTruthy();
    expect(within(card).getByText(`Surveillance · ${formatTime(TAKEN_BY_OTHER.createdAt)}`)).toBeTruthy();
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it('une demande non prise : « En attente » et un lien vers son écran', async () => {
    renderPage(() => [SENT_NEW]);
    const card = (await screen.findAllByRole('article'))[0]!;
    expect(within(card).getByText('En attente')).toBeTruthy();
    expect(within(card).queryByText('Aucune action de votre part.')).toBeNull();
    const link = within(card).getByRole('link', { name: /Écouter et répondre/ });
    expect(link.getAttribute('href')).toBe('/demandes/a0');
    expect(getComputedStyle(link).minHeight).toBe('44px');
  });

  it('une demande que j’ai prise : rappelée comme telle, avec un lien vers la fiche, sans « Aucune action »', async () => {
    renderPage(() => [TAKEN_BY_ME]);
    const card = (await screen.findAllByRole('article'))[0]!;
    expect(within(card).getByText(`Vous l’avez prise en charge à ${formatTime(TAKEN_BY_ME.takenAt as string)}`)).toBeTruthy();
    expect(within(card).queryByText('Aucune action de votre part.')).toBeNull();
    expect(within(card).getByRole('link', { name: /Ouvrir/ }).getAttribute('href')).toBe('/demandes/a3');
  });

  it('ma propre demande (023, D7) : « Ouvrir », en attente comme prise en charge, jamais « Écouter et répondre »', async () => {
    const mine = { requester: { id: 'u-me', displayName: 'M. Dubois' } };
    renderPage(() => [{ ...SENT_NEW, ...mine }, { ...TAKEN_BY_OTHER, status: 'ACCEPTED', ...mine }]);
    await screen.findAllByRole('article');
    for (const [card, id] of [[cards()[0]!, 'a0'], [cards()[1]!, 'a1']] as const) {
      expect(within(card).getByRole('link', { name: 'Ouvrir' }).getAttribute('href')).toBe(`/demandes/${id}`);
      expect(within(card).queryByText('Aucune action de votre part.')).toBeNull();
    }
    expect(screen.queryByRole('link', { name: /Écouter/ })).toBeNull();
  });

  it('discussion close : la carte le dit', async () => {
    renderPage(() => [TAKEN_BY_OTHER, { ...TAKEN_BY_ME, status: 'ACCEPTED' }]);
    await screen.findAllByRole('article');
    expect(within(cards()[0]!).getByText('Discussion clôturée')).toBeTruthy();
    expect(within(cards()[1]!).queryByText('Discussion clôturée')).toBeNull();
  });

  it('super administrateur (023, D8) : « Écouter » sur toutes les demandes, prises ou non', async () => {
    renderPage(() => [SENT_NEW, TAKEN_BY_OTHER], { ...MEMBER, role: 'SUPER_ADMIN', voiceRequestMember: false });
    await screen.findAllByRole('article');
    for (const [card, id] of [[cards()[0]!, 'a0'], [cards()[1]!, 'a1']] as const) {
      expect(within(card).getByRole('link', { name: 'Écouter' }).getAttribute('href')).toBe(`/demandes/${id}`);
      expect(within(card).queryByText('Aucune action de votre part.')).toBeNull();
    }
    expect(screen.queryByRole('link', { name: /Écouter et répondre/ })).toBeNull();
  });

  it('une demande annulée avec preneur porte son statut, pas « Prise en charge »', async () => {
    renderPage(() => [{ ...TAKEN_BY_OTHER, status: 'CANCELLED' }]);
    const card = (await screen.findAllByRole('article'))[0]!;
    expect(within(card).getByText('Annulée')).toBeTruthy();
    expect(within(card).queryByText(/Prise en charge par/)).toBeNull();
    expect(within(card).getByText('Aucune action de votre part.')).toBeTruthy();
  });

  it('se met à jour quand les listes sont invalidées (temps réel : request:updated)', async () => {
    let items: RequestSummary[] = [SENT_NEW];
    const { queryClient } = renderPage(() => items);
    await screen.findByText('En attente');
    items = [{ ...SENT_NEW, status: 'ACCEPTED', assignee: { id: 'u-other', displayName: 'Mme Martin' }, takenAt: '2026-12-08T09:41:00.000Z' }];
    await queryClient.invalidateQueries({ queryKey: ['requests', 'list'] });
    expect(await screen.findByText(/Prise en charge par Mme Martin à/)).toBeTruthy();
    expect(screen.queryByText('En attente')).toBeNull();
  });

  it('liste vide : message, sans carte', async () => {
    renderPage(() => []);
    expect(await screen.findByText('Aucune demande vocale pour le moment.')).toBeTruthy();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it('erreur de chargement : « Réessayer » relit la liste', async () => {
    let fail = true;
    renderPage(() => (fail ? json(500, { error: { code: 'INTERNAL', message: 'Oups' } }) : [SENT_NEW]));
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByText('En attente')).toBeTruthy();
  });

  it('propose l’invitation aux notifications, masquée une fois le push actif', async () => {
    renderPage(() => []);
    expect(await screen.findByText('Recevoir les demandes sur ce téléphone')).toBeTruthy();
  });

  it('pas d’invitation quand le push est actif', async () => {
    device.state = 'active';
    renderPage(() => []);
    await screen.findByText('Aucune demande vocale pour le moment.');
    expect(screen.queryByText('Recevoir les demandes sur ce téléphone')).toBeNull();
  });
});

describe('Menu « Demandes vocales »', () => {
  const labels = (me: Me) => navItemsFor(me).map((i) => i.label);

  it('présent pour un membre d’une catégorie diffusée, vers /demandes/vocales', () => {
    expect(labels(MEMBER)).toContain('Demandes vocales');
    expect(navItemsFor(MEMBER).find((i) => i.label === 'Demandes vocales')?.to).toBe('/demandes/vocales');
  });

  it('présent pour le super administrateur, même hors des catégories (023, D8)', () => {
    expect(labels({ ...MEMBER, role: 'SUPER_ADMIN', voiceRequestMember: false })).toContain('Demandes vocales');
  });

  it.each([
    ['non membre', { ...MEMBER, voiceRequestMember: false }],
    ['champ absent', { ...MEMBER, voiceRequestMember: undefined }],
    ['compte parent', { ...MEMBER, role: 'PARENT' as const }],
  ])('absent pour %s', (_name, me) => {
    expect(labels(me as Me)).not.toContain('Demandes vocales');
  });

  it('l’entrée est la page courante sur /demandes/vocales, et « Mes demandes » ne l’est pas', () => {
    const items = navItemsFor(MEMBER);
    const voice = items.find((i) => i.label === 'Demandes vocales')!;
    const mine = items.find((i) => i.label === 'Mes demandes')!;
    expect(voice.matches('/demandes/vocales')).toBe(true);
    expect(mine.matches('/demandes/vocales')).toBe(false);
    expect(mine.matches('/demandes/abc')).toBe(true);
  });
});

describe('Accueil vocal de l’enseignante', () => {
  it('propose aussi l’invitation aux notifications (elle reçoit les « prise en charge »)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, [])));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([{ path: '/', element: <VoiceHome me={{ ...MEMBER, isTeacher: true, voiceRequestMember: false }} /> }]);
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Recevoir les demandes sur ce téléphone')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Plus tard' })).toBeTruthy());
  });
});
