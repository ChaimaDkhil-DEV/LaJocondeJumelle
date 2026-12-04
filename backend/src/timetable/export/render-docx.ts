import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ISectionOptions,
} from 'docx';
import type { ExportPage, TableEntry } from '../domain/export-table';

/**
 * Rendu Word (docx) de la structure commune : A4 paysage, marges de 15 mm, Arial 10 pt, noir sur blanc, filets
 * noirs fins, gris très clair sur les en-têtes seulement. Une section (donc une page) par entité ; les cellules
 * fusionnées utilisent rowSpan (docx écrit les w:vMerge). Word gère lui-même la pagination : une semaine très chargée
 * peut y déborder sur une deuxième page, ce que le PDF évite en réduisant le texte.
 */

/** Unités Word : 1 mm ≈ 56,7 twips ; tailles de police en demi-points. */
const TWIPS_PER_MM = 1440 / 25.4;
const MARGIN = Math.round(15 * TWIPS_PER_MM);
/** Largeur d'une page A4 paysage. */
const PAGE_WIDTH = 16838;
const TIME_COLUMN = 1400;
const FONT = 'Arial';
const SIZE = 20;
const HEADER_FILL = 'F2F2F2';
const LINE = { style: BorderStyle.SINGLE, size: 4, color: '000000' } as const;
const BORDERS = { top: LINE, bottom: LINE, left: LINE, right: LINE };

const run = (text: string, options: { bold?: boolean; strike?: boolean; italics?: boolean; size?: number } = {}) =>
  new TextRun({ text, font: FONT, size: options.size ?? SIZE, bold: options.bold, strike: options.strike, italics: options.italics });

const paragraph = (text: string, options: Parameters<typeof run>[1] & { spacingBefore?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType] } = {}) =>
  new Paragraph({ children: [run(text, options)], spacing: { before: options.spacingBefore ?? 0, after: 0 }, alignment: options.align });

function entryParagraphs(entries: TableEntry[]): Paragraph[] {
  return entries.flatMap((e, i) => [
    paragraph(e.title, { bold: true, strike: e.cancelled, spacingBefore: i === 0 ? 0 : 80 }),
    ...e.lines.map((line) => paragraph(line, { strike: e.cancelled })),
    paragraph(e.time),
    ...(e.cancelled ? [paragraph('Annulée', { italics: true })] : []),
  ]);
}

function headerCell(text: string, width: number, align?: (typeof AlignmentType)[keyof typeof AlignmentType]) {
  return new TableCell({
    children: [paragraph(text, { bold: true, align })],
    width: { size: width, type: WidthType.DXA },
    shading: { type: ShadingType.CLEAR, fill: HEADER_FILL, color: 'auto' },
    borders: BORDERS,
  });
}

function section({ header, table }: ExportPage): ISectionOptions {
  const usable = PAGE_WIDTH - 2 * MARGIN;
  const dayWidth = Math.floor((usable - TIME_COLUMN) / table.days.length);
  const heading = [
    paragraph(header.schoolName, { bold: true, size: 22 }),
    paragraph('Emploi du temps', { bold: true, size: 28, spacingBefore: 40 }),
    paragraph(header.entity, { size: 22 }),
    paragraph(`${header.period} · ${header.edited}`, { spacingBefore: 40 }),
    new Paragraph({ children: [], spacing: { after: 120 } }),
  ];
  const content =
    table.rows.length === 0
      ? [paragraph('Aucune séance.')]
      : [
          new Table({
            width: { size: usable, type: WidthType.DXA },
            columnWidths: [TIME_COLUMN, ...table.days.map(() => dayWidth)],
            rows: [
              new TableRow({
                tableHeader: true,
                cantSplit: true,
                children: [headerCell('Heures', TIME_COLUMN), ...table.days.map((d) => headerCell(d.label, dayWidth, AlignmentType.CENTER))],
              }),
              ...table.rows.map(
                (row) =>
                  new TableRow({
                    cantSplit: true,
                    children: [
                      new TableCell({
                        children: [paragraph(row.label)],
                        width: { size: TIME_COLUMN, type: WidthType.DXA },
                        shading: { type: ShadingType.CLEAR, fill: HEADER_FILL, color: 'auto' },
                        borders: BORDERS,
                      }),
                      // Cellule couverte par une fusion : absente ici, docx ajoute la suite de la fusion (w:vMerge).
                      ...row.cells.flatMap((cell) =>
                        cell.kind === 'covered'
                          ? []
                          : [
                              new TableCell({
                                children: cell.kind === 'empty' ? [paragraph('')] : entryParagraphs(cell.entries),
                                ...(cell.kind === 'sessions' && cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
                                width: { size: dayWidth, type: WidthType.DXA },
                                borders: BORDERS,
                              }),
                            ],
                      ),
                    ],
                  }),
              ),
            ],
          }),
        ];
  return {
    properties: {
      page: {
        // A4 par défaut ; docx permute lui-même largeur et hauteur en paysage (lui donner les dimensions paysage les
        // remettrait en portrait).
        size: { orientation: PageOrientation.LANDSCAPE },
        margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      },
    },
    children: [...heading, ...content],
  };
}

/** Word : une section (une page) par entité. */
export function renderTimetableDocx(pages: ExportPage[], title: string): Promise<Buffer> {
  const doc = new Document({
    title,
    creator: 'La Joconde Jumelle',
    styles: { default: { document: { run: { font: FONT, size: SIZE, color: '000000' } } } },
    sections: pages.map(section),
  });
  return Packer.toBuffer(doc);
}
