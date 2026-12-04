/**
 * Conflits d'horaires (020, research R3) : fonction pure qui explique un refus. Pour l'enseignant et la classe, la
 * garantie vient de la base (contraintes d'exclusion de la migration 0031) ; la salle (texte libre, sans table) n'est
 * vérifiée qu'ici, par le serveur avant chaque écriture. Intervalles [début, fin) : deux séances bout à bout ne se
 * chevauchent pas.
 */

/**
 * Salle d'une séance : `room` est la salle précisée sur la séance (null : celle de la classe, `classRoom`).
 * Absentes : la salle n'est pas vérifiée.
 */
interface WithRoom {
  room?: string | null;
  classRoom?: string | null;
}

export interface ProposedSession extends WithRoom {
  /** Présent quand on modifie une séance existante : elle ne se compare pas à elle-même. */
  id?: string;
  teacherId: string;
  classId: string;
  startAt: Date;
  endAt: Date;
}

export interface ExistingSession extends WithRoom {
  id: string;
  teacherId: string;
  classId: string;
  startAt: Date;
  endAt: Date;
  /** Seules les séances prévues comptent : annulées et retirées sont ignorées. */
  status: 'SCHEDULED' | 'CANCELLED' | 'RETRACTED';
}

export type ConflictKind = 'TEACHER' | 'CLASS' | 'ROOM';

const roomKey = (room: string | null | undefined) => room?.trim().toLocaleLowerCase('fr') || null;

/**
 * Même salle : la salle effective (précisée, sinon celle de la classe) est la même, et au moins une des deux séances
 * précise sa salle. Sans salle précisée des deux côtés, chaque classe est dans sa salle : la classe suffit.
 */
function sameRoom(a: WithRoom, b: WithRoom): boolean {
  if (!roomKey(a.room) && !roomKey(b.room)) return false;
  const ra = roomKey(a.room) ?? roomKey(a.classRoom);
  return ra !== null && ra === (roomKey(b.room) ?? roomKey(b.classRoom));
}

export interface ConflictFound<E extends ExistingSession = ExistingSession, P extends ProposedSession = ProposedSession> {
  kind: ConflictKind;
  existing: E;
  proposed: P;
}

const overlaps = (a: { startAt: Date; endAt: Date }, b: { startAt: Date; endAt: Date }) => a.startAt < b.endAt && b.startAt < a.endAt;

/**
 * Conflits entre les séances proposées et les séances existantes, classés par début de la séance proposée.
 * Les séances proposées d'un même envoi tombent à des dates différentes (une par semaine) : elles ne se
 * comparent pas entre elles.
 */
export function findConflicts<E extends ExistingSession, P extends ProposedSession>(proposed: readonly P[], existing: readonly E[]): ConflictFound<E, P>[] {
  const found: ConflictFound<E, P>[] = [];
  for (const p of [...proposed].sort((a, b) => a.startAt.getTime() - b.startAt.getTime())) {
    for (const e of existing) {
      if (e.status !== 'SCHEDULED' || e.id === p.id || !overlaps(p, e)) continue;
      const teacher = e.teacherId === p.teacherId;
      const klass = e.classId === p.classId;
      if (teacher) found.push({ kind: 'TEACHER', existing: e, proposed: p });
      if (klass) found.push({ kind: 'CLASS', existing: e, proposed: p });
      // La salle n'est signalée que si elle est la seule raison (sinon la séance est déjà en conflit).
      if (!teacher && !klass && sameRoom(p, e)) found.push({ kind: 'ROOM', existing: e, proposed: p });
    }
  }
  return found;
}
