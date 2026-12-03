import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, PAGE, session, setup, type Call } from './page-fixtures';

/**
 * « Exporter » (à côté de « Nouvelle séance » / « Nouvelle série ») : modale format (PDF, Word), contenu (enseignant
 * affiché, une classe, tous les enseignants, toutes les classes), période (semaine affichée, trame), matière et salle ;
 * le fichier est enregistré sous le nom donné par le serveur.
 */

let saved: Array<{ name: string; href: string }> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T09:00:00.000Z') });
  saved = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:export'), revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.href });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FILE = 'emploi-du-temps_amel-enseignante_2026-11-23.pdf';
function api(call: Call) {
  if (call.url.startsWith('/api/timetable/sessions?')) return json(200, [session()]);
  if (call.url.startsWith('/api/timetable/export?')) {
    return new Response('%PDF-1.3', { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${FILE}"` } });
  }
  return undefined;
}
const exports = (calls: Call[]) => calls.filter((c) => c.url.startsWith('/api/timetable/export?')).map((c) => Object.fromEntries(new URL(c.url, 'http://x').searchParams));

describe('Exporter un emploi du temps', () => {
  it('par défaut : PDF de l’enseignant affiché, semaine affichée, avec matière et salle ; fichier enregistré', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await user.click(await screen.findByRole('button', { name: 'Exporter' }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Exporter l’emploi du temps' });
    expect(within(dialog).getByRole('radio', { name: 'PDF' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Amel Enseignante/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Semaine affichée/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Inclure la matière et la salle' })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Exporter' }));

    await waitFor(() => expect(exports(calls)).toHaveLength(1));
    expect(exports(calls)[0]).toEqual({ format: 'pdf', scope: 'teacher', id: 't1', period: 'week', week: '2026-11-23', details: 'true' });
    await waitFor(() => expect(saved).toEqual([{ name: FILE, href: 'blob:export' }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Exporter l’emploi du temps' })).toBeNull());
  });

  it('Word, une classe choisie, trame, sans matière ni salle', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await user.click(await screen.findByRole('button', { name: 'Exporter' }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Exporter l’emploi du temps' });
    await user.click(within(dialog).getByRole('radio', { name: 'Word (.docx)' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Une classe' }));
    await user.click(within(dialog).getByRole('combobox', { name: 'Classe' }));
    await user.click(await screen.findByRole('option', { name: '1ère année Violet' }));
    await user.click(within(dialog).getByRole('radio', { name: /Trame/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Inclure la matière et la salle' }));
    await user.click(within(dialog).getByRole('button', { name: 'Exporter' }));
    await waitFor(() => expect(exports(calls)).toHaveLength(1));
    expect(exports(calls)[0]).toEqual({ format: 'docx', scope: 'class', id: 'k1', period: 'template', week: '2026-11-23', details: 'false' });
  });

  it('tous les enseignants ; une classe sans choix : bouton désactivé', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = setup(PAGE, api);
    await user.click(await screen.findByRole('button', { name: 'Exporter' }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Exporter l’emploi du temps' });
    await user.click(within(dialog).getByRole('radio', { name: 'Une classe' }));
    expect(within(dialog).getByRole('button', { name: 'Exporter' })).toBeDisabled();
    await user.click(within(dialog).getByRole('radio', { name: 'Tous les enseignants (une page chacun)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Exporter' }));
    await waitFor(() => expect(exports(calls)).toHaveLength(1));
    expect(exports(calls)[0]).toMatchObject({ scope: 'teachers' });
    expect(exports(calls)[0].id).toBeUndefined();
  });

  it('refus du serveur : message dans la modale, rien d’enregistré', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup(PAGE, (call) =>
      call.url.startsWith('/api/timetable/export?') ? json(500, { error: { code: 'INTERNAL_ERROR', message: 'Une erreur inattendue est survenue.' } }) : api(call),
    );
    await user.click(await screen.findByRole('button', { name: 'Exporter' }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Exporter l’emploi du temps' });
    await user.click(within(dialog).getByRole('button', { name: 'Exporter' }));
    expect(await within(dialog).findByText('Une erreur inattendue est survenue.')).toBeVisible();
    expect(saved).toEqual([]);
  });
});
