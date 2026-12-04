import { buildTimetableTable, exportFileName, type ExportSession } from '../../src/timetable/domain/export-table';

/**
 * Structure du tableau d'export (une seule fonction, rendue en PDF et en Word) : une colonne par jour, une ligne par
 * intervalle entre deux bornes de séances, chaque séance (ou groupe de séances qui se chevauchent) dans une cellule
 * fusionnée sur ses lignes.
 */

const s = (over: Partial<ExportSession> = {}): ExportSession => ({
  weekday: 1,
  startTime: '08:00',
  endTime: '10:00',
  className: '1ère année Violet',
  teacherName: 'Amel Ben Ali',
  subject: 'Mathématiques',
  room: 'Salle 12',
  cancelled: false,
  ...over,
});

const WEEK = '2026-11-23';

describe('buildTimetableTable', () => {
  it('lignes = intervalles entre bornes ; cellule fusionnée sur la durée ; classe, puis matière · salle, puis horaire', () => {
    const table = buildTimetableTable([s(), s({ weekday: 2, startTime: '09:00', endTime: '10:00', className: '2e année' })], { kind: 'teacher', week: WEEK, details: true });
    expect(table.days.map((d) => d.label)).toEqual(['Lundi 23/11', 'Mardi 24/11', 'Mercredi 25/11', 'Jeudi 26/11', 'Vendredi 27/11']);
    expect(table.rows.map((r) => r.label)).toEqual(['08:00 – 09:00', '09:00 – 10:00']);
    expect(table.rows[0].cells[0]).toEqual({
      kind: 'sessions',
      rowSpan: 2,
      entries: [{ title: '1ère année Violet', lines: ['Mathématiques · Salle 12'], time: '08:00 – 10:00', cancelled: false }],
    });
    expect(table.rows[1].cells[0]).toEqual({ kind: 'covered' });
    expect(table.rows[0].cells[1]).toEqual({ kind: 'empty' });
    expect(table.rows[1].cells[1]).toMatchObject({ kind: 'sessions', rowSpan: 1 });
  });

  it('sans l’option matière et salle : seulement la classe et l’horaire', () => {
    const table = buildTimetableTable([s()], { kind: 'teacher', week: WEEK, details: false });
    expect(table.rows[0].cells[0]).toMatchObject({ entries: [{ title: '1ère année Violet', lines: [], time: '08:00 – 10:00' }] });
  });

  it('emploi du temps d’une classe : la classe en gras, puis l’enseignant', () => {
    const table = buildTimetableTable([s()], { kind: 'class', week: WEEK, details: true });
    expect(table.rows[0].cells[0]).toMatchObject({ entries: [{ title: '1ère année Violet', lines: ['Amel Ben Ali', 'Mathématiques · Salle 12'] }] });
  });

  it('chevauchement (annulée et sa remplaçante) : une seule cellule sur l’union, chaque séance avec son horaire', () => {
    const table = buildTimetableTable(
      [s({ cancelled: true }), s({ startTime: '09:00', endTime: '11:00', className: 'Remplacement' })],
      { kind: 'teacher', week: WEEK, details: false },
    );
    expect(table.rows.map((r) => r.label)).toEqual(['08:00 – 09:00', '09:00 – 10:00', '10:00 – 11:00']);
    const cell = table.rows[0].cells[0];
    expect(cell).toMatchObject({ kind: 'sessions', rowSpan: 3 });
    expect(cell.kind === 'sessions' && cell.entries.map((e) => [e.title, e.time, e.cancelled])).toEqual([
      ['1ère année Violet', '08:00 – 10:00', true],
      ['Remplacement', '09:00 – 11:00', false],
    ]);
    expect(table.rows[1].cells[0]).toEqual({ kind: 'covered' });
    expect(table.rows[2].cells[0]).toEqual({ kind: 'covered' });
  });

  it('bout à bout : deux cellules distinctes', () => {
    const table = buildTimetableTable([s({ endTime: '09:00' }), s({ startTime: '09:00', endTime: '10:00' })], { kind: 'teacher', week: WEEK, details: false });
    expect(table.rows[0].cells[0]).toMatchObject({ rowSpan: 1 });
    expect(table.rows[1].cells[0]).toMatchObject({ kind: 'sessions', rowSpan: 1 });
  });

  it('samedi seulement s’il a une séance ; trame (sans semaine) : jours sans date', () => {
    expect(buildTimetableTable([s({ weekday: 6 })], { kind: 'teacher', week: WEEK, details: false }).days.map((d) => d.label).at(-1)).toBe('Samedi 28/11');
    expect(buildTimetableTable([s()], { kind: 'teacher', details: false }).days.map((d) => d.label)).toEqual(['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi']);
  });

  it('semaine vide : aucune ligne (le rendu affiche « Aucune séance »)', () => {
    const table = buildTimetableTable([], { kind: 'teacher', week: WEEK, details: true });
    expect(table.rows).toEqual([]);
    expect(table.days).toHaveLength(5);
  });

  it('textes longs coupés avec points de suspension, identiques dans les deux formats', () => {
    const long = 'Classe au nom vraiment très très long pour tenir dans une case du tableau';
    const table = buildTimetableTable([s({ className: long, subject: 'x'.repeat(200) })], { kind: 'teacher', week: WEEK, details: true });
    const entry = table.rows[0].cells[0].kind === 'sessions' ? table.rows[0].cells[0].entries[0] : null;
    expect(entry!.title.length).toBeLessThanOrEqual(40);
    expect(entry!.title.endsWith('…')).toBe(true);
    expect(entry!.lines[0].length).toBeLessThanOrEqual(48);
  });
});

describe('exportFileName', () => {
  it('emploi-du-temps_<entité>_<date>, sans accents ni caractères spéciaux', () => {
    expect(exportFileName('Amel Ben Ali', '2026-11-23', 'pdf')).toBe('emploi-du-temps_amel-ben-ali_2026-11-23.pdf');
    expect(exportFileName('1ère année « Violet » / B', '2026-11-23', 'docx')).toBe('emploi-du-temps_1ere-annee-violet-b_2026-11-23.docx');
    expect(exportFileName('"', '2026-11-23', 'pdf')).toBe('emploi-du-temps_export_2026-11-23.pdf');
  });
});
