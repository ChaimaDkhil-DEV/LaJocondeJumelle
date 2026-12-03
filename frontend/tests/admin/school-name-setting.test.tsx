import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../../src/features/admin/adminRoutes';

/**
 * 020, étape 5 : nom de l'établissement, en tête des exports d'emplois du temps (PDF, Word), sur la page
 * « Réglages » du super administrateur. Envoyé quand il change (sans espaces autour) ; vide refusé avant l'envoi.
 */

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const SUPER_ADMIN = { id: 's1', displayName: 'Direction', role: 'SUPER_ADMIN', permissions: [], mustChangePassword: false };

const SETTINGS = {
  voiceMaxSeconds: 180,
  voiceMaxBytes: 5 * 1024 * 1024,
  attachmentMaxBytes: 10 * 1024 * 1024,
  attachmentMaxPerMessage: 5,
  allowedPhotoTypes: ['image/jpeg', 'image/png', 'image/webp'],
  allowedDocumentTypes: ['application/pdf'],
  draftsEnabled: true,
  deadlineWarnPercent: 20,
  sessionIdleMinutes: 60,
  sessionMaxHours: 12,
  coverageUrgencyThresholdMinutes: 60,
  coverageEscalationMinutes: 5,
  coverageMorningReminderTime: '07:00',
  coverageCloseReminderMinutes: 10,
  coverageCloseEscalationMinutes: 10,
  coverageSupportReminderMinutes: 10,
  coverageSupportReminderMax: 3,
  coverageRetentionMonths: 12,
  pushWindowDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
  pushWindowStart: '07:30',
  pushWindowEnd: '18:30',
};

const NAME = 'Nom de l’établissement (en tête des emplois du temps exportés)';

function setup(settings: Record<string, unknown>, putResponse?: Response) {
  const puts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (url === '/api/auth/me') return json(200, SUPER_ADMIN);
      if (url === '/api/admin/settings' && method === 'GET') return json(200, settings);
      if (url === '/api/admin/settings' && method === 'PUT') {
        puts.push(JSON.parse(String(init.body)));
        return putResponse ?? json(200, { ...settings, ...(puts.at(-1) as object) });
      }
      if (url === '/api/admin/role-permissions') return json(200, { EMPLOYEE: [], ADMIN: [] });
      if (url === '/api/push/config') return json(200, { enabled: false, publicKey: null });
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  const router = createMemoryRouter(adminRoutes, { initialEntries: ['/admin/reglages'] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { puts };
}

afterEach(() => vi.unstubAllGlobals());

describe('Réglages — nom de l’établissement (020, export)', () => {
  const WITH = { ...SETTINGS, schoolName: 'La Joconde Jumelle' };

  it('affiche la valeur du serveur et n’envoie que le nom modifié, sans espaces autour', async () => {
    const user = userEvent.setup();
    const { puts } = setup(WITH);
    const field = await screen.findByLabelText(NAME, {}, { timeout: 4000 });
    expect(field).toHaveValue('La Joconde Jumelle');
    await user.clear(field);
    await user.type(field, '  Collège Test  ');
    await user.click(screen.getByRole('button', { name: 'Enregistrer les réglages' }));
    await waitFor(() => expect(puts).toEqual([{ schoolName: 'Collège Test' }]));
  });

  it('nom vide : refusé avant l’envoi', async () => {
    const user = userEvent.setup();
    const { puts } = setup(WITH);
    const field = await screen.findByLabelText(NAME, {}, { timeout: 4000 });
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Enregistrer les réglages' }));
    expect(await screen.findByText('Indiquez le nom de l’établissement.')).toBeVisible();
    expect(puts).toEqual([]);
  });

  it('serveur qui ne connaît pas ce réglage : champ absent', async () => {
    setup(SETTINGS);
    await screen.findByRole('button', { name: 'Enregistrer les réglages' }, { timeout: 4000 });
    expect(screen.queryByLabelText(NAME)).toBeNull();
  });
});
