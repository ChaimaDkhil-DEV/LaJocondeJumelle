import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WeekGrid } from '../../src/features/timetable/WeekGrid';
import type { TimetableSession } from '../../src/features/timetable/types';

/**
 * Mise en page de la grille : colonnes des jours de largeur égale, sans défilement horizontal sur grand écran ;
 * sur téléphone (moins de 768 px), trois jours à la fois avec navigation.
 */

const DAYS = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'];

const session = (over: Partial<TimetableSession> = {}): TimetableSession => ({
  id: 's1',
  seriesId: null,
  detached: false,
  teacher: { id: 't1', displayName: 'Amel' },
  class: { id: 'k1', name: 'Préparatoire 1 - Rose avec un nom de classe très long', room: 'Salle 001' },
  level: null,
  date: '2026-11-23',
  weekday: 1,
  startAt: '2026-11-23T07:00:00.000Z',
  endAt: '2026-11-23T09:00:00.000Z',
  startTime: '08:00',
  endTime: '10:00',
  subject: 'Mathématiques',
  room: 'Salle 001',
  status: 'SCHEDULED',
  ...over,
});

/** Largeur d'écran simulée pour useMediaQuery. */
function phone(): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })),
  );
}

const grid = (props: Partial<Parameters<typeof WeekGrid>[0]> = {}) =>
  render(<WeekGrid days={DAYS} sessions={[session()]} selectedId={undefined} today="2026-11-25" onSelect={() => undefined} showPresence {...props} />);

const dayHeaders = () => screen.getAllByText(/^(lun|mar|mer|jeu|ven|sam|dim)/i);

describe('Grille : largeur', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('grand écran : colonne des heures de 52 px et jours de largeur égale, sans largeur minimale ni défilement', () => {
    grid();
    const layout = screen.getByRole('group', { name: 'Séances de la semaine' });
    expect(layout).toHaveStyle({ gridTemplateColumns: '52px repeat(5, minmax(0, 1fr))', minWidth: '0' });
    let node: HTMLElement | null = layout;
    while (node) {
      expect(getComputedStyle(node).overflowX).not.toBe('auto');
      node = node.parentElement;
    }
    expect(dayHeaders()).toHaveLength(5);
  });

  it('un bloc de séance ne déborde pas : contenu coupé, nom de classe tronqué', () => {
    grid();
    const block = screen.getByRole('button', { name: /Séance de 08:00 à 10:00/ });
    expect(block).toHaveStyle({ minWidth: '0', overflow: 'hidden' });
    const name = within(block).getByText(/Préparatoire 1 - Rose/);
    expect(name).toHaveStyle({ overflow: 'hidden', textOverflow: 'ellipsis' });
  });

  it('téléphone : trois jours à la fois, autour d’aujourd’hui, avec navigation', async () => {
    phone();
    const user = userEvent.setup();
    grid();
    expect(screen.getByRole('group', { name: 'Séances de la semaine' })).toHaveStyle({ gridTemplateColumns: '52px repeat(3, minmax(0, 1fr))' });
    // Aujourd'hui (mercredi 25) est visible : du mardi au jeudi.
    expect(dayHeaders().map((h) => h.textContent)).toEqual([expect.stringMatching(/^mar/i), expect.stringMatching(/^mer/i), expect.stringMatching(/^jeu/i)]);
    await user.click(screen.getByRole('button', { name: 'Jours suivants' }));
    expect(dayHeaders().map((h) => h.textContent)).toEqual([expect.stringMatching(/^mer/i), expect.stringMatching(/^jeu/i), expect.stringMatching(/^ven/i)]);
    expect(screen.getByRole('button', { name: 'Jours suivants' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Jours précédents' }));
    await user.click(screen.getByRole('button', { name: 'Jours précédents' }));
    expect(dayHeaders().map((h) => h.textContent)).toEqual([expect.stringMatching(/^lun/i), expect.stringMatching(/^mar/i), expect.stringMatching(/^mer/i)]);
    expect(screen.getByRole('button', { name: 'Jours précédents' })).toBeDisabled();
  });
});
