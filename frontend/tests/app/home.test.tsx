import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/api/settings';
import { routes } from '../../src/app/routes';

/** Page d'accueil : tableau de bord pour le super administrateur, « Mes demandes » pour les autres rôles. */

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

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const EMPLOYEE = {
  id: 'u1',
  username: 'enseignante',
  displayName: 'Enseignante',
  jobTitle: null,
  role: 'EMPLOYEE',
  permissions: [],
  mustChangePassword: false,
  isTeacher: false,
  isSupervisor: false,
};
const SUPER_ADMIN = { ...EMPLOYEE, id: 'sa', username: 'superadmin', displayName: 'Super administrateur', role: 'SUPER_ADMIN' };
const ADMIN = { ...EMPLOYEE, id: 'ad', username: 'admin', displayName: 'Admin', role: 'ADMIN' };

function renderAt(path: string, me: unknown, voiceHomeOn = false) {
  // Barre latérale de bureau (point de rupture « md »).
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })),
  );
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/auth/me') return json(200, me);
      if (url.includes('/api/notifications')) return json(200, { items: [], nextCursor: null, unreadTotal: 0 });
      if (voiceHomeOn && url === '/api/settings/client') return json(200, { ...DEFAULT_CLIENT_SETTINGS, teacherVoiceHomeEnabled: true });
      if (voiceHomeOn && url === '/api/categories/home-buttons') return json(200, [{ button: 'TEACHING', categoryId: 'c4', available: true }]);
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { urls, router };
}

const mainNav = () => screen.getByRole('navigation', { name: 'Navigation principale' });

describe('Page d’accueil', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('super administrateur : le tableau de bord, en première entrée de la navigation', async () => {
    const { urls } = renderAt('/', SUPER_ADMIN);
    // Premier rendu : le module du tableau de bord (Recharts) est chargé à la demande.
    expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' }, { timeout: 10_000 })).toBeVisible();
    expect(urls.some((u) => u.startsWith('/api/admin/dashboard/'))).toBe(true);
    expect(screen.getByRole('tab', { name: 'Vue générale' })).toHaveAttribute('aria-selected', 'true');

    const links = within(mainNav()).getAllByRole('link');
    // 012 : la section « Gardes » s'appelle « Surveillance », à la même adresse. 017 : « Communications »
    // pour toute l'administration.
    expect(links.map((l) => l.textContent)).toEqual(['Tableau de bord', 'Mes demandes', 'Nouvelle demande', 'Demandes vocales', 'Surveillance', 'Communications', 'Administrateur']);
    expect(within(mainNav()).getByRole('link', { name: 'Surveillance' })).toHaveAttribute('href', '/gardes');
    expect(links[0]).toHaveAttribute('href', '/');
    expect(links[0]).toHaveAttribute('aria-current', 'page');
    expect(links[1]).toHaveAttribute('href', '/demandes');
  });

  it('super administrateur : « Mes demandes » reste accessible sur /demandes', async () => {
    renderAt('/demandes', SUPER_ADMIN);
    expect(await screen.findByRole('heading', { level: 1, name: 'Mes demandes' })).toBeVisible();
    expect(within(mainNav()).getByRole('link', { name: 'Mes demandes' })).toHaveAttribute('aria-current', 'page');
  });

  it.each([
    ['employé', EMPLOYEE],
    ['admin', ADMIN],
  ])('%s : « Mes demandes » comme avant, sans tableau de bord ni appel /api/admin', async (_label, me) => {
    const { urls } = renderAt('/', me);
    expect(await screen.findByRole('heading', { level: 1, name: 'Mes demandes' })).toBeVisible();
    expect(within(mainNav()).queryByRole('link', { name: 'Tableau de bord' })).not.toBeInTheDocument();
    const mine = within(mainNav()).getByRole('link', { name: 'Mes demandes' });
    expect(mine).toHaveAttribute('href', '/demandes');
    expect(mine).toHaveAttribute('aria-current', 'page');
    expect(urls.some((u) => u.startsWith('/api/admin'))).toBe(false);
  });

  it.each([
    ['admin', ADMIN, true],
    ['employé', EMPLOYEE, false],
  ])('%s : entrée « Administrateur » de la navigation (011) ; plus d’entrée « Restauration »', async (_label, me, shown) => {
    renderAt('/', me);
    await screen.findByRole('heading', { level: 1, name: 'Mes demandes' });
    const admin = within(mainNav()).queryByRole('link', { name: 'Administrateur' });
    if (shown) expect(admin).toHaveAttribute('href', '/admin');
    else expect(admin).not.toBeInTheDocument();
    expect(within(mainNav()).queryByRole('link', { name: 'Restauration' })).not.toBeInTheDocument();
  });

  it('l’ancienne adresse /admin/tableau-de-bord mène à l’accueil, vue conservée', async () => {
    const { router } = renderAt('/admin/tableau-de-bord?vue=delais', SUPER_ADMIN);
    // Premier rendu : le module du tableau de bord (Recharts) est chargé à la demande.
    expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' }, { timeout: 10_000 })).toBeVisible();
    expect(router.state.location.pathname).toBe('/');
    expect(router.state.location.search).toBe('?vue=delais');
  });

  describe('super administrateur membre de l’Administration (022, R20) : accueil vocal', () => {
    const MEMBER = { ...SUPER_ADMIN, voiceHomeButtons: ['TEACHING'] };

    it('l’accueil est l’accueil vocal ; le tableau de bord reste au menu, à sa propre adresse', async () => {
      renderAt('/', MEMBER, true);
      expect(await screen.findByRole('heading', { name: 'De qui avez-vous besoin ?' })).toBeVisible();
      const dashboard = within(mainNav()).getByRole('link', { name: 'Tableau de bord' });
      expect(dashboard).toHaveAttribute('href', '/tableau-de-bord');
      expect(dashboard).not.toHaveAttribute('aria-current');
      expect(within(mainNav()).getByRole('link', { name: 'Accueil' })).toHaveAttribute('aria-current', 'page');
    });

    it('/tableau-de-bord : le tableau de bord, entrée du menu en évidence', async () => {
      const { urls } = renderAt('/tableau-de-bord', MEMBER, true);
      expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' }, { timeout: 10_000 })).toBeVisible();
      expect(urls.some((u) => u.startsWith('/api/admin/dashboard/'))).toBe(true);
      // Réglages lus : l'entrée pointe vers sa propre adresse, en évidence.
      await waitFor(() => expect(within(mainNav()).getByRole('link', { name: 'Tableau de bord' })).toHaveAttribute('aria-current', 'page'));
    });

    it('l’ancienne adresse /admin/tableau-de-bord mène à /tableau-de-bord, vue conservée', async () => {
      const { router } = renderAt('/admin/tableau-de-bord?vue=delais', MEMBER, true);
      expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' }, { timeout: 10_000 })).toBeVisible();
      expect(router.state.location.pathname).toBe('/tableau-de-bord');
      expect(router.state.location.search).toBe('?vue=delais');
    });

    it('réglage éteint : l’ancienne adresse mène à l’accueil (le tableau de bord), vue conservée', async () => {
      const { router } = renderAt('/admin/tableau-de-bord?vue=delais', MEMBER);
      expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' }, { timeout: 10_000 })).toBeVisible();
      expect(router.state.location.pathname).toBe('/');
      expect(router.state.location.search).toBe('?vue=delais');
    });

    it('réglage éteint : le tableau de bord reste l’accueil, comme avant', async () => {
      renderAt('/', MEMBER);
      expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' }, { timeout: 10_000 })).toBeVisible();
      expect(within(mainNav()).getByRole('link', { name: 'Tableau de bord' })).toHaveAttribute('href', '/');
    });
  });

  it('/tableau-de-bord pour un autre rôle : retour à l’accueil, sans appel /api/admin', async () => {
    const { urls, router } = renderAt('/tableau-de-bord', EMPLOYEE);
    expect(await screen.findByRole('heading', { level: 1, name: 'Mes demandes' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/');
    expect(urls.some((u) => u.startsWith('/api/admin'))).toBe(false);
  });
});
