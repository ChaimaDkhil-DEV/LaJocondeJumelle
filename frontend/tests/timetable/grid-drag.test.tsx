import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, PAGE, session, setup, type Call } from './page-fixtures';

/**
 * Glisser-déposer : déplacer seulement (autre jour, autre heure, pas de 30 min, durée conservée), fantôme en
 * pointillés rouge en cas de conflit, refus « Conflit : créneau déjà occupé », portée pour une séance de série, puis
 * « Séance déplacée · Annuler ». Aucune copie par glisser (Ctrl/Alt ignorés).
 * Géométrie simulée : colonnes de 150 px à partir de x = 52 (lundi), 84 px par heure à partir de 08:00 (y = 0).
 */

const HOUR = 84;
const DAYS = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'];
const colX = (date: string) => 52 + DAYS.indexOf(date) * 150 + 75;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T09:00:00.000Z') });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const day = this.dataset.day;
    const left = day ? 52 + DAYS.indexOf(day) * 150 : 0;
    return { left, right: left + 150, top: 0, bottom: 1000, width: 150, height: 1000, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Premier rendu de la page (à froid, fichiers en parallèle) : plus d'une seconde parfois. */
const block = () => screen.findByRole('button', { name: /^Séance de 08:00 à 09:00/ }, { timeout: 5000 });
const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH');

/** Glisse le bloc du lundi 08:00 vers `date`, `hours` heures plus tard (ou plus tôt). */
async function drag(date: string, hours: number, init: Record<string, unknown> = {}) {
  const target = await block();
  fireEvent.pointerDown(target, { pointerType: 'mouse', button: 0, clientX: colX('2026-11-23'), clientY: 40, ...init });
  fireEvent.pointerMove(window, { pointerType: 'mouse', clientX: colX(date), clientY: 40 + hours * HOUR, ...init });
}
const drop = () => fireEvent.pointerUp(window, { pointerType: 'mouse' });

describe('Glisser-déposer', () => {
  it('séance isolée : déplacée au mardi 10:00, durée conservée, puis « Annuler » la remet en place', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, (call) => {
      if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session({ seriesId: null })]);
      if (call.method === 'PATCH') return json(200, session({ seriesId: null }));
      return undefined;
    });
    await drag('2026-11-24', 2);
    const ghost = document.querySelector('[data-drag-ghost]') as HTMLElement;
    expect(ghost).not.toBeNull();
    expect(ghost.dataset.conflict).toBe('false');
    drop();
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0]).toMatchObject({ url: '/api/timetable/sessions/s1', body: { date: '2026-11-24', startTime: '10:00', endTime: '11:00' } });
    expect(document.querySelector('[data-drag-ghost]')).toBeNull();

    const toast = await screen.findByText('Séance déplacée');
    await user.click(within(toast.closest('[role="status"]') as HTMLElement).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(2));
    expect(patches(calls)[1].body).toMatchObject({ date: '2026-11-23', startTime: '08:00', endTime: '09:00' });
  });

  it('pas de 30 min : un déplacement de 50 min tombe sur 09:00', async () => {
    const { calls } = setup(PAGE, (call) => {
      if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session({ seriesId: null })]);
      if (call.method === 'PATCH') return json(200, session({ seriesId: null }));
      return undefined;
    });
    await drag('2026-11-23', 50 / 60);
    drop();
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0].body).toMatchObject({ date: '2026-11-23', startTime: '09:00', endTime: '10:00' });
  });

  it('séance d’une série : la portée est demandée avant le déplacement', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, (call) => {
      if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session()]);
      if (call.method === 'PATCH') return json(200, session());
      return undefined;
    });
    await drag('2026-11-24', 0);
    drop();
    const dialog = await screen.findByRole('dialog', { name: 'Déplacer la séance' });
    await user.click(within(dialog).getByRole('radio', { name: 'Toute la série' }));
    await user.click(within(dialog).getByRole('button', { name: 'Déplacer' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0].body).toMatchObject({ date: '2026-11-24', startTime: '08:00', endTime: '09:00', scope: 'all' });
  });

  it('créneau occupé : fantôme rouge, déplacement refusé avec « Conflit : créneau déjà occupé. »', async () => {
    const { calls } = setup(PAGE, (call) =>
      call.url.startsWith('/api/timetable/sessions?')
        ? json(200, [session({ seriesId: null }), session({ id: 's2', seriesId: null, date: '2026-11-24', startAt: '2026-11-24T09:00:00.000Z', endAt: '2026-11-24T10:00:00.000Z', startTime: '10:00', endTime: '11:00' })])
        : undefined,
    );
    await drag('2026-11-24', 2);
    expect((document.querySelector('[data-drag-ghost]') as HTMLElement).dataset.conflict).toBe('true');
    drop();
    expect(await screen.findByText('Conflit : créneau déjà occupé.')).toBeVisible();
    expect(patches(calls)).toHaveLength(0);
  });

  it('refus du serveur (conflit avec une autre vue) : même message, rien ne change', async () => {
    setup(PAGE, (call) => {
      if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session({ seriesId: null })]);
      if (call.method === 'PATCH') return json(409, { error: { code: 'TIMETABLE_CONFLICT', message: 'Conflit', details: { conflicts: [] } } });
      return undefined;
    });
    await drag('2026-11-25', 1);
    drop();
    expect(await screen.findByText('Conflit : créneau déjà occupé.')).toBeVisible();
  });

  it('Ctrl ou Alt pendant le glisser : toujours un déplacement, jamais une copie', async () => {
    const { calls } = setup(PAGE, (call) => {
      if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session({ seriesId: null })]);
      if (call.method === 'PATCH') return json(200, session({ seriesId: null }));
      return undefined;
    });
    await drag('2026-11-26', 0, { ctrlKey: true, altKey: true });
    drop();
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/timetable/sessions')).toBe(false);
  });

  it('modification par la modale : « Annuler » rend les anciennes valeurs (même portée)', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, (call) => {
      if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session()]);
      if (call.method === 'PATCH') return json(200, session());
      return undefined;
    });
    await user.dblClick(await block());
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la séance' });
    await user.click(within(dialog).getByRole('radio', { name: 'Toute la série' }));
    fireEvent.change(within(dialog).getByLabelText(/^Fin/), { target: { value: '09:30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0].body).toMatchObject({ endTime: '09:30', scope: 'all' });

    const toast = await screen.findByText('Séances de la série modifiées.');
    await user.click(within(toast.closest('[role="status"]') as HTMLElement).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(2));
    expect(patches(calls)[1].body).toMatchObject({ startTime: '08:00', endTime: '09:00', room: 'Salle 12', scope: 'all' });
  });

  it('séances déjà en conflit : bordure rouge et mention « en conflit »', async () => {
    setup(PAGE, (call) =>
      call.url.startsWith('/api/timetable/sessions?')
        ? json(200, [session({ seriesId: null, room: 'Labo' }), session({ id: 's2', seriesId: null, teacher: { id: 't9', displayName: 'Autre' }, class: { id: 'k9', name: 'Autre classe', room: 'Salle 9' }, room: 'Labo' })])
        : undefined,
    );
    const flagged = await screen.findAllByRole('button', { name: /en conflit/ });
    expect(flagged).toHaveLength(2);
    expect(flagged[0].dataset.conflict).toBe('true');
  });
});
