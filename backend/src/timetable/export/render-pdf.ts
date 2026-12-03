import pdfmake from 'pdfmake';
import { clip, type ExportPage, type TableEntry, type TimetableTable } from '../domain/export-table';

/**
 * Rendu PDF (pdfmake) de la structure commune : A4 paysage, marges de 15 mm, Helvetica (police standard, aucun
 * fichier lu), noir sur blanc, filets noirs fins, gris très clair sur les en-têtes seulement. Une page par entité :
 * sur une semaine très chargée, le texte se resserre (10 pt d'abord, voir pdfFit) plutôt que de déborder.
 */

const MM = 72 / 25.4;
const MARGIN = 15 * MM;
const PAGE_HEIGHT = 595.28;
/** En-tête de page (établissement, titre, entité, période, date d'édition) et ligne des jours. */
const HEADER_HEIGHT = 62;
const PADDING = 3;
const LINE = 1.2;
const HEADER_FILL = '#F2F2F2';
const TIME_COLUMN = 70;

const STANDARD_FONTS = /^Helvetica(-Bold|-Oblique|-BoldOblique)?$/;
// pdfkit (sous pdfmake) dépend de modules ESM (fontkit, linebreak) : Node 24 les charge par require() ; Jest les
// transpile (test/utils/esm-transform.cjs).
pdfmake.setFonts({ Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' } });
// Aucune ressource extérieure : ni URL, ni fichier local (sauf les polices standard intégrées à pdfkit).
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((path) => STANDARD_FONTS.test(path));

/**
 * Mise en page d'une entité : taille du texte et densité.
 * - `wrap` : chaque texte revient à la ligne s'il le faut ;
 * - `clip` : chaque texte tient sur une ligne (coupé avec « … ») ;
 * - `compact` : en plus, la classe et l'horaire partagent la même ligne.
 */
export interface PdfFit {
  size: number;
  mode: 'wrap' | 'clip' | 'compact';
}

/** Largeur moyenne d'un caractère d'Helvetica, en fraction de la taille (gras un peu plus large), marge comprise. */
const CHAR = 0.55;
const CHAR_BOLD = 0.6;
const ENTRY_GAP = 3;
/** Marge de sécurité sur la hauteur estimée. */
const SAFETY = 0.92;

const dayColumnWidth = (table: TimetableTable) => (841.89 - 2 * MARGIN - TIME_COLUMN) / Math.max(1, table.days.length) - 2 * PADDING;
const charsPerLine = (width: number, size: number, bold = false) => Math.max(4, Math.floor(width / (size * (bold ? CHAR_BOLD : CHAR))));

/** Nombre de lignes d'une séance dans sa case. */
function entryLines(e: TableEntry, fit: PdfFit, width: number): number {
  const wrapped = (text: string, bold = false) => (fit.mode === 'wrap' ? Math.max(1, Math.ceil(text.length / charsPerLine(width, fit.size, bold))) : 1);
  const body = e.lines.reduce((n, line) => n + wrapped(line), 0);
  if (fit.mode === 'compact') return 1 + body;
  return wrapped(e.title, true) + body + 1 + (e.cancelled ? 1 : 0);
}

/** Hauteur estimée du tableau : chaque case fusionnée répartit sa hauteur sur ses lignes. */
function tableHeight(table: TimetableTable, fit: PdfFit): number {
  const line = fit.size * LINE;
  const width = dayColumnWidth(table);
  const need = table.rows.map(() => line);
  table.rows.forEach((row, r) =>
    row.cells.forEach((cell) => {
      if (cell.kind !== 'sessions') return;
      const content = cell.entries.reduce((h, e) => h + entryLines(e, fit, width) * line, 0) + (cell.entries.length - 1) * ENTRY_GAP;
      const share = (content - (cell.rowSpan - 1) * 2 * PADDING) / cell.rowSpan;
      for (let k = r; k < r + cell.rowSpan; k++) need[k] = Math.max(need[k], share);
    }),
  );
  return line + 2 * PADDING + need.reduce((sum, h) => sum + h + 2 * PADDING, 0);
}

/** Le texte le plus grand (10 pt d'abord) et le moins tassé qui tient sur une page. */
export function pdfFit(table: TimetableTable): PdfFit {
  const available = (PAGE_HEIGHT - 2 * MARGIN - HEADER_HEIGHT) * SAFETY;
  for (const mode of ['wrap', 'clip', 'compact'] as const) {
    for (let size = 10; size >= (mode === 'wrap' ? 8 : 6.5); size -= 0.5) {
      if (tableHeight(table, { size, mode }) <= available) return { size, mode };
    }
  }
  return { size: 6.5, mode: 'compact' };
}

/** Une ligne de `width` au plus (mode clip / compact). */
const fitLine = (text: string, fit: PdfFit, width: number, bold = false) => (fit.mode === 'wrap' ? text : clip(text, charsPerLine(width, fit.size, bold)));

function cellContent(entries: TableEntry[], fit: PdfFit, width: number) {
  const struck = (e: TableEntry) => (e.cancelled ? 'lineThrough' : undefined);
  return {
    stack: entries.map((e, i) => ({
      margin: [0, i === 0 ? 0 : ENTRY_GAP, 0, 0],
      stack:
        fit.mode === 'compact'
          ? [
              {
                text: [
                  { text: fitLine(e.title, fit, width / 2, true), bold: true, decoration: struck(e) },
                  { text: ` ${e.time}` },
                  ...(e.cancelled ? [{ text: ' Annulée', italics: true }] : []),
                ],
                noWrap: true,
              },
              ...e.lines.map((line) => ({ text: fitLine(line, fit, width), decoration: struck(e), noWrap: true })),
            ]
          : [
              { text: fitLine(e.title, fit, width, true), bold: true, decoration: struck(e) },
              ...e.lines.map((line) => ({ text: fitLine(line, fit, width), decoration: struck(e) })),
              { text: e.time },
              ...(e.cancelled ? [{ text: 'Annulée', italics: true }] : []),
            ],
    })),
  };
}

/** Contenu pdfmake d'une page (définition libre, non typée par pdfmake 0.3). */
function pageContent(page: ExportPage, index: number): unknown[] {
  const { header, table } = page;
  const fit = pdfFit(table);
  const width = dayColumnWidth(table);
  const heading = {
    ...(index > 0 ? { pageBreak: 'before' } : {}),
    columns: [
      {
        width: '*',
        stack: [
          { text: header.schoolName, bold: true, fontSize: 11 },
          { text: 'Emploi du temps', bold: true, fontSize: 14, margin: [0, 2, 0, 0] },
          { text: header.entity, fontSize: 11 },
        ],
      },
      { width: 'auto', alignment: 'right', stack: [{ text: header.period }, { text: header.edited, margin: [0, 2, 0, 0] }] },
    ],
    margin: [0, 0, 0, 8],
  };
  if (table.rows.length === 0) return [heading, { text: 'Aucune séance.', margin: [0, 12, 0, 0] }];
  const body = [
    [{ text: 'Heures', bold: true, fillColor: HEADER_FILL }, ...table.days.map((d) => ({ text: d.label, bold: true, fillColor: HEADER_FILL, alignment: 'center' }))],
    ...table.rows.map((row) => [
      { text: row.label, fillColor: HEADER_FILL, noWrap: true },
      ...row.cells.map((cell) => {
        if (cell.kind === 'covered') return {};
        if (cell.kind === 'empty') return { text: '' };
        return { ...cellContent(cell.entries, fit, width), rowSpan: cell.rowSpan };
      }),
    ]),
  ];
  return [
    heading,
    {
      fontSize: fit.size,
      table: { headerRows: 1, dontBreakRows: true, widths: [TIME_COLUMN, ...table.days.map(() => '*')], body },
      layout: {
        hLineWidth: () => 0.5,
        vLineWidth: () => 0.5,
        hLineColor: () => '#000000',
        vLineColor: () => '#000000',
        paddingLeft: () => PADDING,
        paddingRight: () => PADDING,
        paddingTop: () => PADDING,
        paddingBottom: () => PADDING,
      },
    },
  ];
}

/** PDF : une page par entité. */
export function renderTimetablePdf(pages: ExportPage[], title: string): Promise<Buffer> {
  return pdfmake
    .createPdf({
      info: { title, creator: 'La Joconde Jumelle' },
      pageSize: 'A4',
      pageOrientation: 'landscape',
      pageMargins: [MARGIN, MARGIN, MARGIN, MARGIN],
      defaultStyle: { font: 'Helvetica', fontSize: 10, color: '#000000' },
      content: pages.flatMap((page, i) => pageContent(page, i)),
    })
    .getBuffer();
}
