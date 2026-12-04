import { findConflicts, type ExistingSession, type ProposedSession } from '../../src/timetable/domain/conflicts';

/**
 * Conflit de salle : deux séances qui se chevauchent dans la même salle, quand une salle est précisée (salle
 * propre à la séance ; sans salle, c'est celle de la classe). Comparaison sans casse ni espaces autour.
 */

const at = (time: string) => new Date(`2026-11-23T${time}:00.000Z`);

const existing = (over: Partial<ExistingSession> = {}): ExistingSession => ({
  id: 's-1',
  teacherId: 'teacher-1',
  classId: 'class-1',
  startAt: at('08:00'),
  endAt: at('09:00'),
  status: 'SCHEDULED',
  room: null,
  classRoom: 'Salle 001',
  ...over,
});
const proposed = (over: Partial<ProposedSession> = {}): ProposedSession => ({
  teacherId: 'teacher-2',
  classId: 'class-2',
  startAt: at('08:30'),
  endAt: at('09:30'),
  room: null,
  classRoom: 'Salle 002',
  ...over,
});

const kinds = (p: ProposedSession, e: ExistingSession) => findConflicts([p], [e]).map((c) => c.kind);

describe('findConflicts : salle', () => {
  it('même salle précisée des deux côtés, autre enseignant, autre classe → ROOM', () => {
    expect(kinds(proposed({ room: 'Labo' }), existing({ room: 'Labo' }))).toEqual(['ROOM']);
  });

  it('salle précisée égale à la salle de la classe de l’autre séance → ROOM (casse et espaces ignorés)', () => {
    expect(kinds(proposed({ room: '  salle 001 ' }), existing({ room: null, classRoom: 'Salle 001' }))).toEqual(['ROOM']);
    expect(kinds(proposed({ room: null, classRoom: 'Salle 002' }), existing({ room: 'SALLE 002' }))).toEqual(['ROOM']);
  });

  it('aucune salle précisée : pas de conflit de salle (chaque classe dans sa salle)', () => {
    expect(kinds(proposed({ room: null, classRoom: 'Salle 001' }), existing({ room: null, classRoom: 'Salle 001' }))).toEqual([]);
  });

  it('salles différentes, ou séances bout à bout : pas de conflit', () => {
    expect(kinds(proposed({ room: 'Labo' }), existing({ room: 'Gymnase' }))).toEqual([]);
    expect(kinds(proposed({ room: 'Labo', startAt: at('09:00'), endAt: at('10:00') }), existing({ room: 'Labo' }))).toEqual([]);
  });

  it('même classe ou même enseignant : ce conflit suffit, pas de ROOM en double', () => {
    expect(kinds(proposed({ classId: 'class-1', room: 'Labo' }), existing({ room: 'Labo' }))).toEqual(['CLASS']);
    expect(kinds(proposed({ teacherId: 'teacher-1', room: 'Labo' }), existing({ room: 'Labo' }))).toEqual(['TEACHER']);
  });

  it('séance annulée, ou la séance elle-même : ignorées', () => {
    expect(kinds(proposed({ room: 'Labo' }), existing({ room: 'Labo', status: 'CANCELLED' }))).toEqual([]);
    expect(kinds(proposed({ id: 's-1', room: 'Labo' }), existing({ room: 'Labo' }))).toEqual([]);
  });
});
