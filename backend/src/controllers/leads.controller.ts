import { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  LEAD_RECENCY_LABELS,
  SPEND_TIER_LABELS,
  type SpendTierThresholds,
  doneTreatmentText,
  doneTreatments,
  leadTotals,
  leadName,
  listLeads,
  listLeadsForExport,
  notStartedTreatments,
  parseLeadQuery,
  parseSpendTiers,
  periodText,
  saveSpendTiers,
  spendTiersOverview,
  timeAgoText,
  treatmentLabel,
  type Lead,
  type LeadPeriod,
  type LeadQuery,
  type LeadSort,
} from '../services/leads.service';
import { clinicDateTimeText, excelClinicDate } from '../services/inventory/reports.service';

/** Leads (sólo administración): pacientes registrados, qué se hicieron y hace cuánto. Sólo lectura. */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DAY = 'dd/mm/yyyy';
const MONEY = '"S/ "#,##0.00';

const SORT_LABELS: Record<LeadSort, string> = {
  recent: 'última visita más reciente primero',
  oldest: 'más tiempo sin venir primero',
  name: 'por nombre',
  registered: 'registrados más recientes primero',
  spent: 'más gastado primero',
};

/** «S/ 1,234.50» */
export function soles(amount: number): string {
  const [int, dec] = Math.abs(amount).toFixed(2).split('.');
  return `${amount < 0 ? '-' : ''}S/ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`;
}

/** «VIP: desde S/ 3,000.00 · Alto: … · Bajo: menos de S/ 300.00» */
export function tierRangesText(tiers: SpendTierThresholds): string {
  return [
    `VIP desde ${soles(tiers.vip)}`,
    `Alto desde ${soles(tiers.high)}`,
    `Medio desde ${soles(tiers.medium)}`,
    `Bajo menos de ${soles(tiers.medium)}`,
    'Sin compras: S/ 0',
  ].join(' · ');
}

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
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Qué cuenta como concluido; va al pie del Excel. */
const COMPLETED_NOTE =
  'Tratamientos pedidos: paquetes que compró. Concluidos: hizo todas sus sesiones o se dio por concluido antes. ' +
  'Pendientes: pedidos que aún no concluyen. ' +
  'Gastado: lo pagado de sus tratamientos (sin pagos anulados y descontando lo devuelto a saldo) ' +
  'más sus compras de productos no anuladas.';

/** Quién entra con un período; va en el Excel y el PDF. */
const PERIOD_NOTE =
  'Con período, el reporte trae a quien en esas fechas se registró, tuvo una cita (no cancelada), ' +
  'compró un tratamiento o pagó algo. «En el período» cuenta sólo lo de esas fechas; ' +
  'última visita, categoría y total gastado son de toda su historia.';

const dayText = (date: Date | null): string => (date ? clinicDateTimeText(date).display.slice(0, 10) : '');

/** GET /leads — lista paginada con filtros. */
export const getLeads = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await listLeads(prisma, parseLeadQuery(req.query)));
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los leads');
  }
};

/** GET /leads/tiers — montos de las categorías y lo gastado por paciente (para ver cuántos caen en cada una). */
export const getSpendTiers = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await spendTiersOverview(prisma));
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las categorías de gasto');
  }
};

/** PUT /leads/tiers — guarda los tres montos juntos. */
export const updateSpendTiers = async (req: Request, res: Response): Promise<void> => {
  try {
    const tiers = parseSpendTiers(req.body);
    await saveSpendTiers(prisma, tiers, req.user!.id);
    res.json({ tiers, message: 'Categorías de gasto actualizadas' });
  } catch (error) {
    handleError(req, res, error, 'Error al guardar las categorías de gasto');
  }
};

interface ExportContext { leads: Lead[]; title: string[]; fileName: string; period: LeadPeriod | null }

async function exportContext(req: Request): Promise<ExportContext> {
  const query: LeadQuery = parseLeadQuery(req.query);
  const { leads, tiers } = await listLeadsForExport(prisma, query);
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
    query.tier ? `categoría ${SPEND_TIER_LABELS[query.tier]}` : '',
  ].filter(Boolean);
  const totals = leadTotals(leads);
  const title = [
    `Leads al ${at.display}`,
    `Total: ${plural(totals.patients, 'paciente', 'pacientes')} · ` +
      `${plural(totals.requestedTreatments, 'tratamiento pedido', 'tratamientos pedidos')} · ` +
      `${plural(totals.completedTreatments, 'concluido', 'concluidos')} · ` +
      `${plural(totals.requestedTreatments - totals.completedTreatments, 'pendiente', 'pendientes')} · ` +
      `gastado ${soles(totals.spent)}` +
      (totals.spentInPeriod !== null
        ? ` · en el período: gastado ${soles(totals.spentInPeriod)}, ${plural(totals.newInPeriod ?? 0, 'paciente nuevo', 'pacientes nuevos')}`
        : ''),
    query.period ? `Período: ${periodText(query.period)}` : 'Período: toda la historia',
    filters.length > 0
      ? `Filtros: ${filters.join(' · ')}`
      : query.period ? 'Sin más filtros' : 'Sin filtros: todos los pacientes registrados',
    `Orden: ${SORT_LABELS[query.sort]}`,
    `Categorías: ${tierRangesText(tiers)}`,
  ];
  const fileName = query.period ? `leads-${query.period.fromKey}-a-${query.period.toKey}` : `leads-${at.day}`;
  return { leads, title, fileName, period: query.period ?? null };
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

export function buildLeadsWorkbook(
  leads: readonly Lead[],
  title: string[],
  period: LeadPeriod | null = null,
): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  // Columnas del período: sólo cuando se eligió uno.
  const periodColumns: Column[] = period ? [
    { header: 'Nuevo en el período', width: 11 },
    { header: 'Citas en el período', width: 11, numFmt: '0' },
    { header: 'Citas atendidas en el período', width: 13, numFmt: '0' },
    { header: 'Tratamientos comprados en el período', width: 14, numFmt: '0' },
    { header: 'Gastado en el período', width: 14, numFmt: MONEY },
  ] : [];
  const periodCells = (l: Lead): unknown[] => (period ? [
    l.inPeriod?.registered ? 'Sí' : 'No',
    l.inPeriod?.appointments ?? 0,
    l.inPeriod?.visits ?? 0,
    l.inPeriod?.boughtTreatments ?? 0,
    l.inPeriod?.spent ?? 0,
  ] : []);

  const leadsSheet = addSheet(workbook, 'Leads', title, [
    { header: 'N°', width: 6, numFmt: '0' },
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
    { header: 'Tratamientos pedidos', width: 12, numFmt: '0' },
    { header: 'Concluidos', width: 11, numFmt: '0' },
    { header: 'Pendientes', width: 11, numFmt: '0' },
    { header: 'Categoría', width: 12 },
    { header: 'Total gastado', width: 14, numFmt: MONEY },
    { header: 'Gastado en tratamientos', width: 14, numFmt: MONEY },
    { header: 'Gastado en productos', width: 14, numFmt: MONEY },
    { header: 'Gastado últimos 12 meses', width: 14, numFmt: MONEY },
    { header: 'Ticket promedio por visita', width: 14, numFmt: MONEY },
    ...periodColumns,
    { header: 'Tratamientos realizados', width: 70 },
    { header: 'Comprados sin sesiones hechas', width: 40 },
  ], leads.map((l, i) => [
    i + 1,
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
    l.requestedTreatments,
    l.completedTreatments,
    l.requestedTreatments - l.completedTreatments,
    SPEND_TIER_LABELS[l.tier],
    l.spent.total,
    l.spent.treatments,
    l.spent.products,
    l.spent.last12Months,
    l.averageTicket ?? '',
    ...periodCells(l),
    doneTreatments(l).map(doneTreatmentText).join('\n'),
    notStartedTreatments(l).map(treatmentLabel).join('\n'),
  ]));
  leadsSheet.addRow([]);
  leadsSheet.addRow([COMPLETED_NOTE]).font = { italic: true, color: { argb: 'FF555555' } };
  if (period) leadsSheet.addRow([PERIOD_NOTE]).font = { italic: true, color: { argb: 'FF555555' } };

  // Una fila por tratamiento: sirve para filtrar en Excel por servicio o por tiempo.
  addSheet(workbook, 'Tratamientos', title, [
    { header: 'N°', width: 6, numFmt: '0' },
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
  ], leads.flatMap((l) => l.treatments.map((t) => ({ l, t }))).map(({ l, t }, i) => [
    i + 1,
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
    t.completed ? 'Sí' : 'No',
  ]));

  return workbook;
}

/** GET /leads/export — la lista filtrada completa, en Excel. */
export const exportLeadsExcel = async (req: Request, res: Response): Promise<void> => {
  try {
    const { leads, title, fileName, period } = await exportContext(req);
    const buffer = await buildLeadsWorkbook(leads, title, period).xlsx.writeBuffer();
    res.attachment(`${fileName}.xlsx`);
    res.type(XLSX_TYPE);
    res.send(Buffer.from(buffer as ArrayBuffer));
  } catch (error) {
    handleError(req, res, error, 'Error al descargar los leads');
  }
};

// ─── PDF ────────────────────────────────────────────────────────────────────

const PDF_MARGIN = 30;
type PdfColumn = { header: string; width: number };
const PDF_COLUMNS: PdfColumn[] = [
  { header: 'N°', width: 26 },
  { header: 'Paciente', width: 120 },
  { header: 'DNI', width: 54 },
  { header: 'Teléfono', width: 58 },
  { header: 'Edad', width: 26 },
  { header: 'Última visita', width: 56 },
  { header: 'Hace', width: 54 },
  { header: 'Pedidos', width: 40 },
  { header: 'Concluidos', width: 50 },
  { header: 'Categoría', width: 44 },
  { header: 'Gastado', width: 54 },
  { header: 'Tratamientos realizados', width: 200 },
];
/** Con período se agrega su columna, a costa del ancho de «Tratamientos realizados» (la hoja no crece). */
const PDF_PERIOD_COLUMN: PdfColumn = { header: 'En el período', width: 74 };
function pdfColumns(withPeriod: boolean): PdfColumn[] {
  if (!withPeriod) return PDF_COLUMNS;
  const last = PDF_COLUMNS[PDF_COLUMNS.length - 1];
  return [...PDF_COLUMNS.slice(0, -1), PDF_PERIOD_COLUMN, { ...last, width: last.width - PDF_PERIOD_COLUMN.width }];
}

/** «Nuevo · 2 citas (1 atendida) · S/ 300.00» */
function periodCellText(l: Lead): string {
  const p = l.inPeriod;
  if (!p) return '';
  return [
    p.registered ? 'Nuevo' : '',
    p.appointments > 0 ? `${plural(p.appointments, 'cita', 'citas')} (${plural(p.visits, 'atendida', 'atendidas')})` : 'Sin citas',
    p.spent > 0 ? `Gastó ${soles(p.spent)}` : '',
  ].filter(Boolean).join('\n');
}

const CELL_PAD = 3;
const FONT_SIZE = 8;

function leadPdfCells(l: Lead, index: number, withPeriod = false): string[] {
  const done = doneTreatments(l).map((t) => `• ${doneTreatmentText(t)}`);
  const pending = notStartedTreatments(l);
  if (pending.length > 0) done.push(`Comprado sin sesiones hechas: ${pending.map(treatmentLabel).join(', ')}`);
  return [
    String(index + 1),
    leadName(l),
    l.patient.dni,
    l.patient.phone ?? '',
    l.patient.age === null ? '' : String(l.patient.age),
    dayText(l.lastVisitAt),
    l.lastVisitAt ? timeAgoText(l.daysSinceLastVisit) : 'Nunca asistió',
    String(l.requestedTreatments),
    String(l.completedTreatments),
    SPEND_TIER_LABELS[l.tier],
    soles(l.spent.total),
    ...(withPeriod ? [periodCellText(l)] : []),
    done.length > 0 ? done.join('\n') : '—',
  ];
}

/** Arma el PDF completo en memoria (A4 horizontal, una fila por paciente). */
export function buildLeadsPdf(leads: readonly Lead[], title: string[], period: LeadPeriod | null = null): Promise<Buffer> {
  const withPeriod = period !== null;
  const columns = pdfColumns(withPeriod);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: PDF_MARGIN, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = PDF_MARGIN;
    const bottom = doc.page.height - PDF_MARGIN - 14; // deja sitio al número de página
    const tableWidth = columns.reduce((sum, c) => sum + c.width, 0);

    const rowHeight = (cells: string[], bold = false): number => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(FONT_SIZE);
      return Math.max(...cells.map((text, i) =>
        doc.heightOfString(text || ' ', { width: columns[i].width - CELL_PAD * 2 }))) + CELL_PAD * 2;
    };

    const drawRow = (cells: string[], y: number, height: number, opts: { bold?: boolean; fill?: string } = {}) => {
      if (opts.fill) doc.rect(left, y, tableWidth, height).fill(opts.fill);
      doc.fillColor('#222222').font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(FONT_SIZE);
      let x = left;
      cells.forEach((text, i) => {
        doc.text(text, x + CELL_PAD, y + CELL_PAD, { width: columns[i].width - CELL_PAD * 2 });
        x += columns[i].width;
      });
      doc.moveTo(left, y + height).lineTo(left + tableWidth, y + height).lineWidth(0.5).strokeColor('#cccccc').stroke();
    };

    const headers = columns.map((c) => c.header);
    const drawHeader = (y: number): number => {
      const h = rowHeight(headers, true);
      drawRow(headers, y, h, { bold: true, fill: '#efefef' });
      return y + h;
    };

    // Título
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#222222').text(title[0], left, PDF_MARGIN);
    title.slice(1).forEach((line, i) => {
      // La primera línea son los totales: resaltada.
      if (i === 0) doc.font('Helvetica-Bold').fontSize(10).fillColor('#222222');
      else doc.font('Helvetica-Oblique').fontSize(9).fillColor('#555555');
      doc.text(line);
    });
    doc.font('Helvetica-Oblique').fontSize(8).fillColor('#777777').text(COMPLETED_NOTE);
    if (withPeriod) doc.text(PERIOD_NOTE);
    let y = drawHeader(doc.y + 8);

    if (leads.length === 0) {
      doc.font('Helvetica').fontSize(FONT_SIZE).fillColor('#555555').text('No hay pacientes con estos filtros.', left, y + 6);
    }

    leads.forEach((lead, index) => {
      const cells = leadPdfCells(lead, index, withPeriod);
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
      // El pie va dentro del margen inferior: sin esto, pdfkit lo cree fuera de la hoja y agrega una página en blanco.
      doc.page.margins.bottom = 0;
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
    const { leads, title, fileName, period } = await exportContext(req);
    // Se arma completo antes de mandar cabeceras: si algo falla, llega un error en vez de un archivo roto.
    const buffer = await buildLeadsPdf(leads, title, period);
    res.attachment(`${fileName}.pdf`);
    res.type('application/pdf');
    res.send(buffer);
  } catch (error) {
    handleError(req, res, error, 'Error al descargar los leads');
  }
};
