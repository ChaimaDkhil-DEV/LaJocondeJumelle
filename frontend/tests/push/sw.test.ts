import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOTIFICATION_LABELS, type NotificationType } from '../../src/features/notifications/api';
import { en } from '../../src/i18n/en';

/**
 * 014, T022 (contracts/push-payload.md, D7, D10, FR-008, NFR-003) : service worker exécuté avec un
 * `self` simulé. Il compose le texte dans la langue de l'appareil, ne s'affiche pas quand l'application
 * est au premier plan (sauf iPhone/iPad), n'ouvre que l'application et ne met rien en cache.
 */

const SOURCE = readFileSync(join(__dirname, '..', '..', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://ecole.example';

const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** Les 18 types envoyés en push (spec.md, correspondance validée ; 022 : les deux demandes vocales). */
const PUSH_TYPES: NotificationType[] = [
  'URGENT',
  'ASSIGNED',
  'COVERAGE_REQUESTED',
  'COVERAGE_EMPTY_CLASS',
  'COVERAGE_LIFTED',
  'COVERAGE_UPDATED',
  'COVERAGE_EXTENDED',
  'COVERAGE_RELIEF_REQUESTED',
  'COVERAGE_LATE',
  'COVERAGE_DOUBLE_ASSIGNMENT',
  'COVERAGE_SUPPORT_REMINDER',
  'COVERAGE_TAKEOVER_EXPIRED',
  'COVERAGE_ESCALATED',
  'COVERAGE_UNFILLED',
  'COVERAGE_TEACHER_ARRIVED',
  'COVERAGE_ATTENDANCE_ANOMALY',
  'VOICE_REQUEST_NEW',
  'VOICE_REQUEST_TAKEN',
];

interface FakeWindow {
  url: string;
  focused: boolean;
  visibilityState: 'visible' | 'hidden';
  focus: ReturnType<typeof vi.fn>;
  navigate: ReturnType<typeof vi.fn>;
}

const windowClient = (state: Partial<FakeWindow> = {}): FakeWindow => ({
  url: `${ORIGIN}/demandes`,
  focused: false,
  visibilityState: 'hidden',
  focus: vi.fn(async () => undefined),
  navigate: vi.fn(async () => undefined),
  ...state,
});

function loadWorker(options: { lang?: string; userAgent?: string; windows?: FakeWindow[] } = {}) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn(async () => undefined);
  const openWindow = vi.fn(async () => null);
  const claim = vi.fn(async () => undefined);
  const skipWaiting = vi.fn(async () => undefined);
  const self = {
    location: new URL(`${ORIGIN}/sw.js?lang=${options.lang ?? 'fr'}`),
    navigator: { userAgent: options.userAgent ?? DESKTOP },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners[type] = listener;
    },
    registration: { showNotification },
    clients: { matchAll: vi.fn(async () => options.windows ?? []), openWindow, claim },
    skipWaiting,
  };
  new Function('self', SOURCE)(self);

  async function dispatch(type: string, event: Record<string, unknown>) {
    let work: Promise<unknown> = Promise.resolve();
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  }

  return {
    listeners,
    showNotification,
    openWindow,
    claim,
    skipWaiting,
    push: (data: unknown) => dispatch('push', { data: { json: () => data } }),
    click: (data: unknown) => dispatch('notificationclick', { notification: { data, close: vi.fn() } }),
  };
}

const PAYLOAD = { v: 1, id: 'n-1', type: 'COVERAGE_EMPTY_CLASS', place: 'CE1 Vert', url: '/gardes/g-1' };

describe('service worker — push', () => {
  it('affiche le libellé du type et la classe, remplaçable par son identifiant', async () => {
    const sw = loadWorker();
    await sw.push(PAYLOAD);
    expect(sw.showNotification).toHaveBeenCalledWith(
      'Classe vide signalée',
      expect.objectContaining({ body: 'CE1 Vert', tag: 'n-1', data: { url: '/gardes/g-1', id: 'n-1' } }),
    );
  });

  it('compose le texte en anglais pour un appareil en anglais', async () => {
    const sw = loadWorker({ lang: 'en' });
    await sw.push(PAYLOAD);
    expect(sw.showNotification).toHaveBeenCalledWith('Empty class reported', expect.objectContaining({ body: 'CE1 Vert' }));
  });

  it.each(PUSH_TYPES)('%s : mêmes libellés que l’application, en français et en anglais', async (type) => {
    const fr = loadWorker();
    await fr.push({ ...PAYLOAD, type });
    expect(fr.showNotification).toHaveBeenCalledWith(NOTIFICATION_LABELS[type], expect.anything());
    const english = loadWorker({ lang: 'en' });
    await english.push({ ...PAYLOAD, type });
    expect(english.showNotification).toHaveBeenCalledWith(en[NOTIFICATION_LABELS[type]], expect.anything());
  });

  it.each([
    ['ordinateur', DESKTOP],
    ['Android', ANDROID],
  ])('%s : rien quand l’application est visible et active (D10)', async (_label, userAgent) => {
    const sw = loadWorker({ userAgent, windows: [windowClient({ focused: true, visibilityState: 'visible' })] });
    await sw.push(PAYLOAD);
    expect(sw.showNotification).not.toHaveBeenCalled();
  });

  it('affiche quand l’application est ouverte mais pas au premier plan', async () => {
    const sw = loadWorker({ windows: [windowClient({ focused: false, visibilityState: 'visible' }), windowClient()] });
    await sw.push(PAYLOAD);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
  });

  it('iPhone : affiche toujours, même au premier plan (exigence WebKit)', async () => {
    const sw = loadWorker({ userAgent: IPHONE, windows: [windowClient({ focused: true, visibilityState: 'visible' })] });
    await sw.push(PAYLOAD);
    expect(sw.showNotification).toHaveBeenCalledWith('Classe vide signalée', expect.anything());
  });

  it.each([
    ['version inconnue', { ...PAYLOAD, v: 2 }],
    ['type non envoyé en push', { ...PAYLOAD, type: 'MESSAGE_NEW' }],
    ['adresse absolue', { ...PAYLOAD, url: 'https://exemple.test/' }],
    ['adresse sans schéma', { ...PAYLOAD, url: '//exemple.test/' }],
    ['contenu vide', null],
  ])('contenu invalide (%s) : rien sur ordinateur, notification générique sur iPhone', async (_label, data) => {
    const desktop = loadWorker();
    await desktop.push(data);
    expect(desktop.showNotification).not.toHaveBeenCalled();

    const iphone = loadWorker({ userAgent: IPHONE });
    await iphone.push(data);
    expect(iphone.showNotification).toHaveBeenCalledWith('Nouvelle notification', expect.not.objectContaining({ body: expect.anything() }));
  });
});

describe('service worker — demandes vocales diffusées (022, D6)', () => {
  const NEW = { v: 1, id: 'n-9', type: 'VOICE_REQUEST_NEW', place: 'D-2026-000123', url: '/demandes/d-9' };
  const TAKEN = { ...NEW, type: 'VOICE_REQUEST_TAKEN', url: '/demandes/d-9' };

  it('nouvelle demande, français : catégorie dans le titre, enseignant et durée dans le corps', async () => {
    const sw = loadWorker();
    await sw.push({ ...NEW, category: 'Surveillance', who: 'Mme Dupont', seconds: 7 });
    expect(sw.showNotification).toHaveBeenCalledWith(
      'Nouvelle demande : Surveillance',
      expect.objectContaining({
        body: 'Mme Dupont a envoyé un message vocal (0:07). Touchez pour écouter.',
        tag: 'n-9',
        data: { url: '/demandes/d-9', id: 'n-9' },
      }),
    );
  });

  it('nouvelle demande, anglais', async () => {
    const sw = loadWorker({ lang: 'en' });
    await sw.push({ ...NEW, category: 'Surveillance', who: 'Mme Dupont', seconds: 7 });
    expect(sw.showNotification).toHaveBeenCalledWith(
      'New request: Surveillance',
      expect.objectContaining({ body: 'Mme Dupont sent a voice message (0:07). Tap to listen.' }),
    );
  });

  it.each([
    [0, '0:00'],
    [59, '0:59'],
    [60, '1:00'],
    [125, '2:05'],
    [600, '10:00'],
  ])('durée de %i s : %s', async (seconds, shown) => {
    const sw = loadWorker();
    await sw.push({ ...NEW, category: 'Surveillance', who: 'Mme Dupont', seconds });
    expect(sw.showNotification).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ body: expect.stringContaining(`(${shown})`) }));
  });

  it('prise en charge : titre fixe, nom de l’agent dans le corps, en français et en anglais', async () => {
    const fr = loadWorker();
    await fr.push({ ...TAKEN, who: 'M. Martin' });
    expect(fr.showNotification).toHaveBeenCalledWith('Demande prise en charge', expect.objectContaining({ body: 'M. Martin s’occupe de votre demande.' }));
    const english = loadWorker({ lang: 'en' });
    await english.push({ ...TAKEN, who: 'M. Martin' });
    expect(english.showNotification).toHaveBeenCalledWith('Request taken', expect.objectContaining({ body: 'M. Martin is handling your request.' }));
  });

  it.each([
    ['catégorie absente', { who: 'Mme Dupont', seconds: 7 }],
    ['enseignant absent', { category: 'Surveillance', seconds: 7 }],
    ['durée absente', { category: 'Surveillance', who: 'Mme Dupont' }],
    ['durée invalide', { category: 'Surveillance', who: 'Mme Dupont', seconds: -3 }],
    ['durée non numérique', { category: 'Surveillance', who: 'Mme Dupont', seconds: '7' }],
    ['champs de mauvais type', { category: 42, who: ['x'], seconds: null }],
    ['aucun champ', {}],
  ])('nouvelle demande, %s : titre seul, corps = référence', async (_label, extra) => {
    const sw = loadWorker();
    await sw.push({ ...NEW, ...extra });
    expect(sw.showNotification).toHaveBeenCalledWith(NOTIFICATION_LABELS.VOICE_REQUEST_NEW, expect.objectContaining({ body: 'D-2026-000123' }));
  });

  it('prise en charge sans nom : titre seul, corps = référence', async () => {
    const sw = loadWorker();
    await sw.push(TAKEN);
    expect(sw.showNotification).toHaveBeenCalledWith('Demande prise en charge', expect.objectContaining({ body: 'D-2026-000123' }));
  });

  it('les champs vocaux sont ignorés pour tout autre type', async () => {
    const sw = loadWorker();
    await sw.push({ ...PAYLOAD, category: 'Surveillance', who: 'Mme Dupont', seconds: 7 });
    expect(sw.showNotification).toHaveBeenCalledWith('Classe vide signalée', expect.objectContaining({ body: 'CE1 Vert' }));
  });

  it('le clic ouvre la demande avec ?notification=<id>', async () => {
    const sw = loadWorker();
    await sw.click({ url: '/demandes/d-9', id: 'n-9' });
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/demandes/d-9?notification=n-9`);
  });
});

describe('service worker — clic', () => {
  it('dirige une fenêtre existante de l’application vers la ressource et la met au premier plan', async () => {
    const existing = windowClient();
    const sw = loadWorker({ windows: [existing] });
    await sw.click({ url: '/gardes/g-1', id: 'n-1' });
    expect(existing.navigate).toHaveBeenCalledWith(`${ORIGIN}/gardes/g-1?notification=n-1`);
    expect(existing.focus).toHaveBeenCalled();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it('ouvre une fenêtre si l’application n’est pas ouverte', async () => {
    const sw = loadWorker();
    await sw.click({ url: '/demandes/d-1', id: 'n-2' });
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/demandes/d-1?notification=n-2`);
  });

  it('ouvre une fenêtre si la fenêtre existante ne peut pas être dirigée', async () => {
    const existing = windowClient({ navigate: vi.fn(async () => Promise.reject(new TypeError('non contrôlée'))) });
    const sw = loadWorker({ windows: [existing] });
    await sw.click({ url: '/gardes/g-1', id: 'n-1' });
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/gardes/g-1?notification=n-1`);
  });

  it.each(['https://exemple.test/piege', '//exemple.test/piege', 'javascript:alert(1)', 42])(
    'n’ouvre jamais une autre origine (%s)',
    async (url) => {
      const sw = loadWorker();
      await sw.click({ url, id: 'n-3' });
      const [opened] = sw.openWindow.mock.calls[0] as unknown as [string];
      expect(new URL(opened).origin).toBe(ORIGIN);
      expect(new URL(opened).pathname).toBe('/');
    },
  );
});

describe('service worker — cycle de vie et cache', () => {
  it('n’intercepte aucune requête (aucun cache, NFR-003)', () => {
    const sw = loadWorker();
    expect(sw.listeners.fetch).toBeUndefined();
    expect(Object.keys(sw.listeners).sort()).toEqual(['activate', 'install', 'notificationclick', 'push']);
  });

  it('une nouvelle version remplace l’ancienne sans action de l’utilisateur', async () => {
    const sw = loadWorker();
    let work: Promise<unknown> = Promise.resolve();
    sw.listeners.install({ waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
    expect(sw.skipWaiting).toHaveBeenCalled();
    sw.listeners.activate({ waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
    expect(sw.claim).toHaveBeenCalled();
  });
});
