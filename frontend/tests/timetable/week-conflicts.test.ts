import { describe, expect, it } from 'vitest';
import type { TimetableSession } from '../../src/features/timetable/types';
import { conflictingIds, overlapsAny } from '../../src/features/timetable/weekLayout';

/** Conflits visibles sur la grille : même enseignant, même classe ou même salle, sur des créneaux qui se chevauchent. */

const s = (id: string, over: Partial<TimetableSession> = {}): TimetableSession => ({
  id,
  seriesId: null,
  detached: false,
  teacher: { id: 't1', displayName: 'Amel' },
  class: { id: `k-${id}`, name: `Classe ${id}`, room: `Salle ${id}` },
  level: null,
  date: '2026-11-23',
  weekday: 1,
  startAt: '',
  endAt: '',
  startTime: '08:00',
  endTime: '09:00',
  subject: null,
  room: `Salle ${id}`,
  status: 'SCHEDULED',
  ...over,
});

describe('conflictingIds', () => {
  it('même enseignant qui se chevauche : les deux séances', () => {
    expect(conflictingIds([s('a'), s('b', { startTime: '08:30', endTime: '09:30' })])).toEqual(new Set(['a', 'b']));
  });

  it('même classe, autre enseignant', () => {
    const klass = { id: 'k1', name: 'Violet', room: 'Salle 1' };
    expect(conflictingIds([s('a', { class: klass }), s('b', { class: klass, teacher: { id: 't2', displayName: 'Bilel' } })])).toEqual(new Set(['a', 'b']));
  });

  it('même salle (casse ignorée), autre enseignant et autre classe', () => {
    expect(conflictingIds([s('a', { room: 'Labo' }), s('b', { room: 'labo', teacher: { id: 't2', displayName: 'Bilel' } })])).toEqual(new Set(['a', 'b']));
  });

  it('bout à bout, autre jour, ou séance annulée : pas de conflit', () => {
    expect(conflictingIds([s('a'), s('b', { startTime: '09:00', endTime: '10:00' })]).size).toBe(0);
    expect(conflictingIds([s('a'), s('b', { date: '2026-11-24' })]).size).toBe(0);
    expect(conflictingIds([s('a'), s('b', { status: 'CANCELLED' })]).size).toBe(0);
  });
});

describe('overlapsAny (fantôme du glisser-déposer)', () => {
  it('ignore la séance déplacée elle-même ; signale un créneau pris', () => {
    const moving = s('a');
    const others = [moving, s('b', { date: '2026-11-24', startTime: '10:00', endTime: '11:00' })];
    expect(overlapsAny(moving, '2026-11-23', 8 * 60, 9 * 60, others)).toBe(false);
    expect(overlapsAny(moving, '2026-11-24', 10 * 60 + 30, 11 * 60 + 30, others)).toBe(true);
    expect(overlapsAny(moving, '2026-11-24', 11 * 60, 12 * 60, others)).toBe(false);
  });
});
