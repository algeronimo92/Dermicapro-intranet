import { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  listDebts,
  listDebtsForExport,
  parseDebtQuery,
  summarizeDebtors,
  type DebtAgeBucket,
  type DebtItem,
  type DebtSituation,
  type PatientDebt,
} from '../services/debts.service';
import { clinicDateTimeText, excelClinicDate } from '../services/inventory/reports.service';

/** Deudas pendientes (sólo administración): lista de quienes deben y su descarga. Sólo lectura. */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MONEY = '#,##0.00';
const DAY = 'dd/mm/yyyy';

const SITUATION_LABELS: Record<DebtSituation, string> = {
  unpaid: 'Sin ningún pago',
  partial: 'Pagando por partes',
};

const APPOINTMENT_STATUS_LABELS: Record<string, string> = {
  attended: 'Atendida',
  reserved: 'Reservada',
  in_progress: 'En atención',
  no_show: 'No asistió',
};

const AGE_LABELS: Record<DebtAgeBucket, string> = {
  '0-30': 'hasta 30 días',
  '31-60': '31 a 60 días',
  '61-90': '61 a 90 días',
  '90+': 'más de 90 días',
};

function handleError(req: Request, res: Response, error: unknown, fallback: string): void {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

/** GET /debts — pacientes que deben, con resumen, filtros y paginación. */
export const getDebts = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await listDebts(prisma, parseDebtQuery(req.query)));
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las deudas pendientes');
  }
};

interface Column { header: string; width: number; numFmt?: string }

function addTable(sheet: ExcelJS.Worksheet, columns: Column[], rows: unknown[][]): void {
  columns.forEach((c, i) => { sheet.getColumn(i + 1).width = c.width; });
  const header = sheet.addRow(columns.map((c) => c.header));
  header.font = { bold: true };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
  for (const values of rows) {
    const row = sheet.addRow(values);
    columns.forEach((c, i) => { if (c.numFmt) row.getCell(i + 1).numFmt = c.numFmt; });
  }
  sheet.views = [{ state: 'frozen', ySplit: header.number }];
}

function addTitle(sheet: ExcelJS.Worksheet, lines: string[]): void {
  lines.forEach((line, i) => {
    const row = sheet.addRow([line]);
    row.font = i === 0 ? { bold: true, size: 13 } : { italic: true, color: { argb: 'FF555555' } };
  });
  sheet.addRow([]);
}

const patientName = (d: PatientDebt) => `${d.patient.firstName} ${d.patient.lastName}`.trim();
const itemLabel = (item: DebtItem) => (item.kind === 'unbilled' ? 'Sin orden de pago' : 'Orden de pago');
const treatmentsText = (item: DebtItem) =>
  item.treatments
    .map((t) => `${t.serviceName} (${t.attendedSessions} de ${t.totalSessions} sesiones)`)
    .join('; ');

export function buildDebtsWorkbook(debtors: readonly PatientDebt[], filters: string[], now: Date = new Date()) {
  const at = clinicDateTimeText(now);
  const summary = summarizeDebtors(debtors);
  const title = [
    `Deudas pendientes al ${at.display}`,
    `${summary.patients} paciente${summary.patients === 1 ? '' : 's'} · total por cobrar S/ ${summary.totalDebt.toFixed(2)}`,
    ...(filters.length > 0 ? [`Filtros: ${filters.join(' · ')}`] : []),
  ];

  const workbook = new ExcelJS.Workbook();

  const patients = workbook.addWorksheet('Pacientes');
  addTitle(patients, title);
  addTable(patients, [
    { header: 'Paciente', width: 32 },
    { header: 'DNI', width: 12 },
    { header: 'Teléfono', width: 14 },
    { header: 'Situación', width: 20 },
    { header: 'Debe', width: 13, numFmt: MONEY },
    { header: 'Pagado', width: 13, numFmt: MONEY },
    { header: 'Total', width: 13, numFmt: MONEY },
    { header: 'Debe desde', width: 13, numFmt: DAY },
    { header: 'Días', width: 8, numFmt: '0' },
    { header: 'Último pago', width: 13, numFmt: DAY },
    { header: 'Sesiones hechas', width: 15, numFmt: '0' },
    { header: 'Sesiones del tratamiento', width: 22, numFmt: '0' },
    { header: 'Última cita', width: 13, numFmt: DAY },
    { header: 'Estado de la cita', width: 20 },
    { header: 'Próxima cita', width: 13, numFmt: DAY },
    { header: 'Saldo a favor', width: 14, numFmt: MONEY },
    { header: 'Vendió', width: 28 },
  ], debtors.map((d) => [
    patientName(d),
    d.patient.dni,
    d.patient.phone ?? '',
    SITUATION_LABELS[d.situation],
    d.debt,
    d.paid,
    d.total,
    excelClinicDate(d.oldestSince),
    d.daysOwing,
    d.lastPaymentAt ? excelClinicDate(d.lastPaymentAt) : '',
    d.attendedSessions,
    d.totalSessions,
    d.lastAppointment ? excelClinicDate(d.lastAppointment.scheduledDate) : '',
    d.lastAppointment ? (APPOINTMENT_STATUS_LABELS[d.lastAppointment.status] ?? d.lastAppointment.status) : '',
    d.nextAppointment ? excelClinicDate(d.nextAppointment.scheduledDate) : '',
    d.accountBalance,
    d.soldBy.join(', '),
  ]));

  const detail = workbook.addWorksheet('Detalle');
  addTitle(detail, title);
  addTable(detail, [
    { header: 'Paciente', width: 32 },
    { header: 'DNI', width: 12 },
    { header: 'Tipo', width: 18 },
    { header: 'Tratamientos', width: 50 },
    { header: 'Desde', width: 13, numFmt: DAY },
    { header: 'Total', width: 13, numFmt: MONEY },
    { header: 'Pagado', width: 13, numFmt: MONEY },
    { header: 'Debe', width: 13, numFmt: MONEY },
  ], debtors.flatMap((d) => d.items.map((item) => [
    patientName(d),
    d.patient.dni,
    itemLabel(item),
    treatmentsText(item),
    excelClinicDate(item.since),
    item.total,
    item.paid,
    item.debt,
  ])));

  return { workbook, filename: `deudas-pendientes-${at.day}.xlsx` };
}

/** GET /debts/export — la lista filtrada completa, en Excel. */
export const exportDebts = async (req: Request, res: Response): Promise<void> => {
  try {
    const query = parseDebtQuery(req.query);
    const debtors = await listDebtsForExport(prisma, query);
    const filters = [
      query.search ? `búsqueda «${query.search}»` : '',
      query.situation ? SITUATION_LABELS[query.situation].toLowerCase() : '',
      query.age ? `antigüedad ${AGE_LABELS[query.age]}` : '',
    ].filter(Boolean);
    const { workbook, filename } = buildDebtsWorkbook(debtors, filters);
    // Se arma completo antes de mandar cabeceras: si algo falla, llega un error
    // en vez de un archivo roto.
    const buffer = await workbook.xlsx.writeBuffer();
    res.attachment(filename);
    res.type(XLSX_TYPE);
    res.send(Buffer.from(buffer as ArrayBuffer));
  } catch (error) {
    handleError(req, res, error, 'Error al descargar las deudas pendientes');
  }
};
