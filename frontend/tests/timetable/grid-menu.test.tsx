import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, PAGE, session, setup, type Call } from './page-fixtures';

/**
 * Menu contextuel de la grille et presse-papiers : clic droit sur un bloc (Modifier, Dupliquer, Copier, Annuler la
 * séance), clic droit sur un créneau vide (« Coller ici », grisé sans copie), raccourcis (Ctrl/Cmd+C, Ctrl/Cmd+V,
 * Ctrl/Cmd+Z, Suppr), clavier (Maj+F10) et appui long sur écran tactile.
 * Grille de l'administration : de 08:00, 84 px par heure (jsdom : la colonne commence à y = 0).
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T09:00:00.000Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const HOUR = 84;
/** Premier rendu de la page (à froid, fichiers en parallèle) : plus d'une seconde parfois. */
const block = () => screen.findByRole('button', { name: /^Séance de 08:00 à 09:00/ }, { timeout: 5000 });
/** Colonne d'un jour de la grille (2026-11-23 = lundi, 2026-11-24 = mardi). */
const column = (date: string) => document.querySelector(`[data-day="${date}"]`) as HTMLElement;

function api(call: Call) {
  if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session()]);
  if (call.url === '/api/timetable/sessions' && call.method === 'POST') return json(201, session({ id: 'p1', date: call.body!.date as string }));
  if (call.url === '/api/timetable/sessions/retract') return json(200, { retracted: 1, ids: call.body?.ids });
  return undefined;
}

describe('Menu contextuel et presse-papiers', () => {
  it('clic droit sur un bloc : quatre actions ; Échap ferme le menu', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, api);
    fireEvent.contextMenu(await block(), { clientX: 200, clientY: 120 });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Modifier la séance…',
      'Dupliquer vers d’autres jours…',
      'Copier',
      'Annuler la séance',
    ]);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('les entrées ouvrent les mêmes modales que le panneau', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, api);
    fireEvent.contextMenu(await block(), { clientX: 200, clientY: 120 });
    await user.click(await screen.findByRole('menuitem', { name: 'Dupliquer vers d’autres jours…' }));
    expect(await screen.findByRole('dialog', { name: 'Dupliquer la séance' })).toBeVisible();
  });

  it('créneau vide sans copie : « Coller ici » grisé ; après « Copier » : colle à l’heure du clic (arrondie à 30 min), même durée', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await block();
    fireEvent.contextMenu(column('2026-11-24'), { clientX: 300, clientY: HOUR * 2.3 });
    expect(await screen.findByRole('menuitem', { name: 'Coller ici' })).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    fireEvent.contextMenu(await block(), { clientX: 200, clientY: 120 });
    await user.click(await screen.findByRole('menuitem', { name: 'Copier' }));
    // 08:00 + 2,3 h = 10:18 → 10:30 (30 min le plus proche) ; la séance copiée dure 1 h.
    fireEvent.contextMenu(column('2026-11-24'), { clientX: 300, clientY: HOUR * 2.3 });
    await user.click(await screen.findByRole('menuitem', { name: 'Coller ici' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/timetable/sessions' && c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.url === '/api/timetable/sessions' && c.method === 'POST')!.body).toEqual({
      teacherId: 't1',
      classId: 'k1',
      date: '2026-11-24',
      startTime: '10:30',
      endTime: '11:30',
      subject: 'Mathématiques',
      room: 'Salle 12',
    });
    expect(await screen.findByText('Séance collée')).toBeVisible();
  });

  it('raccourcis : Ctrl+C sur la séance choisie, Ctrl+V sur le dernier créneau cliqué, Ctrl+Z annule le collage', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await user.click(await block());
    await user.keyboard('{Control>}c{/Control}');
    fireEvent.click(column('2026-11-24'), { clientX: 300, clientY: HOUR * 1 });
    await user.keyboard('{Control>}v{/Control}');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/timetable/sessions' && c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/timetable/sessions')!.body).toMatchObject({ date: '2026-11-24', startTime: '09:00', endTime: '10:00' });
    await screen.findByText('Séance collée');
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/timetable/sessions/retract')).toBe(true));
    expect(calls.find((c) => c.url === '/api/timetable/sessions/retract')!.body).toEqual({ ids: ['p1'] });
  });

  it('Suppr sur la séance choisie : demande d’annulation (motif obligatoire)', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, api);
    await user.click(await block());
    await user.keyboard('{Delete}');
    expect(await screen.findByRole('dialog', { name: 'Annuler une séance' })).toBeVisible();
  });

  it('sans séance choisie : Suppr et Ctrl+C ne font rien ; un texte sélectionné garde la copie native', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, api);
    await block();
    await user.keyboard('{Delete}');
    await user.keyboard('{Control>}c{/Control}');
    expect(screen.queryByRole('dialog', { name: 'Annuler une séance' })).toBeNull();
    expect(screen.queryByText('Séance copiée')).toBeNull();

    await user.click(await block());
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '1ère année Violet', isCollapsed: false } as Selection);
    await user.keyboard('{Control>}c{/Control}');
    expect(screen.queryByText('Séance copiée')).toBeNull();
  });

  it('« Annuler » d’un collage que le serveur ne retire plus (plus de 12 h) : erreur, pas « Action annulée »', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, (call) => (call.url === '/api/timetable/sessions/retract' ? json(200, { retracted: 0, ids: [] }) : api(call)));
    fireEvent.contextMenu(await block(), { clientX: 200, clientY: 120 });
    await user.click(await screen.findByRole('menuitem', { name: 'Copier' }));
    fireEvent.contextMenu(column('2026-11-24'), { clientX: 300, clientY: HOUR });
    await user.click(await screen.findByRole('menuitem', { name: 'Coller ici' }));
    const toast = await screen.findByText('Séance collée');
    await user.click(within(toast.closest('[role="status"]') as HTMLElement).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByText('Annulation impossible : une séance créée il y a plus de 12 heures ne se retire plus. Annulez-la plutôt.')).toBeVisible();
    expect(screen.queryByText(/Action annulée/)).toBeNull();
  });

  it('clavier : Maj+F10 sur un bloc ouvre le même menu', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, api);
    (await block()).focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(await screen.findByRole('menu')).toBeVisible();
  });

  it('écran tactile : un appui long ouvre le menu', async () => {
    setup(PAGE, api);
    const target = await block();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date('2026-11-18T09:00:00.000Z') });
    fireEvent.pointerDown(target, { pointerType: 'touch', clientX: 200, clientY: 120 });
    act(() => vi.advanceTimersByTime(600));
    vi.useRealTimers();
    expect(await screen.findByRole('menu')).toBeVisible();
  });
});
