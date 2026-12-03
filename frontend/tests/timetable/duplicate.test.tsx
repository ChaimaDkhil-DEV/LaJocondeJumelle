import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, PAGE, session, setup, type Call } from './page-fixtures';

/**
 * Dupliquer une séance vers d'autres jours : rappel de la séance, jours Lun à Sam (le jour source désactivé), cette
 * semaine ou toute la période, aperçu en direct (séances créées, jours ignorés pour conflit), un seul appel, puis
 * notification « N séances créées · Annuler ».
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T09:00:00.000Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const duplicateCalls = (calls: Call[]) => calls.filter((c) => c.url === '/api/timetable/sessions/s1/duplicate');

function api(call: Call) {
  if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session()]);
  if (call.url === '/api/timetable/sessions/s1/duplicate') {
    const days = (call.body?.weekdays as number[]) ?? [];
    const dates = days.filter((d) => d !== 4).map((d) => `2026-11-${22 + d}`);
    const skipped = days.includes(4) ? [{ date: '2026-11-26', conflicts: [] }] : [];
    const preview = { created: dates.length, dates, skipped, period: { from: '2026-11-23', to: '2027-02-15' } };
    return call.body?.dryRun ? json(200, preview) : json(201, { ...preview, sessionIds: dates.map((_d, i) => `c${i + 1}`), seriesIds: [] });
  }
  if (call.url === '/api/timetable/sessions/retract') return json(200, { retracted: 1, ids: call.body?.ids });
  return undefined;
}

describe('Dupliquer une séance', () => {
  it('lundi → mardi et jeudi, sans ressaisie : aperçu, jour en conflit ignoré, puis « Annuler »', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);

    await user.click(await screen.findByRole('button', { name: /Dupliquer la séance de 08:00/ }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Dupliquer la séance' });
    expect(within(dialog).getByText(/1ère année Violet/)).toBeVisible();
    expect(within(dialog).getByText(/08:00 – 09:00/)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Lun' })).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: 'Mar' }));
    await user.click(within(dialog).getByRole('button', { name: 'Jeu' }));
    expect(within(dialog).getByRole('button', { name: 'Jeu' })).toHaveAttribute('aria-pressed', 'true');

    expect(await within(dialog).findByText('1 séance sera créée.')).toBeVisible();
    expect(within(dialog).getByText('1 jour ignoré : créneau déjà occupé.')).toBeVisible();
    expect(duplicateCalls(calls).at(-1)!.body).toMatchObject({ weekdays: [2, 4], mode: 'week', dryRun: true });

    await user.click(within(dialog).getByRole('button', { name: 'Dupliquer' }));
    await waitFor(() => expect(duplicateCalls(calls).some((c) => !c.body?.dryRun)).toBe(true));
    const created = duplicateCalls(calls).filter((c) => !c.body?.dryRun);
    expect(created).toHaveLength(1); // un seul appel, pas un par jour
    expect(created[0].body).toMatchObject({ weekdays: [2, 4], mode: 'week' });

    const toast = await screen.findByText('1 séance créée');
    await user.click(within(toast.closest('[role="status"]') as HTMLElement).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/timetable/sessions/retract')).toBe(true));
    expect(calls.find((c) => c.url === '/api/timetable/sessions/retract')!.body).toEqual({ ids: ['c1'] });
  });

  it('toute la période de la série : Du / Au proposés, envoyés avec la duplication', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await user.click(await screen.findByRole('button', { name: /Dupliquer la séance de 08:00/ }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Dupliquer la séance' });
    await user.click(within(dialog).getByRole('button', { name: 'Mer' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Toute la période de la série' }));
    expect(await within(dialog).findByLabelText(/^Du/)).toHaveValue('2026-11-23');
    expect(within(dialog).getByLabelText(/^Au/)).toHaveValue('2027-02-15');
    await user.click(within(dialog).getByRole('button', { name: 'Dupliquer' }));
    await waitFor(() => expect(duplicateCalls(calls).some((c) => !c.body?.dryRun)).toBe(true));
    expect(duplicateCalls(calls).find((c) => !c.body?.dryRun)!.body).toMatchObject({ weekdays: [3], mode: 'period', from: '2026-11-23', to: '2027-02-15' });
  });

  it('sans jour choisi : rien à dupliquer, le bouton reste inactif', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await user.click(await screen.findByRole('button', { name: /Dupliquer la séance de 08:00/ }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Dupliquer la séance' });
    expect(within(dialog).getByRole('button', { name: 'Dupliquer' })).toBeDisabled();
    expect(duplicateCalls(calls)).toHaveLength(0);
  });
});
