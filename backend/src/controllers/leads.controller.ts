import { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  LEAD_RECENCY_LABELS,
  doneTreatmentText,
  doneTreatments,
  leadName,
  listLeads,
  listLeadsForExport,
  notStartedTreatments,
  parseLeadQuery,
  timeAgoText,
  treatmentLabel,
  type Lead,
  type LeadQuery,
  type LeadSort,
} from '../services/leads.service';
import { clinicDateTimeText, excelClinicDate } from '../services/inventory/reports.service';

/** Leads (sólo administración): pacientes registrados, qué se hicieron y hace cuánto. Sólo lectura. */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DAY = 'dd/mm/yyyy';

const SORT_LABELS: Record<LeadSort, string> = {
  recent: 'última visita más reciente primero',
  oldest: 'más tiempo sin venir primero',
  name: 'por nombre',
  registered: 'registrados más recientes primero',
};

const SEX_LABELS: Record<string, string> = { M: 'Masculino', F: 'Femenino', Other: 'Otro' };

function handleError(req: Request, res: Response, error: unknown, fallback: string): void {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

/** «12/03/2026» en el día de la clínica. */
const dayText = (date: Date | null): string => (date ? clinicDateTimeText(date).display.slice(0, 10) : '');

/** GET /leads — lista paginada con filtros. */
export const getLeads = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await listLeads(prisma, parseLeadQuery(req.query)));
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los leads');
  }
};

async function exportContext(req: Request): Promise<{ leads: Lead[]; title: string[]; day: string }> {
  const query: LeadQuery = parseLeadQuery(req.query);
  const leads = await listLeadsForExport(prisma, query);
  const at = clinicDateTimeText(new Date());
  let serviceName = '';
  if (query.serviceId) {
    const service = await prisma.service.findUnique({ where: { id: query.serviceId }, select: { name: true } });
    serviceName = service?.name ?? '';
  }
  const filters = [
    query.search ? `búsqueda «${query.search}»` : '',
    serviceName ? `se hicieron ${serviceName}` : '',
    query.recency ? LEAD_RECENCY_LABELS[query.recency].toLowerCase() : '',
  ].filter(Boolean);
  const title = [
    `Leads al ${at.display}`,
    `${leads.length} paciente${leads.length === 1 ? '' : 's'} · orden: ${SORT_LABELS[query.sort]}`,
    ...(filters.length > 0 ? [`Filtros: ${filters.join(' · ')}`] : []),
  ];
  return { leads, title, day: at.day };
}

// ─── Excel ──────────────────────────────────────────────────────────────────

interface Column { header: string; width: number; numFmt?: string }

function addSheet(workbook: ExcelJS.Workbook, name: string, title: string[], columns: Column[], rows: unknown[][]) {
  const sheet = workbook.addWorksheet(name);
  title.forEach((line, i) => {
    const row = sheet.addRow([line]);
    row.font = i === 0 ? { bold: true, size: 13 } : { italic: true, color: { argb: 'FF555555' } };
  });
  sheet.addRow([]);
  columns.forEach((c, i) => { sheet.getColumn(i + 1).width = c.width; });
  const header = sheet.addRow(columns.map((c) => c.header));
  header.font = { bold: true };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
  for (const values of rows) {
    const row = sheet.addRow(values);
    columns.forEach((c, i) => { if (c.numFmt) row.getCell(i + 1).numFmt = c.numFmt; });
    row.alignment = { vertical: 'top', wrapText: true };
  }
  sheet.views = [{ state: 'frozen', ySplit: header.number }];
  sheet.autoFilter = { from: { row: header.number, column: 1 }, to: { row: header.number, column: columns.length } };
  return sheet;
}

const excelDay = (date: Date | null) => (date ? excelClinicDate(date) : '');

export function buildLeadsWorkbook(leads: readonly Lead[], title: string[]): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();

  addSheet(workbook, 'Leads', title, [
    { header: 'Paciente', width: 32 },
    { header: 'DNI', width: 12 },
    { header: 'Teléfono', width: 14 },
    { header: 'Correo', width: 28 },
    { header: 'Sexo', width: 11 },
    { header: 'Edad', width: 7, numFmt: '0' },
    { header: 'Registrado', width: 12, numFmt: DAY },
    { header: 'Citas atendidas', width: 15, numFmt: '0' },
    { header: 'Última visita', width: 13, numFmt: DAY },
    { header: 'Días sin venir', width: 14, numFmt: '0' },
    { header: 'Hace', width: 18 },
    { header: 'Tratamientos realizados', width: 70 },
    { header: 'Comprados sin sesiones hechas', width: 40 },
  ], leads.map((l) => [
    leadName(l),
    l.patient.dni,
    l.patient.phone ?? '',
    l.patient.email ?? '',
    SEX_LABELS[l.patient.sex] ?? l.patient.sex,
    l.patient.age ?? '',
    excelDay(l.registeredAt),
    l.visits,
    excelDay(l.lastVisitAt),
    l.daysSinceLastVisit ?? '',
    l.lastVisitAt ? timeAgoText(l.daysSinceLastVisit) : 'Nunca asistió',
    doneTreatments(l).map(doneTreatmentText).join('\n'),
    notStartedTreatments(l).map(treatmentLabel).join('\n'),
  ]));

  // Una fila por tratamiento: sirve para filtrar en Excel por servicio o por tiempo.
  addSheet(workbook, 'Tratamientos', title, [
    { header: 'Paciente', width: 32 },
    { header: 'DNI', width: 12 },
    { header: 'Teléfono', width: 14 },
    { header: 'Servicio', width: 28 },
    { header: 'Paquete', width: 14 },
    { header: 'Sesiones hechas', width: 15, numFmt: '0' },
    { header: 'Sesiones en total', width: 16, numFmt: '0' },
    { header: 'Primera sesión', width: 14, numFmt: DAY },
    { header: 'Última sesión', width: 14, numFmt: DAY },
    { header: 'Días desde la última sesión', width: 24, numFmt: '0' },
    { header: 'Hace', width: 18 },
    { header: 'Vendido', width: 12, numFmt: DAY },
    { header: 'Concluido', width: 10 },
  ], leads.flatMap((l) => l.treatments.map((t) => [
    leadName(l),
    l.patient.dni,
    l.patient.phone ?? '',
    t.serviceName,
    t.packageLabel ?? '',
    t.attendedSessions,
    t.totalSessions,
    excelDay(t.firstSessionAt),
    excelDay(t.lastSessionAt),
    t.daysSinceLastSession ?? '',
    t.lastSessionAt ? timeAgoText(t.daysSinceLastSession) : 'Sin sesiones hechas',
    excelDay(t.soldAt),
    t.concluded ? 'Sí' : 'No',
  ])));

  return workbook;
}

/** GET /leads/export — la lista filtrada completa, en Excel. */
export const exportLeadsExcel = async (req: Request, res: Response): Promise<void> => {
  try {
    const { leads, title, day } = await exportContext(req);
    const buffer = await buildLeadsWorkbook(leads, title).xlsx.writeBuffer();
    res.attachment(`leads-${day}.xlsx`);
    res.type(XLSX_TYPE);
    res.send(Buffer.from(buffer as ArrayBuffer));
  } catch (error) {
    handleError(req, res, error, 'Error al descargar los leads');
  }
};

// ─── PDF ────────────────────────────────────────────────────────────────────

const PDF_MARGIN = 30;
const PDF_COLUMNS: { header: string; width: number }[] = [
  { header: 'Paciente', width: 140 },
  { header: 'DNI', width: 58 },
  { header: 'Teléfono', width: 70 },
  { header: 'Edad', width: 30 },
  { header: 'Última visita', width: 62 },
  { header: 'Hace', width: 70 },
  { header: 'Tratamientos realizados', width: 352 },
];
const CELL_PAD = 3;
const FONT_SIZE = 8;

function leadPdfCells(l: Lead): string[] {
  const done = doneTreatments(l).map((t) => `• ${doneTreatmentText(t)}`);
  const pending = notStartedTreatments(l);
  if (pending.length > 0) done.push(`Comprado sin sesiones hechas: ${pending.map(treatmentLabel).join(', ')}`);
  return [
    leadName(l),
    l.patient.dni,
    l.patient.phone ?? '',
    l.patient.age === null ? '' : String(l.patient.age),
    dayText(l.lastVisitAt),
    l.lastVisitAt ? timeAgoText(l.daysSinceLastVisit) : 'Nunca asistió',
    done.length > 0 ? done.join('\n') : '—',
  ];
}

/** Arma el PDF completo en memoria (A4 horizontal, una fila por paciente). */
export function buildLeadsPdf(leads: readonly Lead[], title: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: PDF_MARGIN, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = PDF_MARGIN;
    const bottom = doc.page.height - PDF_MARGIN - 14; // deja sitio al número de página
    const tableWidth = PDF_COLUMNS.reduce((sum, c) => sum + c.width, 0);

    const rowHeight = (cells: string[], bold = false): number => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(FONT_SIZE);
      return Math.max(...cells.map((text, i) =>
        doc.heightOfString(text || ' ', { width: PDF_COLUMNS[i].width - CELL_PAD * 2 }))) + CELL_PAD * 2;
    };

    const drawRow = (cells: string[], y: number, height: number, opts: { bold?: boolean; fill?: string } = {}) => {
      if (opts.fill) doc.rect(left, y, tableWidth, height).fill(opts.fill);
      doc.fillColor('#222222').font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(FONT_SIZE);
      let x = left;
      cells.forEach((text, i) => {
        doc.text(text, x + CELL_PAD, y + CELL_PAD, { width: PDF_COLUMNS[i].width - CELL_PAD * 2 });
        x += PDF_COLUMNS[i].width;
      });
      doc.moveTo(left, y + height).lineTo(left + tableWidth, y + height).lineWidth(0.5).strokeColor('#cccccc').stroke();
    };

    const headers = PDF_COLUMNS.map((c) => c.header);
    const drawHeader = (y: number): number => {
      const h = rowHeight(headers, true);
      drawRow(headers, y, h, { bold: true, fill: '#efefef' });
      return y + h;
    };

    // Título
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#222222').text(title[0], left, PDF_MARGIN);
    doc.font('Helvetica-Oblique').fontSize(9).fillColor('#555555');
    for (const line of title.slice(1)) doc.text(line);
    let y = drawHeader(doc.y + 8);

    if (leads.length === 0) {
      doc.font('Helvetica').fontSize(FONT_SIZE).fillColor('#555555').text('No hay pacientes con estos filtros.', left, y + 6);
    }

    leads.forEach((lead, index) => {
      const cells = leadPdfCells(lead);
      const h = rowHeight(cells);
      if (y + h > bottom) {
        doc.addPage();
        y = drawHeader(PDF_MARGIN);
      }
      drawRow(cells, y, h, { fill: index % 2 === 1 ? '#f8f8f8' : undefined });
      y += h;
    });

    // Número de página al pie de cada hoja.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.font('Helvetica').fontSize(8).fillColor('#777777').text(
        `Página ${i + 1} de ${range.count}`,
        left,
        doc.page.height - PDF_MARGIN - 8,
        { width: tableWidth, align: 'right', lineBreak: false },
      );
    }
    doc.end();
  });
}

/** GET /leads/export/pdf — la lista filtrada completa, en PDF. */
export const exportLeadsPdf = async (req: Request, res: Response): Promise<void> => {
  try {
    const { leads, title, day } = await exportContext(req);
    // Se arma completo antes de mandar cabeceras: si algo falla, llega un error en vez de un archivo roto.
    const buffer = await buildLeadsPdf(leads, title);
    res.attachment(`leads-${day}.pdf`);
    res.type('application/pdf');
    res.send(buffer);
  } catch (error) {
    handleError(req, res, error, 'Error al descargar los leads');
  }
};
