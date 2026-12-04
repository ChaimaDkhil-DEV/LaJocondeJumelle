import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { ToastProvider } from '../../src/components/Toast';
import { adminRoutes } from '../../src/features/admin/adminRoutes';
import type { TimetableSession } from '../../src/features/timetable/types';

/**
 * Page « Emplois du temps » de l'administration, rendue avec une API simulée (fetch) : outils communs aux tests de
 * l'édition de la grille (dupliquer, menu, copier/coller, glisser-déposer, export). Semaine du lundi 23 novembre 2026.
 */

export type Call = { url: string; method: string; body: Record<string, unknown> | undefined };

export const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const ADMIN = { id: 'a1', displayName: 'Admin', role: 'ADMIN', permissions: [], mustChangePassword: false };
export const ENS = { id: 't1', displayName: 'Amel Enseignante' };
export const VIOLET = { id: 'k1', name: '1ère année Violet', room: 'Salle 12' };
const CLASS_ROWS = [
  { ...VIOLET, active: true, qrVersion: 1, updatedAt: '2026-11-05T08:00:00.000Z', floor: { id: 'f1', name: '1er étage' }, level: { id: 'l1', name: '1re année' } },
];

/** Séance du lundi 23 novembre 2026, 08:00 – 09:00 (heure de l'école = UTC+1). */
export const session = (over: Partial<TimetableSession> = {}): TimetableSession => ({
  id: 's1',
  seriesId: 'r1',
  detached: false,
  teacher: ENS,
  class: VIOLET,
  level: { id: 'l1', name: '1re année' },
  date: '2026-11-23',
  weekday: 1,
  startAt: '2026-11-23T07:00:00.000Z',
  endAt: '2026-11-23T08:00:00.000Z',
  startTime: '08:00',
  endTime: '09:00',
  subject: 'Mathématiques',
  room: 'Salle 12',
  status: 'SCHEDULED',
  cancelReason: null,
  ...over,
});

/** Rend la page ; `handler` répond aux appels qu'il reconnaît, le reste a une réponse par défaut. */
export function setup(path: string, handler?: (call: Call) => Response | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = { url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const custom = handler?.(call);
      if (custom) return custom;
      if (url === '/api/auth/me') return json(200, ADMIN);
      if (url === '/api/admin/teacher-classes') return json(200, [{ teacher: ENS, classIds: ['k1'] }]);
      if (url === '/api/admin/coverage/classes') return json(200, CLASS_ROWS);
      if (url.startsWith('/api/timetable/sessions?')) return json(200, []);
      return json(404, { error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } });
    }),
  );
  const router = createMemoryRouter(adminRoutes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { calls, router };
}

export const PAGE = '/admin/emplois-du-temps?id=t1&semaine=2026-11-23';
