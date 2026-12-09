import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/api/settings';
import type { Me } from '../../src/api/types';
import { routes } from '../../src/app/routes';
import { createAppTheme } from '../../src/app/theme';
import { voiceHome } from '../../src/design/tokens';
import { FakeMediaRecorder, installFakeMedia } from '../mocks/media-recorder';

/**
 * 022 (Task 9) : écran d'enregistrement `/vocal/:button` : enregistrement dès l'ouverture, envoi à toute la
 * catégorie (BROADCAST), refus du micro expliqué, échec d'envoi (« Réessayer », boîte d'envoi), annulation.
 */

vi.mock('socket.io-client', () => ({
  io: () => ({
    on() {
      return this;
    },
    disconnect() {
      return this;
    },
  }),
}));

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
const apiError = (status: number, code: string, message: string) => json(status, { error: { code, message } });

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
  // Boutons de l'accueil vocal donnés par le serveur (R20) : ceux d'un enseignant.
  voiceHomeButtons: ['ADMINISTRATION', 'SURVEILLANCE', 'CLEANING'],
};
/** R20 : administratrice membre de la catégorie Administration ; son seul bouton est « Enseignement ». */
const ADMIN_MEMBER: Me = { ...TEACHER, id: 'u3', role: 'ADMIN', isTeacher: false, voiceHomeButtons: ['TEACHING'] };

const ALL_AVAILABLE = [
  { button: 'ADMINISTRATION', categoryId: 'c1', available: true },
  { button: 'SURVEILLANCE', categoryId: 'c2', available: true },
  { button: 'CLEANING', categoryId: 'c3', available: true },
];

interface Calls {
  files: FormData[];
  requests: Record<string, unknown>[];
  urls: string[];
}

interface Setup {
  me?: Me;
  settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>;
  buttons?: unknown;
  /** Réponses successives de POST /api/requests (la dernière est répétée) ; une fonction qui lève simule le réseau. */
  requestResponses?: (() => Response)[];
  fileResponse?: () => Response;
  reducedMotion?: boolean;
}

function stubMatchMedia(reducedMotion: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })),
  );
}

function renderScreen(path: string, setup: Setup = {}) {
  const calls: Calls = { files: [], requests: [], urls: [] };
  const responses = [...(setup.requestResponses ?? [() => json(201, { id: 'r1' })])];
  stubMatchMedia(setup.reducedMotion ?? false);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.urls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/auth/me') return json(200, setup.me ?? TEACHER);
      if (url === '/api/settings/client') return json(200, { ...DEFAULT_CLIENT_SETTINGS, teacherVoiceHomeEnabled: true, ...setup.settings });
      if (url === '/api/categories/home-buttons') return json(200, setup.buttons ?? ALL_AVAILABLE);
      if (url === '/api/files' && init?.method === 'POST') {
        calls.files.push(init.body as FormData);
        return setup.fileResponse ? setup.fileResponse() : json(201, { id: 'f1', kind: 'VOICE', mimeType: 'audio/mp4', sizeBytes: 5, durationSeconds: 7 });
      }
      if (url === '/api/requests' && init?.method === 'POST') {
        calls.requests.push(JSON.parse(init.body as string) as Record<string, unknown>);
        const next = responses.length > 1 ? responses.shift()! : responses[0];
        return next();
      }
      if (url.includes('/api/notifications')) return json(200, { items: [], nextCursor: null, unreadTotal: 0 });
      if (url === '/api/requests/tracking') return json(200, { pending: 0, handled: 0, archived: 0 });
      if (url.startsWith('/api/requests?')) return json(200, { items: [], nextCursor: null });
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={createAppTheme('light')}>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { calls, router };
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const recorder = () => FakeMediaRecorder.instances[0];
const getUserMedia = () => navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/** L'écran est ouvert et l'enregistrement a démarré. */
async function opened(path = '/vocal/surveillance', setup: Setup = {}) {
  const view = renderScreen(path, setup);
  await waitFor(() => expect(recorder()).toBeDefined());
  await waitFor(() => expect(recorder().state).toBe('recording'));
  return view;
}

describe('Écran d’enregistrement vocal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    outbox.clear();
    installFakeMedia({ supportedTypes: ['audio/mp4'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('enregistrement', () => {
    it('démarre dès l’ouverture, fond de la couleur de la catégorie, minuteur « Enregistrement… 0:07 »', async () => {
      await opened('/vocal/surveillance');

      expect(getUserMedia()).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Message vocal pour Surveillance');
      await advance(7_000);
      expect(screen.getByText('Enregistrement… 0:07')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Annuler' })).toBeEnabled();

      const surface = screen.getByTestId('voice-record-screen');
      expect(getComputedStyle(surface).backgroundColor).toBe('rgb(168, 66, 12)'); // voiceHome.buttons.SURVEILLANCE
      expect(voiceHome.buttons.SURVEILLANCE).toBe('#A8420C');
    });

    it.each([
      ['administration', 'Administration'],
      ['cleaning', 'Femme de ménage'],
    ])('/vocal/%s annonce « %s »', async (param, label) => {
      await opened(`/vocal/${param}`);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(`Message vocal pour ${label}`);
    });

    it('s’arrête seul à 120 s, garde l’enregistrement sans l’envoyer', async () => {
      const { calls } = await opened();

      await advance(121_000);

      await waitFor(() => expect(recorder().state).toBe('inactive'));
      expect(await screen.findByText(/Durée maximale atteinte/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
      expect(calls.files).toHaveLength(0);
      expect(calls.requests).toHaveLength(0);
    });

    it('la durée maximale suit le réglage quand il est inférieur à 120 s', async () => {
      await opened('/vocal/surveillance', { settings: { voiceMaxSeconds: 30 } });

      await advance(31_000);

      await waitFor(() => expect(recorder().state).toBe('inactive'));
    });

    it('avertit près de la limite', async () => {
      await opened();
      await advance(100_000);
      expect(await screen.findByText(/Plus que \d+ secondes/)).toBeVisible();
    });

    it('un message de moins d’une seconde n’est pas envoyé', async () => {
      const { calls } = await opened();
      const u = user();

      await u.click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByText(/trop court/)).toBeVisible();
      expect(calls.files).toHaveLength(0);
      expect(calls.requests).toHaveLength(0);
    });

    it('un enregistrement interrompu n’envoie rien et reste à la main de l’utilisatrice', async () => {
      const { calls, router } = await opened();
      await advance(5_000);

      act(() => recorder().stop()); // micro débranché, autorisation retirée…

      expect(await screen.findByText(/Enregistrement interrompu/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
      await advance(3_000);
      expect(calls.files).toHaveLength(0);
      expect(calls.requests).toHaveLength(0);
      expect(router.state.location.pathname).toBe('/vocal/surveillance');
      expect(screen.getByRole('button', { name: 'Réessayer' })).toBeVisible();
    });

    it('quitter l’écran pendant l’enregistrement n’envoie rien et libère le micro', async () => {
      const { calls, router } = await opened();
      await advance(5_000);

      await act(async () => {
        await router.navigate('/demandes');
      });

      expect(recorder().state).toBe('inactive');
      await advance(2_000);
      expect(calls.files).toHaveLength(0);
      expect(calls.requests).toHaveLength(0);
    });

    it('« Réessayer » repart d’un nouvel enregistrement', async () => {
      await opened();
      await advance(5_000);
      act(() => recorder().stop());
      const u = user();

      await u.click(await screen.findByRole('button', { name: 'Réessayer' }));

      await waitFor(() => expect(FakeMediaRecorder.instances).toHaveLength(2));
      expect(FakeMediaRecorder.instances[1].state).toBe('recording');
    });
  });

  describe('forme d’onde', () => {
    const animated = () => screen.getByTestId('voice-waveform').getAttribute('data-animated');

    it('s’anime pendant l’enregistrement', async () => {
      await opened();
      expect(animated()).toBe('true');
    });

    it('reste immobile avec prefers-reduced-motion', async () => {
      await opened('/vocal/surveillance', { reducedMotion: true });
      expect(screen.getByTestId('voice-waveform').children.length).toBeGreaterThan(0);
      expect(animated()).toBe('false');
    });
  });

  describe('micro refusé ou absent', () => {
    it('explique comment l’autoriser (iPhone et Android), sans bouton d’envoi', async () => {
      installFakeMedia({ permission: 'denied', supportedTypes: ['audio/mp4'] });
      renderScreen('/vocal/surveillance');

      expect(await screen.findByText(/Le micro est bloqué/)).toBeVisible();
      expect(screen.getByText(/iPhone/)).toBeVisible();
      expect(screen.getByText(/Android/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Annuler' })).toBeVisible();
    });

    it('navigateur sans enregistrement : message, pas d’envoi', async () => {
      installFakeMedia({ available: false });
      renderScreen('/vocal/surveillance');

      expect(await screen.findByText(/ne permet pas d’enregistrer/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
    });
  });

  describe('envoi', () => {
    it('« Envoyer » arrête l’enregistrement, téléverse le vocal, crée la demande à la catégorie puis ouvre la demande', async () => {
      const { calls, router } = await opened('/vocal/surveillance');
      await advance(7_000);
      const u = user();

      await u.click(screen.getByRole('button', { name: 'Envoyer' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r1'));
      expect(recorder().state).toBe('inactive');
      expect(calls.files).toHaveLength(1);
      expect(calls.files[0].get('kind')).toBe('VOICE');
      expect((calls.files[0].get('file') as File).name).toMatch(/^message-vocal\.m4a$/);
      expect(calls.requests).toHaveLength(1);
      const body = calls.requests[0];
      expect(body).toMatchObject({ categoryId: 'c2', voiceFileId: 'f1', priority: 'NORMAL' });
      expect(body.clientId).toEqual(expect.any(String));
      expect(body).not.toHaveProperty('recipientId');
      expect(body).not.toHaveProperty('asDraft');
      expect(outbox.size).toBe(0);
    });

    it('« Enseignement » (R20) : /vocal/enseignement, couleur #0B6B5E, envoi à sa catégorie', async () => {
      const { calls, router } = await opened('/vocal/enseignement', {
        me: ADMIN_MEMBER,
        buttons: [{ button: 'TEACHING', categoryId: 'c4', available: true }],
      });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Message vocal pour Enseignement');
      expect(getComputedStyle(screen.getByTestId('voice-record-screen')).backgroundColor).toBe('rgb(11, 107, 94)');
      await advance(3_000);
      await user().click(screen.getByRole('button', { name: 'Envoyer' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r1'));
      expect(calls.requests[0]).toMatchObject({ categoryId: 'c4' });
    });

    it('envoie la catégorie reliée au bouton choisi', async () => {
      const { calls, router } = await opened('/vocal/cleaning');
      await advance(3_000);
      await user().click(screen.getByRole('button', { name: 'Envoyer' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r1'));
      expect(calls.requests[0]).toMatchObject({ categoryId: 'c3' });
    });

    it('un seul envoi même en cas de double appui', async () => {
      const { calls, router } = await opened();
      await advance(3_000);
      const u = user();
      const send = screen.getByRole('button', { name: 'Envoyer' });
      await u.dblClick(send);
      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r1'));
      expect(calls.requests).toHaveLength(1);
    });

    it('échec serveur (500) : « Réessayer » ; la nouvelle tentative réutilise le même clientId', async () => {
      const { calls, router } = await opened('/vocal/surveillance', {
        requestResponses: [() => apiError(500, 'INTERNAL_ERROR', 'Une erreur inattendue est survenue. Réessayez plus tard.'), () => json(201, { id: 'r9' })],
      });
      await advance(7_000);
      const u = user();

      await u.click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent(/boîte d’envoi/);
      expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
      expect(router.state.location.pathname).toBe('/vocal/surveillance');
      const firstClientId = calls.requests[0].clientId;
      // Le message est déjà dans la boîte d’envoi, sous ce clientId.
      expect([...outbox.keys()]).toEqual([firstClientId]);

      await u.click(screen.getByRole('button', { name: 'Réessayer' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r9'));
      expect(calls.requests).toHaveLength(2);
      expect(calls.requests[1].clientId).toBe(firstClientId);
      expect(outbox.size).toBe(0);
    });

    it('réseau coupé : le message est conservé dans la boîte d’envoi (même clientId)', async () => {
      const { calls } = await opened();
      await advance(7_000);
      // Le réseau tombe après le téléversement : la création de la demande échoue.
      const fetchMock = vi.mocked(fetch);
      const base = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url, init) => {
        if (String(url) === '/api/requests' && init?.method === 'POST') throw new TypeError('Failed to fetch');
        return base(url, init);
      });

      await user().click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(calls.files).toHaveLength(1);
      expect(outbox.size).toBe(1);
      const entry = [...outbox.values()][0];
      expect(entry.categoryName).toBe('Surveillance');
      expect(entry.payload).toMatchObject({ categoryId: 'c2', priority: 'NORMAL' });
      expect(entry.payload.title).toBe('Message vocal — Surveillance');
      expect(entry.id).toBe(entry.payload.clientId);
      expect(entry.payload.voice).toMatchObject({ mimeType: 'audio/mp4' });
    });

    it('téléversement refusé (500) : « Réessayer », boîte d’envoi ; la nouvelle tentative aboutit avec le même clientId', async () => {
      const uploads = [() => apiError(500, 'INTERNAL_ERROR', 'Une erreur inattendue est survenue. Réessayez plus tard.'), () => json(201, { id: 'f2', kind: 'VOICE', mimeType: 'audio/mp4', sizeBytes: 5 })];
      const { calls, router } = await opened('/vocal/surveillance', { fileResponse: () => uploads.shift()!() });
      await advance(4_000);
      const u = user();

      await u.click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(calls.requests).toHaveLength(0);
      expect(outbox.size).toBe(1);
      const [clientId] = [...outbox.keys()];

      await u.click(screen.getByRole('button', { name: 'Réessayer' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r1'));
      expect(calls.files).toHaveLength(2);
      expect(calls.requests).toHaveLength(1);
      expect(calls.requests[0]).toMatchObject({ clientId, voiceFileId: 'f2' });
      expect(outbox.size).toBe(0);
    });

    it.each([
      [429, 'RATE_LIMITED', 'Trop de demandes. Réessayez dans un instant.'],
      [401, 'UNAUTHENTICATED', 'Session expirée.'],
      [408, 'REQUEST_TIMEOUT', 'Délai dépassé.'],
    ])('erreur passagère %i : « Réessayer » visible, message gardé dans la boîte d’envoi (même clientId)', async (status, code, message) => {
      const { calls, router } = await opened('/vocal/surveillance', {
        requestResponses: [() => apiError(status, code, message), () => json(201, { id: 'r5' })],
      });
      await advance(5_000);
      const u = user();

      await u.click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent(/boîte d’envoi/);
      expect(outbox.size).toBe(1);
      const [clientId] = [...outbox.keys()];
      expect(clientId).toBe(calls.requests[0].clientId);

      await u.click(screen.getByRole('button', { name: 'Réessayer' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r5'));
      expect(calls.requests[1].clientId).toBe(clientId);
      expect(outbox.size).toBe(0);
    });

    it.each([
      [403, 'PASSWORD_CHANGE_REQUIRED', 'Vous devez changer votre mot de passe.'],
      [404, 'NOT_FOUND', 'Élément introuvable.'],
      [409, 'STATE_CHANGED', 'La demande a changé.'],
      [413, 'PAYLOAD_TOO_LARGE', 'Fichier trop volumineux.'],
    ])('autre erreur %i : le message est gardé (« Réessayer » + boîte d’envoi), jamais perdu', async (status, code, message) => {
      const { calls, router } = await opened('/vocal/surveillance', {
        requestResponses: [() => apiError(status, code, message), () => json(201, { id: 'r6' })],
      });
      await advance(5_000);
      const u = user();

      await u.click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(outbox.size).toBe(1);
      expect([...outbox.keys()]).toEqual([calls.requests[0].clientId]);

      await u.click(screen.getByRole('button', { name: 'Réessayer' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r6'));
      expect(calls.requests[1].clientId).toBe(calls.requests[0].clientId);
      expect(outbox.size).toBe(0);
    });

    it('réponse illisible du serveur (exception qui n’est pas une ApiError) : le message est gardé', async () => {
      await opened('/vocal/surveillance', {
        requestResponses: [() => new Response('<html>pas du JSON</html>', { status: 201 }), () => json(201, { id: 'r7' })],
      });
      await advance(5_000);

      await user().click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
      expect(outbox.size).toBe(1);
    });

    it('autre erreur de validation (400) : définitive, rien dans la boîte d’envoi', async () => {
      await opened('/vocal/surveillance', {
        requestResponses: [() => json(400, { error: { code: 'VALIDATION_ERROR', message: 'Certains champs sont invalides.', details: { fields: [{ field: 'categoryId', messages: ['Catégorie introuvable.'] }] } } })],
      });
      await advance(5_000);

      await user().click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('alert')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
      expect(outbox.size).toBe(0);
    });

    it('aucun agent dans la catégorie (422) : message clair, pas de « Réessayer », rien dans la boîte d’envoi', async () => {
      const { calls } = await opened('/vocal/surveillance', {
        requestResponses: [() => apiError(422, 'NO_CATEGORY_MEMBERS', 'Aucun agent dans cette catégorie.')],
      });
      await advance(4_000);

      await user().click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/Personne n’est disponible/);
      expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Retour à l’accueil' })).toBeVisible();
      expect(calls.requests).toHaveLength(1);
      expect(outbox.size).toBe(0);
    });

    it('vocal refusé par le serveur (400 sur voiceFileId) : message clair, pas de « Réessayer », rien dans la boîte d’envoi', async () => {
      await opened('/vocal/surveillance', {
        requestResponses: [() => json(400, { error: { code: 'VALIDATION_ERROR', message: 'Certains champs sont invalides.', details: { fields: [{ field: 'voiceFileId', messages: ['Message vocal trop long (2 minutes au plus).'] }] } } })],
      });
      await advance(4_000);

      await user().click(screen.getByRole('button', { name: 'Envoyer' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/trop long ou illisible/);
      expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
      expect(outbox.size).toBe(0);
    });
  });

  describe('changement de bouton', () => {
    it('passer de /vocal/administration à /vocal/surveillance envoie à la catégorie du nouveau bouton', async () => {
      const { calls, router } = await opened('/vocal/administration');
      await act(async () => {
        await router.navigate('/vocal/surveillance');
      });
      await waitFor(() => expect(FakeMediaRecorder.instances.at(-1)!.state).toBe('recording'));
      await advance(3_000);

      await user().click(screen.getByRole('button', { name: 'Envoyer' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/demandes/r1'));
      expect(calls.requests[0]).toMatchObject({ categoryId: 'c2' });
    });
  });

  describe('annulation', () => {
    it('« Annuler » arrête, jette l’enregistrement, ne téléverse rien et revient à l’accueil', async () => {
      const { calls, router } = await opened();
      await advance(6_000);

      await user().click(screen.getByRole('button', { name: 'Annuler' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/'));
      expect(recorder().state).toBe('inactive');
      await advance(1_000);
      expect(calls.files).toHaveLength(0);
      expect(calls.requests).toHaveLength(0);
      expect(outbox.size).toBe(0);
    });

    it('« Annuler » après un arrêt automatique ne téléverse rien non plus', async () => {
      const { calls, router } = await opened();
      await advance(121_000);
      await screen.findByText(/Durée maximale atteinte/);

      await user().click(screen.getByRole('button', { name: 'Annuler' }));

      await waitFor(() => expect(router.state.location.pathname).toBe('/'));
      expect(calls.files).toHaveLength(0);
    });
  });

  describe('accès', () => {
    it.each([
      ['paramètre inconnu', '/vocal/direction', {}],
      ['bouton non disponible', '/vocal/surveillance', { buttons: [{ button: 'SURVEILLANCE', categoryId: 'c2', available: false }] }],
      ['bouton sans catégorie reliée', '/vocal/surveillance', { buttons: [{ button: 'SURVEILLANCE', categoryId: null, available: false }] }],
      ['accueil vocal éteint', '/vocal/surveillance', { settings: { teacherVoiceHomeEnabled: false } }],
      // R20 : le surveillant a l'accueil vocal ; c'est le compte sans bouton qui n'y accède pas.
      ['compte sans accueil vocal', '/vocal/surveillance', { me: { ...TEACHER, isTeacher: false, voiceHomeButtons: [] } }],
      // R20 : le serveur ne liste pas « Enseignement » pour un enseignant hors de l'Administration.
      ['bouton hors du public du compte', '/vocal/enseignement', {}],
    ] as const)('%s : retour à l’accueil sans enregistrer', async (_name, path, setup) => {
      const { router } = renderScreen(path, setup as Setup);

      await waitFor(() => expect(router.state.location.pathname).toBe('/'));
      await advance(1_000);
      expect(getUserMedia()).not.toHaveBeenCalled();
      expect(FakeMediaRecorder.instances).toHaveLength(0);
    });
  });
});
