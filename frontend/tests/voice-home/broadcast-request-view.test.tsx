import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { formatDateTime } from '../../src/components/format';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/api/settings';
import type { Me } from '../../src/api/types';
import { createAppTheme } from '../../src/app/theme';
import { voiceHome } from '../../src/design/tokens';
import { SocketProvider, type SocketLike } from '../../src/features/notifications/SocketProvider';
import { RequestDetailPage } from '../../src/features/requests/RequestDetailPage';
import type { RequestDetail } from '../../src/features/requests/types';
import { FakeMediaRecorder, installFakeMedia } from '../mocks/media-recorder';

/**
 * 022 (Task 10) : « Ma demande » (enseignante), « Nouvelle demande » (membre qui peut la prendre) et la vue
 * « Prise en charge par … » (autres membres, super administrateur), toutes dans `/demandes/:id`.
 */

vi.mock('idb-keyval', () => ({
  createStore: () => 'store',
  get: async () => undefined,
  set: async () => undefined,
  del: async () => undefined,
  values: async () => [],
}));

class FakeSocket implements SocketLike {
  private handlers = new Map<string, Array<(...args: never[]) => void>>();
  on(event: string, handler: (...args: never[]) => void): this {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    return this;
  }
  disconnect(): this {
    return this;
  }
  emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) (handler as (p?: unknown) => void)(payload);
  }
}

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const apiError = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  json(status, { error: { code, message, ...(details ? { details } : {}) } });

/** Heures locales : « 10:02 » est le même texte sur toute machine, quel que soit le fuseau. */
const at = (h: number, m: number) => new Date(2026, 11, 8, h, m).toISOString();
const T_CREATED = at(10, 2);
const T_TAKEN = at(10, 3);

const user = (over: Partial<Me> & { id: string; displayName: string }): Me => ({
  username: over.id,
  jobTitle: null,
  role: 'EMPLOYEE',
  permissions: [],
  mustChangePassword: false,
  isTeacher: false,
  isSupervisor: false,
  ...over,
});
const TEACHER = user({ id: 'u1', displayName: 'Mme Durand', isTeacher: true });
const MEMBER = user({ id: 'u2', displayName: 'Léa' });
const KARIM = { id: 'u3', displayName: 'Karim' };
const SUPER_ADMIN = user({ id: 'u9', displayName: 'Direction', role: 'SUPER_ADMIN' });

function detail(over: Partial<RequestDetail> = {}): RequestDetail {
  return {
    id: 'r1',
    reference: 'D-2026-000001',
    title: 'Message vocal — Surveillance',
    category: { id: 'c2', name: 'Surveillance' },
    priority: 'NORMAL',
    status: 'SENT',
    requester: { id: 'u1', displayName: 'Mme Durand' },
    assignee: null,
    createdAt: T_CREATED,
    currentStage: 'TAKEOVER',
    currentDueAt: null,
    warnAt: null,
    overdueStage: null,
    hasVoice: true,
    unreadCount: 0,
    broadcastView: 'FULL',
    description: null,
    voice: { fileId: 'f-teacher', durationSeconds: 7 },
    rulesSnapshot: { circuit: 'A_DIRECT', photoRequired: false, closureMode: 'AUTO', finalValidation: false },
    timestamps: {
      createdAt: T_CREATED,
      submittedAt: T_CREATED,
      approvedAt: null,
      rejectedAt: null,
      assignedAt: null,
      acceptedAt: null,
      startedAt: null,
      doneAt: null,
      finalValidatedAt: null,
      closedAt: null,
      cancelledAt: null,
    },
    proofPhotos: [],
    autoCloseAt: null,
    version: 1,
    rejectionReason: null,
    allowedActions: [],
    canWriteInThread: false,
    ...over,
  };
}

/** Enseignante, demande envoyée, personne ne l'a prise : elle peut l'annuler (priorité figée à NORMAL, D1). */
const REQUESTER_WAITING = detail({ allowedActions: ['CANCEL'] });
/** Karim a répondu par vocal à 10:03 : la prise clôt la demande (R18), rien à faire pour l'enseignante. */
const REQUESTER_TAKEN = detail({
  status: 'CLOSED',
  assignee: KARIM,
  version: 2,
  timestamps: { ...detail().timestamps, assignedAt: T_TAKEN, acceptedAt: T_TAKEN, closedAt: T_TAKEN },
  allowedActions: [],
});
/** Un membre voit la demande libre : il peut la prendre. */
const MEMBER_OPEN = detail({ allowedActions: ['TAKE'], canWriteInThread: true });
/** Après la prise : les autres membres ne voient plus qu'un résumé. */
const SUMMARY_TAKEN = detail({
  broadcastView: 'SUMMARY',
  status: 'CLOSED',
  assignee: KARIM,
  voice: null,
  hasVoice: false,
  version: 2,
  timestamps: { ...detail().timestamps, assignedAt: T_TAKEN, acceptedAt: T_TAKEN, closedAt: T_TAKEN },
});

const KARIM_REPLY = {
  id: 'm1',
  kind: 'VOICE',
  author: KARIM,
  text: null,
  voice: { fileId: 'f-karim', durationSeconds: 4 },
  attachments: [],
  createdAt: T_TAKEN,
};

interface Setup {
  me: Me;
  /** Détails successifs de GET /api/requests/r1 (le dernier est répété). */
  details: RequestDetail[];
  messages?: unknown[];
  /** Page suivante du fil (messages plus anciens). */
  olderMessages?: unknown[];
  settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>;
  /** Réponses successives de POST reply-and-take (la dernière est répétée). */
  replies?: (() => Response)[];
}

interface Calls {
  gets: string[];
  files: FormData[];
  replies: Record<string, unknown>[];
  actions: Record<string, unknown>[];
}

function setup(s: Setup) {
  const calls: Calls = { gets: [], files: [], replies: [], actions: [] };
  const details = [...s.details];
  const replies = [...(s.replies ?? [() => json(201, REQUESTER_TAKEN)])];
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.gets.push(`${method} ${url}`);
      if (url === '/api/auth/me') return json(200, s.me);
      if (url === '/api/settings/client') return json(200, { ...DEFAULT_CLIENT_SETTINGS, ...s.settings });
      if (url === '/api/requests/r1' && method === 'GET') return json(200, details.length > 1 ? details.shift() : details[0]);
      if (url.startsWith('/api/requests/r1/messages'))
        return json(200, url.includes('cursor=plus-ancien') ? { items: s.olderMessages, nextCursor: null } : { items: s.messages ?? [], nextCursor: s.olderMessages ? 'plus-ancien' : null });
      if (url === '/api/requests/r1/history') return json(200, []);
      if (url === '/api/files' && method === 'POST') {
        calls.files.push(init?.body as FormData);
        return json(201, { id: `f-up-${calls.files.length}`, kind: 'VOICE', mimeType: 'audio/webm', sizeBytes: 5, durationSeconds: 3 });
      }
      if (url === '/api/requests/r1/reply-and-take' && method === 'POST') {
        calls.replies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
        const next = replies.length > 1 ? replies.shift()! : replies[0];
        return next();
      }
      if (url === '/api/requests/r1/actions' && method === 'POST') {
        const body = JSON.parse(init?.body as string) as Record<string, unknown>;
        calls.actions.push(body);
        if (body.action === 'CLOSE') return json(200, detail({ status: 'CLOSED', assignee: KARIM, allowedActions: [], version: 3 }));
        return json(200, detail({ status: 'CANCELLED', allowedActions: [], version: 2 }));
      }
      if (url.startsWith('/api/requests?')) return json(200, { items: [], nextCursor: null });
      if (url.includes('/api/notifications')) return json(200, { items: [], nextCursor: null, unreadTotal: 0 });
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  const socket = new FakeSocket();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>Accueil</p> },
      {
        path: '/demandes/:id',
        element: (
          <SocketProvider createSocket={() => socket}>
            <RequestDetailPage />
          </SocketProvider>
        ),
      },
    ],
    { initialEntries: ['/demandes/r1'] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={createAppTheme('light')}>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { calls, socket, router };
}

const u = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/** Ouvre l'enregistreur vert, enregistre 3 s et touche « Envoyer ». */
async function replyByVoice(seconds = 3): Promise<void> {
  const click = u();
  await click.click(await screen.findByRole('button', { name: 'Répondre en vocal' }));
  await waitFor(() => expect(FakeMediaRecorder.instances[0]?.state).toBe('recording'));
  await advance(seconds * 1000);
  await click.click(screen.getByRole('button', { name: 'Envoyer' }));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  installFakeMedia({ supportedTypes: ['audio/webm;codecs=opus'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('« Ma demande » (enseignante)', () => {
  it('en attente : carte « En attente », son vocal, « Annuler la demande », « Retour à l’accueil », pas de fil', async () => {
    setup({ me: TEACHER, details: [REQUESTER_WAITING] });

    expect(await screen.findByRole('heading', { level: 1, name: 'Ma demande' })).toBeVisible();
    expect(screen.getByText('En attente')).toBeVisible();
    expect(screen.queryByText(/s’occupe de votre demande/)).toBeNull();
    expect(screen.getByText('Vous → Surveillance · 10:02')).toBeVisible();
    expect(screen.getByText('Message vocal · 0:07')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Annuler la demande' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Changer la priorité' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retour à l’accueil' })).toBeVisible();
    // Ni le fil ni l'historique de la fiche habituelle.
    expect(screen.queryByLabelText('Votre message')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Message vocal — Surveillance' })).toBeNull();
    // Personne n'a répondu : le fil n'est pas lu.
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/messages'))).toBe(false);
  });

  it('« Annuler la demande » ouvre la confirmation habituelle puis annule la demande', async () => {
    const cancelled = detail({ status: 'CANCELLED', allowedActions: [], version: 2 });
    const { calls } = setup({ me: TEACHER, details: [REQUESTER_WAITING, cancelled] });
    const click = u();

    await click.click(await screen.findByRole('button', { name: 'Annuler la demande' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Annuler cette demande ?')).toBeVisible();
    await click.click(within(dialog).getByRole('button', { name: 'Oui, annuler la demande' }));

    await waitFor(() => expect(calls.actions).toEqual([{ action: 'CANCEL', version: 1 }]));
    expect(await screen.findByText('Annulée')).toBeVisible();
    expect(screen.queryByText('En attente')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annuler la demande' })).toBeNull();
  });

  it('ancienne demande close dès la prise (R18) : « Karim s’occupe de votre demande. », sa réponse, aucune action', async () => {
    setup({ me: TEACHER, details: [REQUESTER_TAKEN], messages: [KARIM_REPLY] });

    expect(await screen.findByRole('heading', { level: 1, name: 'Ma demande' })).toBeVisible();
    expect(screen.getByText('Prise en charge')).toBeVisible();
    expect(screen.getByText('Karim s’occupe de votre demande.')).toBeVisible();
    // Le statut « Clôturée » n'est pas affiché : pour l'enseignante, la demande est prise en charge.
    expect(screen.queryByText('Clôturée')).toBeNull();
    expect(screen.queryByRole('button', { name: /Annuler|Clôturer|Renvoyer|Valider|Changer|Accepter|Commencer/ })).toBeNull();
    expect(await screen.findByText('Réponse de Karim · 10:03')).toBeVisible();
    expect(screen.getByText('Message vocal · 0:04')).toBeVisible();
    expect(screen.getByText('Vous → Surveillance · 10:02')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Annuler la demande' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Répondre/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retour à l’accueil' })).toBeVisible();
  });

  it('discussion ouverte après la prise (023, D7) : fil des deux côtés, réponse possible, « Clôturer » facultatif', async () => {
    const open = detail({ ...REQUESTER_TAKEN, status: 'ACCEPTED', allowedActions: ['CLOSE'], canWriteInThread: true });
    const mine = { ...KARIM_REPLY, id: 'm2', kind: 'TEXT', author: { id: 'u1', displayName: 'Mme Durand' }, text: 'Merci, salle 12.', voice: null };
    const { calls } = setup({ me: TEACHER, details: [open], messages: [mine, KARIM_REPLY] });

    expect(await screen.findByText('Karim s’occupe de votre demande.')).toBeVisible();
    const reply = await screen.findByText('Réponse de Karim · 10:03');
    const own = screen.getByText('Merci, salle 12.');
    expect(screen.getByText('Vous · 10:03')).toBeVisible();
    expect(reply.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clôturer' })).toBeEnabled();

    await u().type(screen.getByLabelText('Votre message'), 'Vous arrivez ?');
    await u().click(screen.getByRole('button', { name: 'Envoyer le message' }));
    await waitFor(() => expect(calls.gets).toContain('POST /api/requests/r1/messages'));
  });

  it('photo ou PDF sans texte : visible dans la discussion de l’expéditrice', async () => {
    const open = detail({ ...REQUESTER_TAKEN, status: 'ACCEPTED', allowedActions: ['CLOSE'], canWriteInThread: true });
    const pdf = { ...KARIM_REPLY, kind: 'TEXT', voice: null, attachments: [{ fileId: 'f-pdf', kind: 'DOCUMENT', originalName: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }] };
    setup({ me: TEACHER, details: [open], messages: [pdf] });
    expect(await screen.findByText('Réponse de Karim · 10:03')).toBeVisible();
    expect(document.querySelector('a[href*="/api/files/f-pdf"]')).not.toBeNull();
  });

  it('longue discussion : « Afficher les messages précédents » ; un message d’un autre jour porte sa date', async () => {
    const open = detail({ ...REQUESTER_TAKEN, status: 'ACCEPTED', allowedActions: ['CLOSE'], canWriteInThread: true });
    const later = { ...KARIM_REPLY, id: 'm9', kind: 'TEXT', text: 'Toujours là', voice: null, createdAt: new Date(Date.parse(T_TAKEN) + 48 * 3_600_000).toISOString() };
    setup({ me: TEACHER, details: [open], messages: [later], olderMessages: [KARIM_REPLY] });
    expect(await screen.findByText('Toujours là')).toBeVisible();
    expect(screen.getByText(`Réponse de Karim · ${formatDateTime(later.createdAt)}`)).toBeVisible();
    await u().click(screen.getByRole('button', { name: 'Afficher les messages précédents' }));
    expect(await screen.findByText('Réponse de Karim · 10:03')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Afficher les messages précédents' })).toBeNull();
  });

  it('« Clôturer » une discussion vocale demande confirmation, puis elle est annoncée close', async () => {
    const open = detail({ ...REQUESTER_TAKEN, status: 'ACCEPTED', allowedActions: ['CLOSE'], canWriteInThread: true });
    const { calls } = setup({ me: TEACHER, details: [open], messages: [KARIM_REPLY] });
    await u().click(await screen.findByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clôturer cette discussion ?' });
    expect(calls.actions).toHaveLength(0);
    await u().click(within(dialog).getByRole('button', { name: 'Oui, clôturer' }));
    await waitFor(() => expect(calls.actions).toEqual([expect.objectContaining({ action: 'CLOSE' })]));
  });

  it('discussion close après l’échange : « Discussion clôturée », plus « s’occupe de »', async () => {
    const closed = detail({ ...REQUESTER_TAKEN, timestamps: { ...REQUESTER_TAKEN.timestamps, closedAt: new Date(Date.parse(T_TAKEN) + 600_000).toISOString() } });
    setup({ me: TEACHER, details: [closed], messages: [KARIM_REPLY] });
    expect(await screen.findByText('Discussion clôturée')).toBeVisible();
    expect(screen.getByText(/^Prise en charge par Karim/)).toBeVisible();
    expect(screen.queryByText(/s’occupe de votre demande/)).toBeNull();
  });

  it('preneur désactivé : l’expéditrice est prévenue, sans formulaire qui n’irait à personne', async () => {
    const open = detail({ ...REQUESTER_TAKEN, status: 'ACCEPTED', allowedActions: ['CLOSE'], canWriteInThread: true, assigneeUnavailable: true });
    setup({ me: TEACHER, details: [open], messages: [KARIM_REPLY] });
    expect(await screen.findByText(/Karim n’est plus disponible/)).toBeVisible();
    expect(screen.queryByText(/s’occupe de votre demande/)).toBeNull();
    expect(screen.queryByLabelText('Votre message')).toBeNull();
    expect(screen.getByRole('button', { name: 'Clôturer' })).toBeEnabled();
  });

  it('avant la prise : pas de formulaire de réponse', async () => {
    setup({ me: TEACHER, details: [detail({ allowedActions: ['CANCEL'], canWriteInThread: true })] });
    expect(await screen.findByText('En attente')).toBeVisible();
    expect(screen.queryByLabelText('Votre message')).toBeNull();
  });

  it('toutes les actions permises au demandeur sont proposées, sans liste figée : « Clôturer » une fois terminée', async () => {
    const done = detail({
      status: 'DONE',
      assignee: KARIM,
      allowedActions: ['CLOSE', 'REQUEST_CORRECTION'],
      timestamps: { ...detail().timestamps, assignedAt: T_TAKEN, acceptedAt: T_TAKEN },
    });
    setup({ me: TEACHER, details: [done], messages: [KARIM_REPLY] });

    expect(await screen.findByRole('button', { name: 'Clôturer' })).toBeEnabled();
    // Statut réel (M6) : « Terminée », plus « Prise en charge ».
    expect(screen.getByText('Terminée')).toBeVisible();
    expect(screen.queryByText('Prise en charge')).toBeNull();
    expect(screen.queryByText(/s’occupe de votre demande/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Renvoyer à corriger' })).toBeEnabled();
    // Demande en lecture seule : pas de bouton grisé « Annuler la demande » ni « Changer la priorité ».
    expect(screen.queryByRole('button', { name: 'Annuler la demande' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Changer la priorité' })).toBeNull();
  });

  it('ancienne demande « En cours » chez le preneur : toujours « Prise en charge »', async () => {
    setup({ me: TEACHER, details: [detail({ ...REQUESTER_TAKEN, status: 'IN_PROGRESS', allowedActions: [] })], messages: [KARIM_REPLY] });
    expect(await screen.findByText('Karim s’occupe de votre demande.')).toBeVisible();
    expect(screen.getByText('Prise en charge')).toBeVisible();
  });

  it.each([['TO_CORRECT', 'À corriger']] as const)('statut réel d’une ancienne demande (%s → « %s »), jamais « Prise en charge »', async (status, label) => {
    setup({ me: TEACHER, details: [detail({ ...REQUESTER_TAKEN, status, allowedActions: [] })], messages: [KARIM_REPLY] });
    expect(await screen.findByText(label)).toBeVisible();
    expect(screen.queryByText('Prise en charge')).toBeNull();
  });

  it('prise en charge sans action permise : aucun bouton d’action', async () => {
    setup({ me: TEACHER, details: [detail({ ...REQUESTER_TAKEN, allowedActions: [] })], messages: [KARIM_REPLY] });
    expect(await screen.findByText('Karim s’occupe de votre demande.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Annuler|Clôturer|Renvoyer|Valider|Changer|Accepter|Commencer/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retour à l’accueil' })).toBeVisible();
  });

  it('une demande annulée n’est jamais « En attente »', async () => {
    setup({ me: TEACHER, details: [detail({ status: 'CANCELLED', allowedActions: [] })] });
    expect(await screen.findByText('Annulée')).toBeVisible();
    expect(screen.queryByText('En attente')).toBeNull();
  });

  it('« Retour à l’accueil » ramène à l’accueil', async () => {
    const { router } = setup({ me: TEACHER, details: [REQUESTER_WAITING] });
    await u().click(await screen.findByRole('button', { name: 'Retour à l’accueil' }));
    expect(router.state.location.pathname).toBe('/');
  });

  it('un événement temps réel « request:updated » relit la demande : la prise en charge s’affiche', async () => {
    const { socket } = setup({ me: TEACHER, details: [REQUESTER_WAITING, REQUESTER_TAKEN], messages: [KARIM_REPLY] });
    expect(await screen.findByText('En attente')).toBeVisible();

    act(() => socket.emit('request:updated', { requestId: 'r1' }));

    expect(await screen.findByText('Karim s’occupe de votre demande.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Annuler la demande' })).toBeNull();
  });
});

describe('« Nouvelle demande » (membre)', () => {
  it('enseignante, catégorie · heure, lecteur, consigne et bouton vert « Répondre en vocal »', async () => {
    setup({ me: MEMBER, details: [MEMBER_OPEN] });

    expect(await screen.findByRole('heading', { level: 1, name: 'Nouvelle demande' })).toBeVisible();
    expect(screen.getByText('Mme Durand')).toBeVisible();
    expect(screen.getByText('Surveillance · 10:02')).toBeVisible();
    expect(screen.getByText('Message vocal · 0:07')).toBeVisible();
    expect(screen.getByText('En répondant, vous prenez cette demande en charge.')).toBeVisible();

    const reply = screen.getByRole('button', { name: 'Répondre en vocal' });
    expect(reply).toBeVisible();
    expect(getComputedStyle(reply).backgroundColor).toBe('rgb(23, 101, 61)');
    expect(voiceHome.reply).toBe('#17653D');
    // Ni fil, ni annulation, ni actions de la fiche habituelle.
    expect(screen.queryByLabelText('Votre message')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annuler la demande' })).toBeNull();
  });

  it('le bouton fait au moins 44 px de haut', async () => {
    setup({ me: MEMBER, details: [MEMBER_OPEN] });
    const reply = await screen.findByRole('button', { name: 'Répondre en vocal' });
    expect(parseInt(getComputedStyle(reply).minHeight, 10)).toBeGreaterThanOrEqual(44);
  });
});

describe('Vue des autres agents', () => {
  it('« Prise en charge par Karim à 10:03 » et « Aucune action de votre part. », sans vocal ni fil', async () => {
    setup({ me: MEMBER, details: [SUMMARY_TAKEN] });

    expect(await screen.findByText('Prise en charge par Karim à 10:03')).toBeVisible();
    expect(screen.getByText('Aucune action de votre part.')).toBeVisible();
    expect(screen.getByText('Mme Durand')).toBeVisible();
    expect(screen.getByText('Surveillance · 10:02')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('audio')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/messages') || String(url).includes('/history'))).toBe(false);
  });

  it('super administrateur hors de la catégorie (023, D8) : la fiche avec le vocal, sans pouvoir répondre', async () => {
    setup({ me: SUPER_ADMIN, details: [detail()] });
    expect(await screen.findByRole('heading', { name: 'Message vocal — Surveillance' })).toBeVisible();
    expect(document.querySelector('audio')).not.toBeNull();
    expect(screen.queryByLabelText('Votre message')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Répondre en vocal' })).toBeNull();
  });

  it('une demande annulée sans preneur n’affiche ni « Prise en charge par » ni « En attente »', async () => {
    setup({ me: MEMBER, details: [detail({ broadcastView: 'SUMMARY', status: 'CANCELLED', voice: null })] });
    expect(await screen.findByText('Annulée')).toBeVisible();
    expect(screen.queryByText(/Prise en charge par/)).toBeNull();
    expect(screen.queryByText('En attente')).toBeNull();
  });

  it('passe en direct de « Nouvelle demande » à la vue résumé quand un collègue la prend', async () => {
    const { socket } = setup({ me: MEMBER, details: [MEMBER_OPEN, SUMMARY_TAKEN] });
    expect(await screen.findByRole('button', { name: 'Répondre en vocal' })).toBeVisible();

    act(() => socket.emit('request:updated', { requestId: 'r1' }));

    expect(await screen.findByText('Prise en charge par Karim à 10:03')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Répondre en vocal' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Nouvelle demande' })).toBeNull();
  });
});

describe('Répondre en vocal', () => {
  it('ouvre l’enregistreur vert, téléverse le vocal puis prend la demande (un seul clientId)', async () => {
    const { calls } = setup({ me: MEMBER, details: [MEMBER_OPEN] });

    await replyByVoice();

    await waitFor(() => expect(calls.replies).toHaveLength(1));
    expect(calls.files).toHaveLength(1);
    expect(calls.files[0].get('kind')).toBe('VOICE');
    expect(calls.replies[0]).toEqual({ voiceFileId: 'f-up-1', clientId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it('l’enregistreur est vert, plein écran, et « Annuler » le ferme sans rien envoyer', async () => {
    const { calls } = setup({ me: MEMBER, details: [MEMBER_OPEN] });
    const click = u();

    await click.click(await screen.findByRole('button', { name: 'Répondre en vocal' }));
    const surface = await screen.findByTestId('reply-recorder');
    expect(getComputedStyle(surface).backgroundColor).toBe('rgb(23, 101, 61)');
    await waitFor(() => expect(FakeMediaRecorder.instances[0]?.state).toBe('recording'));
    await advance(2_000);
    expect(screen.getByText('Enregistrement… 0:02')).toBeVisible();

    await click.click(screen.getByRole('button', { name: 'Annuler' }));

    expect(screen.queryByTestId('reply-recorder')).toBeNull();
    expect(FakeMediaRecorder.instances[0].state).toBe('inactive');
    expect(calls.files).toHaveLength(0);
    expect(calls.replies).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Répondre en vocal' })).toBeVisible();
  });

  it('la durée maximale de la réponse est min(120, réglage)', async () => {
    setup({ me: MEMBER, details: [MEMBER_OPEN], settings: { voiceMaxSeconds: 30 } });
    await u().click(await screen.findByRole('button', { name: 'Répondre en vocal' }));
    await waitFor(() => expect(FakeMediaRecorder.instances[0]?.state).toBe('recording'));

    await advance(31_000);

    await waitFor(() => expect(FakeMediaRecorder.instances[0].state).toBe('inactive'));
  });

  it('succès : la demande est à moi et reste ouverte (023, D7), la fiche habituelle et son fil remplacent « Nouvelle demande »', async () => {
    const mine = detail({
      status: 'ACCEPTED',
      assignee: { id: 'u2', displayName: 'Léa' },
      allowedActions: ['CLOSE'],
      canWriteInThread: true,
      version: 2,
      timestamps: { ...detail().timestamps, assignedAt: T_TAKEN, acceptedAt: T_TAKEN },
    });
    setup({ me: MEMBER, details: [MEMBER_OPEN, mine], replies: [() => json(201, mine)] });

    await replyByVoice();

    expect(await screen.findByRole('heading', { name: 'Message vocal — Surveillance' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Nouvelle demande' })).toBeNull();
    expect(screen.queryByText('Demande terminée, consultation uniquement.')).toBeNull();
    expect(await screen.findByLabelText('Votre message')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clôturer' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Commencer|Terminer/ })).toBeNull();
  });

  it('409 REQUEST_ALREADY_TAKEN : « Déjà prise en charge par Karim à 10:03 », plus de bouton, demande relue', async () => {
    const taken = () =>
      apiError(409, 'REQUEST_ALREADY_TAKEN', 'Déjà prise en charge.', { takenBy: { id: 'u3', displayName: 'Karim' }, takenAt: T_TAKEN });
    const { calls } = setup({ me: MEMBER, details: [MEMBER_OPEN, SUMMARY_TAKEN], replies: [taken] });

    await replyByVoice();

    expect(await screen.findByText('Déjà prise en charge par Karim à 10:03')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Répondre en vocal' })).toBeNull();
    expect(screen.queryByTestId('reply-recorder')).toBeNull();
    // Le détail est relu : la vue résumé suit, et le message reste affiché.
    await waitFor(() => expect(calls.gets.filter((g) => g === 'GET /api/requests/r1').length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText('Prise en charge par Karim à 10:03')).toBeVisible();
    expect(screen.getByText('Déjà prise en charge par Karim à 10:03')).toBeVisible();
    expect(calls.replies).toHaveLength(1);
  });

  it('409 sans heure : « Déjà prise en charge par Karim »', async () => {
    const taken = () => apiError(409, 'REQUEST_ALREADY_TAKEN', 'Déjà prise en charge.', { takenBy: { id: 'u3', displayName: 'Karim' }, takenAt: null });
    setup({ me: MEMBER, details: [MEMBER_OPEN], replies: [taken] });

    await replyByVoice();

    expect(await screen.findByText('Déjà prise en charge par Karim')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Répondre en vocal' })).toBeNull();
  });

  it('409 STATE_CHANGED : la demande n’est plus disponible, demande relue, plus de bouton', async () => {
    const { calls } = setup({
      me: MEMBER,
      details: [MEMBER_OPEN, detail({ broadcastView: 'SUMMARY', status: 'CANCELLED', voice: null })],
      replies: [() => apiError(409, 'STATE_CHANGED', 'La demande a changé.')],
    });

    await replyByVoice();

    expect(await screen.findByText('Cette demande n’est plus disponible.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Répondre en vocal' })).toBeNull();
    await waitFor(() => expect(calls.gets.filter((g) => g === 'GET /api/requests/r1').length).toBeGreaterThanOrEqual(2));
  });

  it.each([
    [
      'réseau',
      (): Response => {
        throw new TypeError('fetch failed');
      },
    ],
    ['serveur', () => apiError(500, 'INTERNAL_ERROR', 'Erreur')],
    ['limite', () => apiError(429, 'RATE_LIMITED', 'Trop de demandes')],
    ['session', () => apiError(401, 'UNAUTHENTICATED', 'Session expirée')],
  ])('échec passager (%s) : « Réessayer » garde le vocal, même clientId, un seul téléversement', async (_label, failure) => {
    let attempts = 0;
    const { calls } = setup({
      me: MEMBER,
      details: [MEMBER_OPEN],
      replies: [
        () => {
          attempts += 1;
          return attempts === 1 ? failure() : json(201, REQUESTER_TAKEN);
        },
      ],
    });

    await replyByVoice();

    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    expect(screen.getByRole('alert')).toHaveTextContent(/n’a pas pu être envoyée/);
    expect(screen.getByTestId('reply-recorder')).toBeVisible();
    await u().click(retry);

    await waitFor(() => expect(calls.replies).toHaveLength(2));
    expect(calls.replies[1]).toEqual(calls.replies[0]); // même clientId, même vocal
    expect(calls.files).toHaveLength(1);
  });

  it('400 vocal trop long : message clair, enregistrement jeté, « Réessayer » recommence un enregistrement', async () => {
    const tooLong = () => apiError(400, 'VALIDATION_ERROR', 'Données invalides.', { fields: [{ field: 'voiceFileId', message: 'trop long' }] });
    const { calls } = setup({ me: MEMBER, details: [MEMBER_OPEN], replies: [tooLong] });

    await replyByVoice();

    expect(await screen.findByText(/trop longue ou illisible/)).toBeVisible();
    expect(calls.replies).toHaveLength(1);
    await u().click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(FakeMediaRecorder.instances).toHaveLength(2));
    await waitFor(() => expect(FakeMediaRecorder.instances[1].state).toBe('recording'));
    expect(calls.replies).toHaveLength(1);
  });

  it('micro refusé : explication et « Réessayer », rien n’est envoyé', async () => {
    installFakeMedia({ permission: 'denied' });
    const { calls } = setup({ me: MEMBER, details: [MEMBER_OPEN] });

    await u().click(await screen.findByRole('button', { name: 'Répondre en vocal' }));

    expect(await screen.findByText('Le micro est bloqué')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeVisible();
    expect(calls.files).toHaveLength(0);
  });
});

describe('Choix de la vue', () => {
  it('le membre qui a pris la demande (FULL, sans « TAKE ») garde la fiche habituelle avec son fil', async () => {
    const mine = detail({ status: 'CLOSED', assignee: { id: 'u2', displayName: 'Léa' }, allowedActions: [], canWriteInThread: false });
    setup({ me: MEMBER, details: [mine] });

    expect(await screen.findByRole('heading', { name: 'Message vocal — Surveillance' })).toBeVisible();
    expect(await screen.findByLabelText('Votre message')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Nouvelle demande' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Ma demande' })).toBeNull();
  });

  it('demande non diffusée : fiche habituelle inchangée, même pour son demandeur', async () => {
    const classic = detail({ broadcastView: undefined, allowedActions: ['CANCEL', 'CHANGE_PRIORITY'], canWriteInThread: true });
    setup({ me: TEACHER, details: [classic] });

    expect(await screen.findByRole('heading', { name: 'Message vocal — Surveillance' })).toBeVisible();
    expect(await screen.findByLabelText('Votre message')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Changer la priorité' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Ma demande' })).toBeNull();
  });
});
