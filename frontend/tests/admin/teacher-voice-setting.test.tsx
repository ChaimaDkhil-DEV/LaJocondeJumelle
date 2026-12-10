import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../../src/features/admin/adminRoutes';

/**
 * 022 (D4) : réglage « Accueil vocal du personnel » (023, D5 : tout le personnel) sur la page « Réglages » du super administrateur.
 * Activé par défaut côté serveur (R19) ; envoyé seulement quand il change ; absent si le serveur ne le connaît pas.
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

const LABEL = 'Accueil vocal du personnel';
const SAVE = 'Enregistrer les réglages';

describe('Réglages — accueil vocal du personnel (022, 023)', () => {
  it('reflète la valeur du serveur et envoie le changement, seul', async () => {
    const user = userEvent.setup();
    const { puts } = setup({ ...SETTINGS, teacherVoiceHomeEnabled: false });
    const box = await screen.findByRole('checkbox', { name: LABEL }, { timeout: 4000 });
    expect(box).not.toBeChecked();
    expect(screen.getByText(/pour tout le personnel, jamais pour les parents/)).toBeVisible();
    await user.click(box);
    expect(box).toBeChecked();
    await user.click(screen.getByRole('button', { name: SAVE }));
    await waitFor(() => expect(puts).toEqual([{ teacherVoiceHomeEnabled: true }]));
  });

  it('activé côté serveur : coché, et le désactiver envoie false', async () => {
    const user = userEvent.setup();
    const { puts } = setup({ ...SETTINGS, teacherVoiceHomeEnabled: true });
    const box = await screen.findByRole('checkbox', { name: LABEL }, { timeout: 4000 });
    expect(box).toBeChecked();
    await user.click(box);
    await user.click(screen.getByRole('button', { name: SAVE }));
    await waitFor(() => expect(puts).toEqual([{ teacherVoiceHomeEnabled: false }]));
  });

  it('sans modification, rien n’est envoyé pour ce réglage', async () => {
    const user = userEvent.setup();
    const { puts } = setup({ ...SETTINGS, teacherVoiceHomeEnabled: false, schoolName: 'La Joconde Jumelle' });
    await screen.findByRole('checkbox', { name: LABEL }, { timeout: 4000 });
    await user.click(screen.getByRole('button', { name: SAVE }));
    await waitFor(() => expect(puts.every((body) => !('teacherVoiceHomeEnabled' in (body as object)))).toBe(true));
  });

  it('serveur qui ne connaît pas ce réglage : case absente', async () => {
    setup(SETTINGS);
    await screen.findByRole('button', { name: SAVE }, { timeout: 4000 });
    expect(screen.queryByRole('checkbox', { name: LABEL })).toBeNull();
  });
});
