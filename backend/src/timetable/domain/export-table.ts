/**
 * Export d'un emploi du temps (020, étape 5) : **une seule** structure de tableau, rendue en PDF (pdfmake) et en
 * Word (docx). Première colonne : les heures ; une colonne par jour ; chaque séance occupe une cellule fusionnée
 * (rowSpan) sur ses lignes. Les lignes sont les intervalles entre deux bornes de séances (débuts et fins) : une séance
 * de 08:15 tombe juste, et la page reste compacte. Des séances qui se chevauchent le même jour (une séance annulée et
 * sa remplaçante, par exemple) partagent une cellule sur l'union de leurs créneaux, chacune avec son horaire.
 * Fonctions pures : testées sans base ni rendu.
 */

export interface ExportSession {
  /** Jour ISO : 1 (lundi) … 7 (dimanche). */
  weekday: number;
  startTime: string;
  endTime: string;
  className: string;
  teacherName: string;
  subject: string | null;
  /** Salle effective (la sienne, sinon celle de la classe). */
  room: string | null;
  /** Semaine seulement : séance annulée, barrée et dite « Annulée ». */
  cancelled: boolean;
}

export interface TableEntry {
  /** En gras : la classe. */
  title: string;
  /** Enseignant (emploi du temps d'une classe), puis matière · salle (option). */
  lines: string[];
  /** « 08:00 – 10:00 ». */
  time: string;
  cancelled: boolean;
}

export type TableCell = { kind: 'empty' } | { kind: 'covered' } | { kind: 'sessions'; rowSpan: number; entries: TableEntry[] };

export interface TimetableTable {
  days: Array<{ weekday: number; label: string }>;
  /** Vide : aucune séance (le rendu l'écrit). */
  rows: Array<{ label: string; cells: TableCell[] }>;
}

export interface TableOptions {
  /** Emploi du temps d'un enseignant ou d'une classe. */
  kind: 'teacher' | 'class';
  /** Lundi de la semaine exportée ; absent : la trame (jours sans date). */
  week?: string;
  /** Matière et salle dans chaque cellule. */
  details: boolean;
}

const DAY_NAMES = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
/** Longueurs maximales (caractères) : une cellule trop longue pousserait l'entité sur une deuxième page. */
const TITLE_MAX = 40;
const LINE_MAX = 48;

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const range = (from: string, to: string) => `${from} – ${to}`;

/** Coupe un texte trop long, avec points de suspension. */
export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** « 2026-11-23 » + n jours → « 23/11 ». */
function dayLabel(week: string, weekday: number): string {
  const date = new Date(`${week}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + weekday - 1);
  return `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function entryOf(s: ExportSession, options: TableOptions): TableEntry {
  const lines: string[] = [];
  if (options.kind === 'class') lines.push(clip(s.teacherName, LINE_MAX));
  if (options.details) {
    const detail = [s.subject, s.room].filter((v): v is string => Boolean(v && v.trim())).join(' · ');
    if (detail) lines.push(clip(detail, LINE_MAX));
  }
  return { title: clip(s.className, TITLE_MAX), lines, time: range(s.startTime, s.endTime), cancelled: s.cancelled };
}

/** Séances d'un jour regroupées quand elles se chevauchent (de proche en proche) ; bout à bout ne compte pas. */
function clusters(sessions: ExportSession[]): Array<{ from: number; to: number; sessions: ExportSession[] }> {
  const sorted = [...sessions].sort((a, b) => minutes(a.startTime) - minutes(b.startTime) || minutes(a.endTime) - minutes(b.endTime));
  const groups: Array<{ from: number; to: number; sessions: ExportSession[] }> = [];
  for (const s of sorted) {
    const last = groups.at(-1);
    if (last && minutes(s.startTime) < last.to) {
      last.sessions.push(s);
      last.to = Math.max(last.to, minutes(s.endTime));
    } else {
      groups.push({ from: minutes(s.startTime), to: minutes(s.endTime), sessions: [s] });
    }
  }
  return groups;
}

/** Tableau d'une entité (un enseignant ou une classe) : du lundi au vendredi, samedi et dimanche s'ils ont une séance. */
export function buildTimetableTable(sessions: ExportSession[], options: TableOptions): TimetableTable {
  const weekdays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d <= 5 || sessions.some((s) => s.weekday === d));
  const days = weekdays.map((weekday) => ({
    weekday,
    label: options.week ? `${DAY_NAMES[weekday - 1]} ${dayLabel(options.week, weekday)}` : DAY_NAMES[weekday - 1],
  }));

  const bounds = [...new Set(sessions.flatMap((s) => [minutes(s.startTime), minutes(s.endTime)]))].sort((a, b) => a - b);
  const rows = bounds.slice(0, -1).map((from, i) => ({
    label: range(clock(from), clock(bounds[i + 1])),
    cells: days.map((): TableCell => ({ kind: 'empty' })),
  }));

  days.forEach((day, column) => {
    for (const group of clusters(sessions.filter((s) => s.weekday === day.weekday))) {
      const first = bounds.indexOf(group.from);
      const span = bounds.indexOf(group.to) - first;
      rows[first].cells[column] = { kind: 'sessions', rowSpan: span, entries: group.sessions.map((s) => entryOf(s, options)) };
      for (let r = first + 1; r < first + span; r++) rows[r].cells[column] = { kind: 'covered' };
    }
  });
  return { days, rows };
}

/** En-tête commun aux deux formats. */
export interface ExportHeader {
  schoolName: string;
  /** « Enseignant : Amel Ben Ali » ou « Classe : 1ère année Violet ». */
  entity: string;
  /** « Semaine du 23/11/2026 au 29/11/2026 » ou « Trame : du … au … ». */
  period: string;
  /** « Édité le 03/12/2026 ». */
  edited: string;
}

/** Une page par entité : son en-tête et son tableau. */
export interface ExportPage {
  header: ExportHeader;
  table: TimetableTable;
}

/** emploi-du-temps_<entité>_<date>.<ext> : minuscules, sans accents ni caractères spéciaux. */
export function exportFileName(entity: string, date: string, extension: 'pdf' | 'docx'): string {
  const slug = entity
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `emploi-du-temps_${slug || 'export'}_${date}.${extension}`;
}
