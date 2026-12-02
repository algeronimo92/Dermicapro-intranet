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
  type DebtAppointmentStatus,
  type DebtAttention,
  type DebtItem,
  type DebtSituation,
  type DebtTreatment,
  type PatientDebt,
} from '../services/debts.service';
import { clinicDateTimeText, excelClinicDate } from '../services/inventory/reports.service';
import { clinicDateKey, clinicDayStartUtc } from '../utils/dateUtils';

/** Deudas pendientes (sólo administración): lista de quienes deben y su descarga. Sólo lectura. */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MONEY = '#,##0.00';
const DAY = 'dd/mm/yyyy';

const SITUATION_LABELS: Record<DebtSituation, string> = {
  unpaid: 'Sin ningún pago',
  partial: 'Pagando por partes',
};

/** Las mismas palabras que la pantalla. */
const APPOINTMENT_STATUS_LABELS: Record<DebtAppointmentStatus, string> = {
  attended: 'Asistió',
  reserved: 'Agendada',
  in_progress: 'En atención',
  no_show: 'No asistió',
};

/**
 * Estado de la última cita. Una cita de un día anterior que sigue agendada o
 * en atención es «Sin marcar», igual que en la pantalla y en los contadores.
 */
export function lastAppointmentLabel(appointment: NonNullable<PatientDebt['lastAppointment']>, now: Date): string {
  const pending = appointment.status === 'reserved' || appointment.status === 'in_progress';
  const todayStart = clinicDayStartUtc(clinicDateKey(now));
  if (pending && appointment.scheduledDate.getTime() < todayStart.getTime()) return 'Sin marcar';
  return APPOINTMENT_STATUS_LABELS[appointment.status];
}

export const ATTENTION_LABELS: Record<DebtAttention, string> = {
  comingSoon: 'vienen hoy o mañana',
  unmarked: 'con cita sin marcar',
  missed: 'no asistieron y no tienen nueva fecha',
  attendedUnpaid: 'atendido sin pagar',
  noNextAppointment: 'sin próxima cita',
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
/** «HIFU facial x6»: el servicio y, si tiene, el nombre del paquete. */
const treatmentName = (t: DebtTreatment) => (t.packageLabel ? `${t.serviceName} ${t.packageLabel}` : t.serviceName);
const treatmentsText = (treatments: readonly DebtTreatment[]) =>
  treatments
    .map((t) => `${treatmentName(t)} (${t.attendedSessions} de ${t.totalSessions} sesiones)`)
    .join('; ');
const allTreatments = (d: PatientDebt) => d.items.flatMap((item) => item.treatments);

/** Lo que el conteo de «Reagendó» no alcanza a ver; va al pie de las hojas que lo muestran. */
const RESCHEDULED_NOTE =
  '«Reagendó» cuenta las veces que una sesión pasó a otra cita y los cambios de fecha de una misma cita. ' +
  'Los cambios de fecha anteriores al historial de citas no quedaron registrados y no se cuentan.';

function addNote(sheet: ExcelJS.Worksheet, text: string): void {
  sheet.addRow([]);
  sheet.addRow([text]).font = { italic: true, color: { argb: 'FF555555' } };
}

export function buildDebtsWorkbook(debtors: readonly PatientDebt[], filters: string[], now: Date = new Date()) {
  const at = clinicDateTimeText(now);
  const summary = summarizeDebtors(debtors, now);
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
    { header: 'Deuda desde', width: 13, numFmt: DAY },
    { header: 'Días', width: 8, numFmt: '0' },
    { header: 'Último pago', width: 13, numFmt: DAY },
    { header: 'Sesiones hechas', width: 15, numFmt: '0' },
    { header: 'Sesiones del tratamiento', width: 22, numFmt: '0' },
    { header: 'Última cita', width: 13, numFmt: DAY },
    { header: 'Estado de la última cita', width: 22 },
    { header: 'Próxima cita', width: 13, numFmt: DAY },
    { header: 'Saldo a favor', width: 14, numFmt: MONEY },
    { header: 'Vendió', width: 28 },
    { header: 'Tratamientos', width: 50 },
    { header: 'Asistió', width: 9, numFmt: '0' },
    { header: 'No asistió', width: 11, numFmt: '0' },
    { header: 'Canceladas', width: 11, numFmt: '0' },
    { header: 'Sin marcar', width: 11, numFmt: '0' },
    { header: 'Reagendó', width: 10, numFmt: '0' },
    { header: 'Sesiones sin nueva fecha', width: 22, numFmt: '0' },
    { header: 'Atendido sin pagar', width: 18, numFmt: MONEY },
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
    d.lastAppointment ? lastAppointmentLabel(d.lastAppointment, now) : '',
    d.nextAppointment ? excelClinicDate(d.nextAppointment.scheduledDate) : '',
    d.accountBalance,
    d.soldBy.join(', '),
    treatmentsText(allTreatments(d)),
    d.counters.attended,
    d.counters.noShow,
    d.counters.cancelled,
    d.counters.unmarked,
    d.counters.rescheduled,
    d.counters.withoutNewDate,
    d.attendedUnpaid,
  ]));
  addNote(
    patients,
    'Asistió, No asistió, Canceladas y Sin marcar son citas de los tratamientos que debe. ' +
      'Sin marcar: citas de días anteriores que siguen agendadas o en atención. ' +
      'Atendido sin pagar es parte de «Debe», no se suma. ' + RESCHEDULED_NOTE,
  );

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
    treatmentsText(item.treatments),
    excelClinicDate(item.since),
    item.total,
    item.paid,
    item.debt,
  ])));

  // Una fila por tratamiento que se debe: sirve para repartir llamadas.
  const treatments = workbook.addWorksheet('Tratamientos');
  addTitle(treatments, title);
  addTable(treatments, [
    { header: 'Paciente', width: 32 },
    { header: 'DNI', width: 12 },
    { header: 'Teléfono', width: 14 },
    { header: 'Tratamiento', width: 30 },
    { header: 'Paquete', width: 16 },
    { header: 'Precio', width: 13, numFmt: MONEY },
    { header: 'Tipo de deuda', width: 18 },
    { header: 'Sesiones hechas', width: 15, numFmt: '0' },
    { header: 'Sesiones del tratamiento', width: 22, numFmt: '0' },
    { header: 'Asistió', width: 9, numFmt: '0' },
    { header: 'No asistió', width: 11, numFmt: '0' },
    { header: 'Canceladas', width: 11, numFmt: '0' },
    { header: 'Sin marcar', width: 11, numFmt: '0' },
    { header: 'Reagendó', width: 10, numFmt: '0' },
    { header: 'Sesiones sin nueva fecha', width: 22, numFmt: '0' },
    { header: 'Vendió', width: 28 },
    { header: 'Concluido', width: 10 },
  ], debtors.flatMap((d) => d.items.flatMap((item) => item.treatments.map((t) => [
    patientName(d),
    d.patient.dni,
    d.patient.phone ?? '',
    t.serviceName,
    t.packageLabel ?? '',
    t.finalPrice,
    itemLabel(item),
    t.attendedSessions,
    t.totalSessions,
    t.counters.attended,
    t.counters.noShow,
    t.counters.cancelled,
    t.counters.unmarked,
    t.counters.rescheduled,
    t.counters.withoutNewDate,
    t.soldBy,
    t.concluded ? 'Sí' : 'No',
  ]))));
  addNote(
    treatments,
    'El precio es el del tratamiento; lo pagado y lo que debe son de la orden de pago entera (hoja «Detalle»). ' +
      RESCHEDULED_NOTE,
  );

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
      query.attention ? ATTENTION_LABELS[query.attention] : '',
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
