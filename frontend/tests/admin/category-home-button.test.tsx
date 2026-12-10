import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../../src/features/admin/adminRoutes';

/**
 * 022 (D3) — formulaire d'une catégorie : « Bouton de l'accueil enseignant », réservé aux catégories diffusées
 * (mode « À tous les membres »), et avertissement quand une catégorie diffusée n'a aucun membre.
 */

type Call = { url: string; method: string; body: unknown };
type Handler = (url: string, method: string, body: unknown) => Response | undefined;

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const SUPER_ADMIN = { id: 'sa', displayName: 'Super administrateur', role: 'SUPER_ADMIN', permissions: [], mustChangePassword: false };

const USERS = [
  { id: 'e1', username: 'surveillant', displayName: 'Surveillant', jobTitle: null, role: 'EMPLOYEE', active: true, mustChangePassword: false, createdAt: '2026-09-01T08:00:00.000Z', recipientCategories: [] },
  { id: 'm1', username: 'responsable', displayName: 'Responsable administratif', jobTitle: null, role: 'ADMIN', active: true, mustChangePassword: false, createdAt: '2026-09-01T08:00:00.000Z', recipientCategories: [] },
];

const RULES = (['NORMAL', 'URGENT'] as const).map((priority) => ({ priority, validationMinutes: null, takeoverMinutes: 60, completionMinutes: 240 }));

const DIRECT = {
  id: 'c1',
  name: 'Photocopies',
  active: true,
  circuit: 'A_DIRECT',
  routingMode: 'DIRECT',
  creatorRoles: ['EMPLOYEE'],
  closureMode: 'AUTO',
  autoCloseAfterMinutes: 1440,
  finalValidation: false,
  assignmentMode: 'MANUAL',
  autoAssigneeId: null,
  photoRequired: false,
  kind: 'WORK',
  proofMode: 'BOTH',
  homeButton: null,
  recipients: [],
  managers: [],
  deadlineRules: RULES,
};
const BROADCAST = { ...DIRECT, id: 'c2', name: 'Surveillance', routingMode: 'BROADCAST', homeButton: 'SURVEILLANCE', recipients: [{ id: 'e1', displayName: 'Surveillant' }] };

const FIELD = 'Bouton de l’accueil enseignant';
const NO_MEMBER = 'Aucun membre : personne ne pourra envoyer de demande à cette catégorie.';

function setup(categories: unknown[], handler: Handler = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      const custom = handler(url, method, body);
      if (custom) return custom;
      if (url === '/api/auth/me') return json(200, SUPER_ADMIN);
      if (url.startsWith('/api/admin/users?')) return json(200, { items: USERS, nextCursor: null });
      if (url === '/api/admin/categories' && method === 'GET') return json(200, categories);
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  const router = createMemoryRouter(adminRoutes, { initialEntries: ['/admin/categories'] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { calls };
}

async function openNew() {
  await userEvent.click(await screen.findByRole('button', { name: 'Nouvelle catégorie' }));
  return screen.findByRole('dialog', { name: 'Nouvelle catégorie' });
}

async function openEdit(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Modifier la catégorie ${name}` }));
  return screen.findByRole('dialog', { name: `Modifier : ${name}` });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

describe('Catégories — bouton de l’accueil enseignant (022)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('n’affiche le champ que pour le mode « À tous les membres »', async () => {
    setup([DIRECT]);
    const dialog = await openNew();
    expect(within(dialog).queryByRole('combobox', { name: FIELD })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'À tous les membres' }));
    expect(within(dialog).getByRole('combobox', { name: FIELD })).toBeVisible();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Entre enseignants' }));
    expect(within(dialog).queryByRole('combobox', { name: FIELD })).not.toBeInTheDocument();
  });

  it('mode diffusé : la règle de clôture est signalée sans effet (023, D7), champs inchangés', async () => {
    const HINT = 'Sans effet : une demande vocale reste ouverte après la réponse. L’expéditeur ou la personne qui l’a prise en charge peut la clôturer.';
    setup([DIRECT]);
    const dialog = await openNew();
    expect(within(dialog).queryByText(HINT)).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'À tous les membres' }));
    expect(within(dialog).getByText(HINT)).toBeVisible();
    // Le champ « Clôture » reste là et modifiable : seule la mention s'ajoute.
    expect(within(dialog).getByRole('combobox', { name: 'Clôture' })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Entre enseignants' }));
    expect(within(dialog).queryByText(HINT)).not.toBeInTheDocument();
  });

  it('propose aucun, Administration, Surveillance, Femme de ménage et Enseignement (R20), et envoie le choix', async () => {
    const created = { ...BROADCAST, id: 'c3', name: 'Accueil', homeButton: 'CLEANING', recipients: [] };
    const { calls } = setup([DIRECT], (url, method) => (url === '/api/admin/categories' && method === 'POST' ? json(201, created) : undefined));
    const dialog = await openNew();
    await userEvent.type(within(dialog).getByLabelText(/Nom de la catégorie/), 'Accueil');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'À tous les membres' }));
    await userEvent.click(within(dialog).getByRole('combobox', { name: FIELD }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'Aucun',
      'Administration',
      'Surveillance',
      'Femme de ménage',
      'Enseignement',
    ]);
    await userEvent.click(screen.getByRole('option', { name: 'Femme de ménage' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer la catégorie' }));

    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      url: '/api/admin/categories',
      method: 'POST',
      body: { name: 'Accueil', routingMode: 'BROADCAST', circuit: 'A_DIRECT', assignmentMode: 'MANUAL', homeButton: 'CLEANING' },
    });
    expect((writes(calls)[0].body as { closureMode: string }).closureMode).not.toBe('MANAGER');
  });

  it('liste : pas de règle de clôture affichée pour une catégorie diffusée, où elle est sans effet (023, D7)', async () => {
    setup([DIRECT, BROADCAST]);
    expect(await screen.findAllByText(/· Clôture : /)).toHaveLength(1);
    const card = screen.getByRole('button', { name: 'Modifier la catégorie Surveillance' }).closest('li')!;
    expect(within(card).getAllByText(/À tous les membres/)).toHaveLength(1);
    expect(within(card).queryByText(/Clôture/)).toBeNull();
  });

  it('« Enseignement » s’envoie comme TEACHING', async () => {
    const created = { ...BROADCAST, id: 'c4', name: 'Enseignement', homeButton: 'TEACHING', recipients: [] };
    const { calls } = setup([DIRECT], (url, method) => (url === '/api/admin/categories' && method === 'POST' ? json(201, created) : undefined));
    const dialog = await openNew();
    await userEvent.type(within(dialog).getByLabelText(/Nom de la catégorie/), 'Enseignement');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'À tous les membres' }));
    await userEvent.click(within(dialog).getByRole('combobox', { name: FIELD }));
    await userEvent.click(await screen.findByRole('option', { name: 'Enseignement' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer la catégorie' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toMatchObject({ routingMode: 'BROADCAST', homeButton: 'TEACHING' });
  });

  it('une catégorie qui n’est pas diffusée n’envoie aucun bouton', async () => {
    const { calls } = setup([DIRECT], (url, method) => (url === '/api/admin/categories' && method === 'POST' ? json(201, DIRECT) : undefined));
    const dialog = await openNew();
    await userEvent.type(within(dialog).getByLabelText(/Nom de la catégorie/), 'Divers');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer la catégorie' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect((writes(calls)[0].body as { homeButton: unknown }).homeButton ?? null).toBeNull();
  });

  it('modification : affiche le bouton relié ; le retirer envoie null', async () => {
    const { calls } = setup([BROADCAST], (url, method) => (url === '/api/admin/categories/c2' && method === 'PATCH' ? json(200, BROADCAST) : undefined));
    const dialog = await openEdit('Surveillance');
    const field = within(dialog).getByRole('combobox', { name: FIELD });
    expect(field).toHaveTextContent('Surveillance');
    await userEvent.click(field);
    await userEvent.click(await screen.findByRole('option', { name: 'Aucun' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer la catégorie' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({ url: '/api/admin/categories/c2', method: 'PATCH', body: { routingMode: 'BROADCAST', homeButton: null } });
  });

  it('quitter la diffusion retire le bouton dans la même requête', async () => {
    const { calls } = setup([BROADCAST], (url, method) => (url === '/api/admin/categories/c2' && method === 'PATCH' ? json(200, DIRECT) : undefined));
    const dialog = await openEdit('Surveillance');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Direct vers le service concerné' }));
    expect(within(dialog).queryByRole('combobox', { name: FIELD })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer la catégorie' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toMatchObject({ routingMode: 'DIRECT', circuit: 'A_DIRECT', homeButton: null });
  });

  it('affiche l’erreur du serveur sous le champ (bouton déjà relié)', async () => {
    setup([BROADCAST], (url, method) =>
      url === '/api/admin/categories/c2' && method === 'PATCH'
        ? json(400, {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Certaines informations sont manquantes ou invalides.',
              details: { fields: [{ field: 'homeButton', messages: ['Ce bouton est déjà relié à la catégorie Autre.'] }] },
            },
          })
        : undefined,
    );
    const dialog = await openEdit('Surveillance');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer la catégorie' }));
    expect(await within(dialog).findByText('Ce bouton est déjà relié à la catégorie Autre.')).toBeVisible();
  });

  it('avertit sous les destinataires quand une catégorie diffusée n’a aucun membre', async () => {
    setup([DIRECT]);
    const dialog = await openNew();
    expect(within(dialog).queryByText(NO_MEMBER)).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'À tous les membres' }));
    expect(within(dialog).getByText(NO_MEMBER)).toBeVisible();
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Destinataires' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Surveillant' }));
    await waitFor(() => expect(within(dialog).queryByText(NO_MEMBER)).not.toBeInTheDocument());
  });

  it('pas d’avertissement pour une catégorie diffusée qui a des membres, ni pour un autre mode sans destinataire', async () => {
    setup([BROADCAST, DIRECT]);
    const dialog = await openEdit('Surveillance');
    expect(within(dialog).queryByText(NO_MEMBER)).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
  });
});
