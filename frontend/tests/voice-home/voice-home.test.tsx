import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material/styles';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/api/settings';
import type { Me } from '../../src/api/types';
import { routes } from '../../src/app/routes';
import { createAppTheme } from '../../src/app/theme';
import { voiceHome } from '../../src/design/tokens';
import { hasVoiceHome } from '../../src/features/home/access';
import { VoiceHome } from '../../src/features/voice-home/VoiceHome';
import { voiceRecordPath } from '../../src/features/voice-home/api';

/**
 * 022 (Task 8) : accueil vocal de l'enseignant derrière le réglage `teacherVoiceHomeEnabled` : trois grands boutons,
 * en-tête compact sur `/`, repli à l'accueil habituel quand le réglage est éteint ou que le compte n'est pas enseignant.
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

const outbox = new Map<string, unknown>();
vi.mock('idb-keyval', () => ({
  createStore: () => 'store',
  get: async (key: string) => outbox.get(key),
  set: async (key: string, value: unknown) => void outbox.set(key, value),
  del: async (key: string) => void outbox.delete(key),
  values: async () => [...outbox.values()],
}));

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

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
};
const SUPERVISOR: Me = { ...TEACHER, isTeacher: false, isSupervisor: true, displayName: 'M. Surveillant' };

const ALL_AVAILABLE = [
  { button: 'ADMINISTRATION', categoryId: 'c1', available: true },
  { button: 'SURVEILLANCE', categoryId: 'c2', available: true },
  { button: 'CLEANING', categoryId: 'c3', available: true },
];

// WCAG 2.1 : luminance relative et rapport de contraste.
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** « rgb(r, g, b) » calculé par le navigateur, en #RRGGBB. */
function toHex(rgb: string): string {
  const [r, g, b] = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb)!.slice(1).map(Number);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}
const bg = (el: Element) => toHex(getComputedStyle(el).backgroundColor);
const fg = (el: Element) => toHex(getComputedStyle(el).color);

function stubMedia(desktop: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: desktop && query.includes('min-width'),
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

interface Setup {
  me?: Me;
  flag?: boolean;
  desktop?: boolean;
  buttons?: () => Response | Promise<Response>;
  /** Lecture des réglages : par défaut réussie ; une promesse jamais résolue simule le chargement. */
  settings?: () => Response | Promise<Response>;
  dark?: boolean;
}

function stubFetch({ me = TEACHER, flag = true, buttons = () => json(200, ALL_AVAILABLE), settings }: Setup): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/auth/me') return json(200, me);
      if (url === '/api/settings/client') return settings ? settings() : json(200, { ...DEFAULT_CLIENT_SETTINGS, teacherVoiceHomeEnabled: flag });
      if (url === '/api/categories/home-buttons') return buttons();
      if (url.includes('/api/notifications')) return json(200, { items: [], nextCursor: null, unreadTotal: 0 });
      if (url === '/api/requests/tracking') return json(200, { pending: 3, handled: 1, archived: 12 });
      if (url.startsWith('/api/requests?')) return json(200, { items: [], nextCursor: null });
      if (url === '/api/categories') return json(200, []);
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  return urls;
}

function renderApp(path: string, setup: Setup = {}) {
  stubMedia(setup.desktop ?? false);
  const urls = stubFetch(setup);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={createAppTheme(setup.dark ? 'dark' : 'light')}>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { urls, router };
}

/** VoiceHome seul, avec une route d'arrivée factice pour observer la navigation. */
function renderHome(setup: Setup = {}) {
  stubMedia(false);
  stubFetch(setup);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/', element: <VoiceHome me={setup.me ?? TEACHER} /> },
      { path: '/vocal/:button', element: <p>écran d’enregistrement</p> },
    ],
    { initialEntries: ['/'] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}

const BUTTON_LABELS = ['Administration', 'Surveillance', 'Femme de ménage'];

describe('hasVoiceHome', () => {
  const on = { ...DEFAULT_CLIENT_SETTINGS, teacherVoiceHomeEnabled: true };

  it('vrai seulement pour un employé enseignant, réglage allumé', () => {
    expect(hasVoiceHome(TEACHER, on)).toBe(true);
    expect(hasVoiceHome(TEACHER, DEFAULT_CLIENT_SETTINGS)).toBe(false);
    expect(hasVoiceHome(SUPERVISOR, on)).toBe(false);
    expect(hasVoiceHome({ ...TEACHER, role: 'ADMIN' }, on)).toBe(false);
    expect(hasVoiceHome({ ...TEACHER, role: 'SUPER_ADMIN' }, on)).toBe(false);
    expect(hasVoiceHome({ ...TEACHER, role: 'PARENT' }, on)).toBe(false);
    expect(hasVoiceHome(undefined, on)).toBe(false);
  });

  it('un enseignant aussi surveillant a l’accueil vocal', () => {
    expect(hasVoiceHome({ ...TEACHER, isSupervisor: true }, on)).toBe(true);
  });
});

describe('Couleurs de l’accueil vocal', () => {
  it('reprend exactement les valeurs de la maquette', () => {
    expect(voiceHome.background).toBe('#E8F0F8');
    expect(voiceHome.text).toBe('#14213D');
    expect(voiceHome.buttons).toEqual({ ADMINISTRATION: '#0A12B8', SURVEILLANCE: '#A8420C', CLEANING: '#862A91' });
  });

  it.each(Object.entries(voiceHome.buttons))('blanc sur %s ≥ 4,5:1', (_name, color) => {
    expect(contrast('#FFFFFF', color)).toBeGreaterThanOrEqual(4.5);
  });

  it('textes sur fond de page, et texte vert sur fond « prise en charge » ≥ 4,5:1', () => {
    expect(contrast(voiceHome.text, voiceHome.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(voiceHome.textSecondary, voiceHome.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(voiceHome.textSecondary, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(voiceHome.taken, voiceHome.takenLight)).toBeGreaterThanOrEqual(4.5);
  });

  it('bouton indisponible : texte ≥ 4,5:1 sur son fond', () => {
    expect(contrast(voiceHome.disabled.text, voiceHome.disabled.background)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('voiceRecordPath', () => {
  it('une adresse par bouton', () => {
    expect(voiceRecordPath('ADMINISTRATION')).toBe('/vocal/administration');
    expect(voiceRecordPath('SURVEILLANCE')).toBe('/vocal/surveillance');
    expect(voiceRecordPath('CLEANING')).toBe('/vocal/cleaning');
  });
});

describe('VoiceHome', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('salue l’enseignant, pose la question et montre les trois boutons dans l’ordre, avec l’indication', async () => {
    renderHome();
    expect(screen.getByText('Bonjour')).toBeVisible();
    expect(screen.getByText('Mme Durand')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeVisible();
    const buttons = await screen.findAllByRole('button', { name: /Administration|Surveillance|Femme de ménage/ });
    expect(buttons.map((b) => b.getAttribute('aria-labelledby') && b.textContent?.trim())).toEqual(BUTTON_LABELS);
    for (const [i, name] of BUTTON_LABELS.entries()) expect(buttons[i]).toHaveAccessibleName(name);
    await waitFor(() => buttons.forEach((b) => expect(b).toBeEnabled()));
    expect(screen.getByText('Touchez un bouton pour envoyer un message vocal')).toBeVisible();
  });

  it('un bouton disponible ouvre l’écran d’enregistrement de son bouton', async () => {
    const { router } = renderHome();
    const button = await screen.findByRole('button', { name: 'Surveillance' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(router.state.location.pathname).toBe('/vocal/surveillance');
    expect(await screen.findByText('écran d’enregistrement')).toBeVisible();
  });

  it('un bouton indisponible est désactivé, avec « Pas encore disponible », et ne navigue pas', async () => {
    const { router } = renderHome({
      buttons: () =>
        json(200, [
          { button: 'ADMINISTRATION', categoryId: 'c1', available: true },
          { button: 'SURVEILLANCE', categoryId: null, available: false },
          { button: 'CLEANING', categoryId: 'c3', available: false },
        ]),
    });
    const surveillance = await screen.findByRole('button', { name: 'Surveillance' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Administration' })).toBeEnabled());
    expect(surveillance).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Femme de ménage' })).toBeDisabled();
    expect(within(surveillance).getByText('Pas encore disponible')).toBeVisible();
    expect(screen.getAllByText('Pas encore disponible')).toHaveLength(2);
    expect(surveillance).toHaveAccessibleDescription('Pas encore disponible');
    await userEvent.setup({ pointerEventsCheck: 0 }).click(surveillance);
    expect(router.state.location.pathname).toBe('/');
  });

  it('pendant le chargement, les trois boutons sont là mais désactivés', () => {
    renderHome({ buttons: () => new Promise<Response>(() => undefined) });
    for (const name of BUTTON_LABELS) expect(screen.getByRole('button', { name })).toBeDisabled();
  });

  it('en cas d’erreur : boutons désactivés, message et « Réessayer » qui relit la liste', async () => {
    let calls = 0;
    renderHome({
      buttons: () => (++calls === 1 ? json(500, { error: { code: 'INTERNAL', message: 'Erreur.' } }) : json(200, ALL_AVAILABLE)),
    });
    expect(await screen.findByText('Impossible de charger vos boutons.')).toBeVisible();
    for (const name of BUTTON_LABELS) expect(screen.getByRole('button', { name })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Administration' })).toBeEnabled());
    expect(screen.queryByText('Impossible de charger vos boutons.')).toBeNull();
  });

  it('la boîte d’envoi reste visible', async () => {
    outbox.set('o1', {
      id: 'o1',
      type: 'request',
      savedAt: '2026-11-10T08:00:00.000Z',
      lastError: 'Envoi impossible.',
      categoryName: 'Photocopies',
      payload: { clientId: 'o1', title: 'Affiches A3 hors ligne', categoryId: 'cat-a', priority: 'NORMAL' },
    });
    renderHome();
    const region = await screen.findByRole('region', { name: 'Boîte d’envoi' });
    expect(within(region).getByText('Affiches A3 hors ligne')).toBeVisible();
  });
});

describe('Accueil selon le réglage et le compte', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('réglage allumé, enseignant : accueil vocal, sans demandes rapides ni suivi', async () => {
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /Demande urgente/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Demande normale/ })).toBeNull();
    expect(screen.queryByText('Suivi de mes demandes')).toBeNull();
    expect(screen.queryByRole('button', { name: /Scanner un QR code/ })).not.toBeNull(); // dans l'en-tête
  });

  it('réglage éteint : accueil habituel inchangé (deux demandes rapides et suivi)', async () => {
    renderApp('/', { flag: false });
    expect(await screen.findByRole('region', { name: 'Suivi de mes demandes' })).toBeVisible();
    expect(screen.getByRole('link', { name: /Demande urgente/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /Demande normale/ })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeNull();
  });

  it('réglage éteint : aucune lecture des boutons d’accueil', async () => {
    const { urls } = renderApp('/', { flag: false });
    await screen.findByRole('region', { name: 'Suivi de mes demandes' });
    expect(urls).not.toContain('/api/categories/home-buttons');
  });

  it('surveillant seul, réglage allumé : garde son accueil', async () => {
    renderApp('/', { me: SUPERVISOR });
    expect(await screen.findByRole('region', { name: 'Suivi de mes demandes' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeNull();
    expect(screen.getByRole('link', { name: /Demande urgente/ })).toBeVisible();
  });

  it('administrateur enseignant, réglage allumé : pas d’accueil vocal', async () => {
    renderApp('/', { me: { ...TEACHER, role: 'ADMIN' } });
    expect(await screen.findByRole('heading', { name: 'Mes demandes' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeNull();
  });
});

describe('En-tête compact de l’accueil vocal (téléphone)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  // Le premier « banner » est l'en-tête de l'application (une page peut en ajouter un).
  const header = () => screen.getAllByRole('banner')[0];

  it('menu, logo et nom, icône QR et cloche ; la déconnexion n’est plus dans l’en-tête', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    const bar = within(header());
    expect(bar.getByRole('button', { name: 'Ouvrir le menu' })).toBeVisible();
    expect(bar.getByText('La Joconde Jumelle')).toBeVisible();
    expect(bar.getByRole('button', { name: /Scanner un QR code/ })).toBeVisible();
    expect(bar.getByRole('button', { name: /Notifications/ })).toBeVisible();
    expect(bar.queryByRole('button', { name: 'Se déconnecter' })).toBeNull();
    const logo = header().querySelector('img');
    expect(logo?.getAttribute('src')).toContain('logo-jg.png');
  });

  it('maquette : QR puis cloche à droite, alignés sur la marge des cartes (16 px), et non collés au bord', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    const style = getComputedStyle(header());
    // Même marge que le contenu de la page (px: 2 de AppLayout), comme les cartes et les boutons de la maquette.
    expect(style.paddingLeft).toBe('16px');
    expect(style.paddingRight).toBe('16px');
    const buttons = within(header()).getAllByRole('button');
    expect(buttons.at(-2)?.getAttribute('aria-label') ?? buttons.at(-2)?.textContent).toMatch(/Scanner un QR code/);
    expect(buttons.at(-1)?.getAttribute('aria-label') ?? buttons.at(-1)?.textContent).toMatch(/Notifications/);
  });

  it('la déconnexion reste accessible dans le menu', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    await userEvent.click(within(header()).getByRole('button', { name: 'Ouvrir le menu' }));
    const drawer = await screen.findByRole('presentation');
    const logout = within(drawer).getByRole('button', { name: 'Se déconnecter' });
    expect(logout).toBeVisible();
    expect(within(drawer).getByRole('link', { name: /Mon profil/ })).toBeVisible();
  });

  it('l’icône QR ouvre le lecteur de QR code existant', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    await userEvent.click(within(header()).getByRole('button', { name: /Scanner un QR code/ }));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it('les autres pages gardent l’en-tête habituel, avec la déconnexion', async () => {
    renderApp('/demandes');
    await waitFor(() => expect(within(header()).getByRole('button', { name: 'Se déconnecter' })).toBeVisible());
    expect(within(header()).queryByRole('button', { name: /Scanner un QR code/ })).toBeNull();
  });

  it('réglage éteint : l’en-tête de l’accueil est l’en-tête habituel', async () => {
    renderApp('/', { flag: false });
    await screen.findByRole('region', { name: 'Suivi de mes demandes' });
    expect(within(header()).getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
    expect(within(header()).queryByRole('button', { name: /Scanner un QR code/ })).toBeNull();
  });
});

describe('Accueil vocal sur ordinateur', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('la barre latérale reste, avec l’icône QR près de la cloche', async () => {
    renderApp('/', { desktop: true });
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    const side = within(screen.getByRole('complementary'));
    expect(side.getByRole('button', { name: /Scanner un QR code/ })).toBeVisible();
    expect(side.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
  });
});


describe('Mode sombre : l’en-tête compact reste lisible', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('fond clair fixe, menu, nom, QR et cloche ≥ 4,5:1 même avec le thème sombre', async () => {
    renderApp('/', { dark: true });
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    const header = screen.getAllByRole('banner')[0];
    const background = bg(header);
    expect(background).toBe(voiceHome.surface);
    const elements = [
      within(header).getByRole('button', { name: 'Ouvrir le menu' }),
      within(header).getByText('La Joconde Jumelle'),
      within(header).getByRole('button', { name: /Scanner un QR code/ }),
      within(header).getByRole('button', { name: /Notifications/ }),
    ];
    for (const el of elements) expect(contrast(fg(el), background)).toBeGreaterThanOrEqual(4.5);
    // Les icônes sont posées sur leur propre tuile : lisibles sur celle-ci.
    for (const el of elements.slice(2)) expect(contrast(fg(el), bg(el))).toBeGreaterThanOrEqual(4.5);
  });

  it('le corps de l’accueil garde ses couleurs de la maquette (texte foncé sur fond clair)', async () => {
    renderApp('/', { dark: true });
    const heading = await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    expect(fg(heading)).toBe(voiceHome.text);
  });
});

describe('Mode sombre : la boîte d’envoi reste lisible sur le fond clair de l’accueil', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('texte de la demande hors ligne ≥ 4,5:1 sur le fond de la carte, thème sombre', async () => {
    outbox.set('o1', {
      id: 'o1',
      type: 'request',
      savedAt: '2026-11-10T08:00:00.000Z',
      lastError: 'Envoi impossible.',
      categoryName: 'Photocopies',
      payload: { clientId: 'o1', title: 'Affiches A3 hors ligne', categoryId: 'cat-a', priority: 'NORMAL' },
    });
    renderApp('/', { dark: true });
    const title = await screen.findByText('Affiches A3 hors ligne');
    // Fond effectif : premier ancêtre au fond non transparent, sinon le fond de page de la maquette.
    let node: Element | null = title;
    let background: string = voiceHome.background;
    while (node) {
      const value = getComputedStyle(node).backgroundColor;
      if (value && value !== 'transparent' && !/rgba\(0, 0, 0, 0\)/.test(value)) {
        background = toHex(value);
        break;
      }
      node = node.parentElement;
    }
    expect(contrast(fg(title), background)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('Boutons de même hauteur', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('la grille impose une seule hauteur de ligne (1fr), même si un bouton est plus haut', async () => {
    renderHome({
      buttons: () =>
        json(200, [
          { button: 'ADMINISTRATION', categoryId: 'c1', available: true },
          { button: 'SURVEILLANCE', categoryId: null, available: false },
          { button: 'CLEANING', categoryId: 'c3', available: true },
        ]),
    });
    const grid = (await screen.findByRole('region', { name: 'De qui avez-vous besoin ?' })) as HTMLElement;
    await waitFor(() => expect(within(grid).getByText('Pas encore disponible')).toBeVisible());
    const style = getComputedStyle(grid);
    expect(style.display).toBe('grid');
    expect(style.getPropertyValue('grid-auto-rows')).toBe('1fr');
  });
});

describe('En-tête pendant le chargement des réglages', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
  });

  it('réglages en cours de lecture : l’en-tête habituel (déconnexion visible), jamais le compact', async () => {
    renderApp('/', { settings: () => new Promise<Response>(() => undefined) });
    await screen.findByRole('button', { name: 'Ouvrir le menu' });
    const bar = within(screen.getAllByRole('banner')[0]);
    expect(bar.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
    expect(bar.queryByRole('button', { name: /Scanner un QR code/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeNull();
  });

  it('réglages lus, accueil vocal allumé : l’en-tête compact', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    const bar = within(screen.getAllByRole('banner')[0]);
    expect(bar.queryByRole('button', { name: 'Se déconnecter' })).toBeNull();
    expect(bar.getByRole('button', { name: /Scanner un QR code/ })).toBeVisible();
  });

  it('réglages lus, accueil vocal éteint : l’en-tête habituel', async () => {
    renderApp('/', { flag: false });
    await screen.findByRole('region', { name: 'Suivi de mes demandes' });
    const bar = within(screen.getAllByRole('banner')[0]);
    expect(bar.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
    expect(bar.queryByRole('button', { name: /Scanner un QR code/ })).toBeNull();
  });

  it('un surveillant seul garde l’en-tête habituel pendant le chargement', async () => {
    renderApp('/', { me: SUPERVISOR, settings: () => new Promise<Response>(() => undefined) });
    await screen.findByRole('button', { name: 'Ouvrir le menu' });
    const bar = within(screen.getAllByRole('banner')[0]);
    expect(bar.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
    expect(bar.queryByRole('button', { name: /Scanner un QR code/ })).toBeNull();
  });
});

describe('Icône QR de l’en-tête : même règle que l’ancien bouton', () => {
  const TOKEN = 'c1.0a1b2c3d-1111-4222-8333-444455556666.1.c2ln';
  afterEach(() => {
    vi.unstubAllGlobals();
    outbox.clear();
    delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  });

  async function scanFromHeader(me: Me): Promise<string> {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(() => Promise.reject(new DOMException('refus', 'NotAllowedError'))) },
    });
    const { router } = renderApp('/', { me });
    await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' });
    await userEvent.click(within(screen.getAllByRole('banner')[0]).getByRole('button', { name: /Scanner un QR code/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Scanner le QR code de la classe' });
    await userEvent.type(await within(dialog).findByLabelText('Lien ou code du QR code'), TOKEN);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/gardes/presence'));
    return router.state.location.search;
  }

  it('enseignant seul : pointage de l’enseignant (sans as=surveillant)', async () => {
    expect(await scanFromHeader(TEACHER)).toBe(`?c=${encodeURIComponent(TOKEN)}`);
  });

  it('enseignant aussi surveillant : logique d’enseignant, comme l’ancien accueil (sans as=surveillant)', async () => {
    expect(await scanFromHeader({ ...TEACHER, isSupervisor: true })).toBe(`?c=${encodeURIComponent(TOKEN)}`);
  });
});
