import { strFromU8, unzipSync } from 'fflate';
import { buildTimetableTable, type ExportPage, type ExportSession } from '../../src/timetable/domain/export-table';
import { renderTimetableDocx } from '../../src/timetable/export/render-docx';
import { renderTimetablePdf } from '../../src/timetable/export/render-pdf';

/** Rendus PDF et Word de la même structure : une page par entité, A4 paysage, fusions, séances annulées barrées. */

const session = (over: Partial<ExportSession> = {}): ExportSession => ({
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

const header = (entity: string) => ({
  schoolName: 'La Joconde Jumelle',
  entity,
  period: 'Semaine du 23/11/2026 au 29/11/2026',
  edited: 'Édité le 03/12/2026',
});

/** Semaine la plus chargée possible : six jours, une séance par heure de 07:00 à 20:00, noms longs. */
function denseWeek(): ExportSession[] {
  const sessions: ExportSession[] = [];
  for (let weekday = 1; weekday <= 6; weekday++) {
    for (let hour = 7; hour < 20; hour++) {
      sessions.push(
        session({
          weekday,
          startTime: `${String(hour).padStart(2, '0')}:00`,
          endTime: `${String(hour + 1).padStart(2, '0')}:00`,
          className: `Classe au nom très long numéro ${hour} du jour ${weekday}`,
          subject: 'Sciences de la vie et de la Terre, travaux pratiques',
          room: 'Laboratoire de sciences, bâtiment B',
        }),
      );
    }
  }
  return sessions;
}

const pages = (...sets: ExportSession[][]): ExportPage[] =>
  sets.map((sessions, i) => ({ header: header(`Enseignant : n° ${i + 1}`), table: buildTimetableTable(sessions, { kind: 'teacher', week: '2026-11-23', details: true }) }));

const pdfPages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

function documentXml(docx: Buffer): string {
  return strFromU8(unzipSync(new Uint8Array(docx))['word/document.xml']);
}

describe('renderTimetablePdf', () => {
  it('un PDF, une page par entité, même sur une semaine très chargée ; semaine vide comprise', async () => {
    const pdf = await renderTimetablePdf(pages(denseWeek(), [session()], []), 'Emplois du temps');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfPages(pdf)).toBe(3);
  });

  it('texte arabe : police Noto Sans Arabic embarquée ; sans arabe, Helvetica seule', async () => {
    const arabic = await renderTimetablePdf(pages([session({ className: 'الصف الأول', subject: 'اللغة العربية' })]), 'Emploi du temps');
    expect(arabic.toString('latin1')).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansArabic/);
    const latin = await renderTimetablePdf(pages([session()]), 'Emploi du temps');
    expect(latin.toString('latin1')).not.toContain('NotoSansArabic');
  });

  it('A4 paysage', async () => {
    const pdf = await renderTimetablePdf(pages([session()]), 'Emploi du temps');
    expect(pdf.toString('latin1')).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/);
  });
});

describe('renderTimetableDocx', () => {
  it('une section paysage par entité ; chaque ligne a une case par jour (fusions comprises)', async () => {
    const xml = documentXml(
      await renderTimetableDocx(pages([session(), session({ weekday: 2, startTime: '09:00', endTime: '10:00' })], [session({ weekday: 3 })]), 'Emplois du temps'),
    );
    expect(xml.match(/<w:sectPr\b/g)).toHaveLength(2);
    // Paysage réel : la largeur (A4, 297 mm) est la plus grande dimension, pas seulement l'attribut orient.
    expect(xml.match(/<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/g)).toHaveLength(2);
    expect(xml).toContain('w:vMerge');
    const firstTable = xml.split('</w:tbl>')[0];
    for (const row of firstTable.split(/<w:tr\b/).slice(1)) {
      expect(row.match(/<w:tc>/g)).toHaveLength(6);
    }
  });

  it('textes accentués conservés ; séance annulée barrée et dite « Annulée » ; gris clair sur les en-têtes', async () => {
    const xml = documentXml(await renderTimetableDocx(pages([session({ cancelled: true })]), 'Emploi du temps'));
    expect(xml).toContain('1ère année Violet');
    expect(xml).toContain('Mathématiques · Salle 12');
    expect(xml).toContain('08:00 – 10:00');
    expect(xml).toContain('Édité le 03/12/2026');
    expect(xml).toContain('<w:strike/>');
    expect(xml).toContain('Annulée');
    expect(xml).toContain('w:fill="F2F2F2"');
  });

  it('semaine vide : « Aucune séance. », sans tableau', async () => {
    const xml = documentXml(await renderTimetableDocx(pages([]), 'Emploi du temps'));
    expect(xml).toContain('Aucune séance.');
    expect(xml).not.toContain('<w:tbl>');
  });
});
