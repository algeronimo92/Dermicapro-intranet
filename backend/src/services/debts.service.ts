import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { clinicDateKey, clinicDayStartUtc } from '../utils/dateUtils';
import { PENDING_BILLING } from './paymentOrder.service';
import { orderBalance, type OrderPaymentLike } from './paymentOrderBalance.service';

/**
 * Deudas pendientes: quién debe, cuánto y de qué tratamiento.
 *
 * Es la misma cuenta que «Deuda pendiente» en la ficha del paciente
 * (`getPaymentOrderSummary`), para toda la clínica:
 *
 * - de cada orden de pago no cancelada, lo que falta pagar (`orderBalance`:
 *   sin pagos anulados, descontando lo devuelto a saldo, nunca negativo);
 * - más los paquetes vendidos que todavía no tienen orden de pago
 *   (`PENDING_BILLING`), a su precio final.
 *
 * El saldo a favor del paciente no se resta: el sistema no lo aplica solo.
 * Aquí sólo se consulta; cobrar sigue siendo registrar un pago en la orden.
 */

type Decimal = Prisma.Decimal;
type Db = Pick<
  Prisma.TransactionClient,
  'paymentOrder' | 'serviceInstance' | 'serviceInstanceAdjustment' | 'session' | 'appointment' | 'patient'
>;

const ZERO = new Prisma.Decimal(0);
const DAY_MS = 24 * 60 * 60 * 1000;

/** `unpaid`: no ha pagado nada de lo que debe. `partial`: lo está pagando por partes. */
export type DebtSituation = 'unpaid' | 'partial';
export const DEBT_SITUATIONS: readonly DebtSituation[] = ['unpaid', 'partial'];

/** Tramos de antigüedad, por los días que lleva la deuda más antigua del paciente. */
export const DEBT_AGE_BUCKETS = ['0-30', '31-60', '61-90', '90+'] as const;
export type DebtAgeBucket = (typeof DEBT_AGE_BUCKETS)[number];

export const DEBT_SORTS = ['debt', 'oldest', 'lastPayment'] as const;
export type DebtSort = (typeof DEBT_SORTS)[number];

export const DEBT_PAGE_DEFAULT = 20;
export const DEBT_PAGE_MAX = 100;

/** Una sesión del tratamiento con la cita en la que está (atendida, reservada, en atención o no asistió). */
export interface DebtSession {
  sessionNumber: number | null;
  appointmentId: string;
  date: Date;
  status: string;
}

export interface DebtAppointment {
  id: string;
  scheduledDate: Date;
  status: string;
}

export interface DebtTreatment {
  serviceInstanceId: string;
  serviceName: string;
  totalSessions: number;
  /** Sesiones realizadas, contadas de las citas atendidas. */
  attendedSessions: number;
  finalPrice: number;
  soldBy: string;
  concluded: boolean;
  /** Sus citas, de la más antigua a la más nueva (sin las canceladas). */
  sessions: DebtSession[];
}

/** Una deuda concreta: una orden de pago con saldo, o un paquete sin orden de pago. */
export interface DebtItem {
  kind: 'payment_order' | 'unbilled';
  /** Id de la orden de pago o, si no tiene, del paquete vendido. */
  id: string;
  paymentOrderId: string | null;
  /** Desde cuándo se debe: fecha de la orden o, sin orden, de la venta. */
  since: Date;
  total: number;
  paid: number;
  debt: number;
  treatments: DebtTreatment[];
}

export interface PatientDebt {
  patient: { id: string; firstName: string; lastName: string; dni: string; phone: string | null };
  situation: DebtSituation;
  /** Lo que falta pagar. */
  debt: number;
  /** Total y pagado de lo que todavía debe (no de toda su historia). */
  total: number;
  paid: number;
  oldestSince: Date;
  /** Días de clínica desde la deuda más antigua. */
  daysOwing: number;
  /** Último pago a alguna de las órdenes que todavía debe. */
  lastPaymentAt: Date | null;
  /** Sesiones hechas y totales de los tratamientos que debe. */
  attendedSessions: number;
  totalSessions: number;
  /** La cita más reciente (ya pasada) de alguno de los tratamientos que debe. */
  lastAppointment: DebtAppointment | null;
  nextAppointment: { id: string; scheduledDate: Date } | null;
  /** Saldo a favor: informativo, no reduce la deuda. */
  accountBalance: number;
  /** Quiénes vendieron los tratamientos que debe. */
  soldBy: string[];
  items: DebtItem[];
}

export interface DebtSummary {
  totalDebt: number;
  patients: number;
  unpaid: { patients: number; debt: number };
  partial: { patients: number; debt: number };
}

// ─── Datos de entrada del cálculo (ya leídos de la base) ────────────────────

interface PackageRow {
  id: string;
  patientId: string;
  paymentOrderId: string | null;
  totalSessions: number;
  finalPrice: Decimal | number | string;
  concludedAt: Date | null;
  createdAt: Date;
  service: { name: string };
  createdBy: { firstName: string; lastName: string };
}

interface OrderRow {
  id: string;
  patientId: string;
  totalAmount: Decimal | number | string;
  createdAt: Date;
  payments: (OrderPaymentLike & { paymentDate: Date })[];
}

interface PatientRow {
  id: string;
  firstName: string;
  lastName: string;
  dni: string;
  phone: string | null;
  accountBalance: Decimal | number | string;
}

export interface DebtSources {
  /** Órdenes de pago no canceladas, con todos sus pagos. */
  orders: readonly OrderRow[];
  /** Devuelto neto a saldo por orden (ver `getRefundedNetByOrder`). */
  refundedByOrder: ReadonlyMap<string, Decimal | number>;
  /** Paquetes de esas órdenes y paquetes sin orden de pago por cobrar. */
  packages: readonly PackageRow[];
  /** Sesiones no eliminadas de cada paquete, en citas no canceladas. */
  sessionsByPackage: ReadonlyMap<string, readonly DebtSession[]>;
  patients: readonly PatientRow[];
  /** Próxima cita vigente de cada paciente. */
  nextAppointments: ReadonlyMap<string, { id: string; scheduledDate: Date }>;
}

const money = (value: Decimal): number => value.toDecimalPlaces(2).toNumber();
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();

/** Días de clínica completos entre dos instantes (hoy = 0). */
export function clinicDaysBetween(from: Date, now: Date): number {
  const start = clinicDayStartUtc(clinicDateKey(from)).getTime();
  const end = clinicDayStartUtc(clinicDateKey(now)).getTime();
  return Math.max(0, Math.round((end - start) / DAY_MS));
}

/**
 * Arma la lista de pacientes que deben a partir de los datos ya leídos. Sin
 * orden propio: quien la use la ordena con `sortDebtors`.
 */
export function buildDebtors(sources: DebtSources, now: Date = new Date()): PatientDebt[] {
  const treatmentOf = (p: PackageRow): DebtTreatment => {
    const sessions = [...(sources.sessionsByPackage.get(p.id) ?? [])].sort((a, b) => a.date.getTime() - b.date.getTime());
    return {
      serviceInstanceId: p.id,
      serviceName: p.service.name,
      totalSessions: p.totalSessions,
      // Hechas = en citas atendidas, igual que `countAttendedSessions`.
      attendedSessions: sessions.filter((session) => session.status === 'attended').length,
      finalPrice: money(new Prisma.Decimal(p.finalPrice)),
      soldBy: fullName(p.createdBy),
      concluded: p.concludedAt !== null,
      sessions,
    };
  };

  const packagesByOrder = new Map<string, PackageRow[]>();
  for (const p of sources.packages) {
    if (!p.paymentOrderId) continue;
    const list = packagesByOrder.get(p.paymentOrderId) ?? [];
    list.push(p);
    packagesByOrder.set(p.paymentOrderId, list);
  }

  interface Draft {
    items: DebtItem[];
    lastPaymentAt: Date | null;
  }
  const drafts = new Map<string, Draft>();
  const draftOf = (patientId: string): Draft => {
    let draft = drafts.get(patientId);
    if (!draft) {
      draft = { items: [], lastPaymentAt: null };
      drafts.set(patientId, draft);
    }
    return draft;
  };

  for (const order of sources.orders) {
    const figures = orderBalance(order.totalAmount, order.payments, sources.refundedByOrder.get(order.id));
    if (figures.balance <= 0) continue;
    const draft = draftOf(order.patientId);
    draft.items.push({
      kind: 'payment_order',
      id: order.id,
      paymentOrderId: order.id,
      since: order.createdAt,
      total: money(new Prisma.Decimal(order.totalAmount)),
      // Una orden con devolución a saldo puede quedar con pagado neto negativo
      // en datos viejos: para la pantalla, lo pagado nunca baja de 0.
      paid: Math.max(0, figures.totalPaid),
      debt: figures.balance,
      treatments: (packagesByOrder.get(order.id) ?? []).map(treatmentOf),
    });
    for (const payment of order.payments) {
      if (payment.voidedAt !== null || payment.paymentType !== 'payment_order_payment') continue;
      if (!draft.lastPaymentAt || payment.paymentDate > draft.lastPaymentAt) draft.lastPaymentAt = payment.paymentDate;
    }
  }

  for (const p of sources.packages) {
    if (p.paymentOrderId) continue;
    const price = new Prisma.Decimal(p.finalPrice);
    if (price.lessThanOrEqualTo(0)) continue;
    draftOf(p.patientId).items.push({
      kind: 'unbilled',
      id: p.id,
      paymentOrderId: null,
      since: p.createdAt,
      total: money(price),
      paid: 0,
      debt: money(price),
      treatments: [treatmentOf(p)],
    });
  }

  const patients = new Map(sources.patients.map((p) => [p.id, p]));
  const result: PatientDebt[] = [];
  for (const [patientId, draft] of drafts) {
    const patient = patients.get(patientId);
    if (!patient) continue;
    const items = [...draft.items].sort((a, b) => a.since.getTime() - b.since.getTime());
    const sum = (pick: (item: DebtItem) => number) =>
      money(items.reduce((acc, item) => acc.plus(pick(item)), ZERO));
    const paid = sum((item) => item.paid);
    const oldestSince = items[0].since;
    const treatments = items.flatMap((item) => item.treatments);
    const past = treatments
      .flatMap((t) => t.sessions)
      .filter((session) => session.date.getTime() <= now.getTime())
      .sort((a, b) => b.date.getTime() - a.date.getTime())[0];
    result.push({
      patient: {
        id: patient.id,
        firstName: patient.firstName,
        lastName: patient.lastName,
        dni: patient.dni,
        phone: patient.phone,
      },
      situation: paid > 0 ? 'partial' : 'unpaid',
      debt: sum((item) => item.debt),
      total: sum((item) => item.total),
      paid,
      oldestSince,
      daysOwing: clinicDaysBetween(oldestSince, now),
      lastPaymentAt: draft.lastPaymentAt,
      attendedSessions: treatments.reduce((count, t) => count + t.attendedSessions, 0),
      totalSessions: treatments.reduce((count, t) => count + t.totalSessions, 0),
      lastAppointment: past ? { id: past.appointmentId, scheduledDate: past.date, status: past.status } : null,
      nextAppointment: sources.nextAppointments.get(patientId) ?? null,
      accountBalance: money(new Prisma.Decimal(patient.accountBalance)),
      soldBy: [...new Set(treatments.map((t) => t.soldBy))].sort(),
      items,
    });
  }
  return result;
}

export function summarizeDebtors(debtors: readonly PatientDebt[]): DebtSummary {
  const totals = { all: ZERO, unpaid: ZERO, partial: ZERO };
  const counts = { unpaid: 0, partial: 0 };
  for (const d of debtors) {
    totals.all = totals.all.plus(d.debt);
    totals[d.situation] = totals[d.situation].plus(d.debt);
    counts[d.situation] += 1;
  }
  return {
    totalDebt: money(totals.all),
    patients: debtors.length,
    unpaid: { patients: counts.unpaid, debt: money(totals.unpaid) },
    partial: { patients: counts.partial, debt: money(totals.partial) },
  };
}

// ─── Filtros y orden ────────────────────────────────────────────────────────

export interface DebtQuery {
  search?: string;
  situation?: DebtSituation;
  age?: DebtAgeBucket;
  sort: DebtSort;
  page: number;
  limit: number;
}

/** Minúsculas y sin tildes, para buscar «Garcia» y encontrar «García». */
const searchKey = (text: string): string =>
  text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export function ageBucketOf(daysOwing: number): DebtAgeBucket {
  if (daysOwing <= 30) return '0-30';
  if (daysOwing <= 60) return '31-60';
  if (daysOwing <= 90) return '61-90';
  return '90+';
}

export function filterDebtors(
  debtors: readonly PatientDebt[],
  query: Pick<DebtQuery, 'search' | 'situation' | 'age'>,
): PatientDebt[] {
  const words = query.search ? searchKey(query.search).split(' ').filter(Boolean) : [];
  return debtors.filter((d) => {
    if (query.situation && d.situation !== query.situation) return false;
    if (query.age && ageBucketOf(d.daysOwing) !== query.age) return false;
    if (words.length === 0) return true;
    const haystack = searchKey(`${d.patient.firstName} ${d.patient.lastName} ${d.patient.dni} ${d.patient.phone ?? ''}`);
    // Cada palabra debe aparecer; un teléfono se encuentra aunque esté guardado con espacios.
    const phoneDigits = (d.patient.phone ?? '').replace(/\D/g, '');
    return words.every((word) => haystack.includes(word) || (/^\d+$/.test(word) && phoneDigits.includes(word)));
  });
}

export function sortDebtors(debtors: readonly PatientDebt[], sort: DebtSort): PatientDebt[] {
  const byName = (a: PatientDebt, b: PatientDebt) =>
    fullName(a.patient).localeCompare(fullName(b.patient), 'es') || a.patient.id.localeCompare(b.patient.id);
  const compare: Record<DebtSort, (a: PatientDebt, b: PatientDebt) => number> = {
    debt: (a, b) => b.debt - a.debt,
    oldest: (a, b) => a.oldestSince.getTime() - b.oldestSince.getTime(),
    // Quien nunca pagó va primero; después, quien lleva más tiempo sin pagar.
    lastPayment: (a, b) => (a.lastPaymentAt?.getTime() ?? 0) - (b.lastPaymentAt?.getTime() ?? 0),
  };
  return [...debtors].sort((a, b) => compare[sort](a, b) || byName(a, b));
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  throw new AppError(`${label} no válido`, 400);
}

function positiveInt(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1) throw new AppError(`${label} no válido`, 400);
  return parsed;
}

export function parseDebtQuery(raw: Record<string, unknown>): DebtQuery {
  const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, 100) : '';
  return {
    search: search || undefined,
    situation: oneOf(raw.situation, DEBT_SITUATIONS, 'Situación'),
    age: oneOf(raw.age, DEBT_AGE_BUCKETS, 'Antigüedad'),
    sort: oneOf(raw.sort, DEBT_SORTS, 'Orden') ?? 'debt',
    page: positiveInt(raw.page, 1, 'Página'),
    limit: Math.min(positiveInt(raw.limit, DEBT_PAGE_DEFAULT, 'Límite'), DEBT_PAGE_MAX),
  };
}

// ─── Lectura de la base ─────────────────────────────────────────────────────

const PACKAGE_SELECT = {
  id: true,
  patientId: true,
  paymentOrderId: true,
  totalSessions: true,
  finalPrice: true,
  concludedAt: true,
  createdAt: true,
  service: { select: { name: true } },
  createdBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ServiceInstanceSelect;

/**
 * Lee todo lo que hace falta para la lista. Consultas una tras otra: sirve
 * también dentro de una transacción (una sola conexión).
 */
export async function loadDebtSources(db: Db, now: Date = new Date()): Promise<DebtSources> {
  const allOrders = await db.paymentOrder.findMany({
    where: { status: { not: 'cancelled' } },
    select: {
      id: true,
      patientId: true,
      totalAmount: true,
      createdAt: true,
      payments: { select: { amountPaid: true, paymentType: true, voidedAt: true, paymentDate: true } },
    },
  });

  // Devuelto neto a saldo de cada orden, en una sola consulta (sin lista de ids).
  const refundRows = await db.serviceInstanceAdjustment.groupBy({
    by: ['paymentOrderId'],
    where: { paymentOrderId: { not: null } },
    _sum: { balanceDelta: true },
  });
  const refundedByOrder = new Map<string, Decimal>();
  for (const row of refundRows) {
    if (row.paymentOrderId) refundedByOrder.set(row.paymentOrderId, row._sum.balanceDelta ?? ZERO);
  }

  // De aquí en adelante sólo importan las órdenes que todavía deben algo.
  const orders = allOrders.filter(
    (order) => orderBalance(order.totalAmount, order.payments, refundedByOrder.get(order.id)).balance > 0,
  );

  const orderPackages = orders.length === 0 ? [] : await db.serviceInstance.findMany({
    where: { paymentOrderId: { in: orders.map((o) => o.id) } },
    select: PACKAGE_SELECT,
  });
  const unbilled = await db.serviceInstance.findMany({
    where: { ...PENDING_BILLING, finalPrice: { gt: 0 } },
    select: PACKAGE_SELECT,
  });
  const packages = [...orderPackages, ...unbilled];

  // Las citas de cada tratamiento que se debe: cuándo fueron y si se atendieron.
  const sessionRows = packages.length === 0 ? [] : await db.session.findMany({
    where: {
      serviceInstanceId: { in: packages.map((p) => p.id) },
      deletedAt: null,
      appointment: { status: { not: 'cancelled' } },
    },
    select: {
      serviceInstanceId: true,
      sessionNumber: true,
      appointment: { select: { id: true, scheduledDate: true, status: true } },
    },
  });
  const sessionsByPackage = new Map<string, DebtSession[]>();
  for (const row of sessionRows) {
    const list = sessionsByPackage.get(row.serviceInstanceId) ?? [];
    list.push({
      sessionNumber: row.sessionNumber,
      appointmentId: row.appointment.id,
      date: row.appointment.scheduledDate,
      status: row.appointment.status,
    });
    sessionsByPackage.set(row.serviceInstanceId, list);
  }

  const patientIds = [...new Set([...orders.map((o) => o.patientId), ...unbilled.map((p) => p.patientId)])];
  const patients = patientIds.length === 0 ? [] : await db.patient.findMany({
    where: { id: { in: patientIds } },
    select: { id: true, firstName: true, lastName: true, dni: true, phone: true, accountBalance: true },
  });

  // Próxima cita vigente desde hoy (día de clínica): ahí se le puede cobrar.
  const upcoming = patientIds.length === 0 ? [] : await db.appointment.findMany({
    where: {
      patientId: { in: patientIds },
      status: { in: ['reserved', 'in_progress'] },
      scheduledDate: { gte: clinicDayStartUtc(clinicDateKey(now)) },
    },
    select: { id: true, patientId: true, scheduledDate: true },
    orderBy: { scheduledDate: 'asc' },
  });
  const nextAppointments = new Map<string, { id: string; scheduledDate: Date }>();
  for (const appointment of upcoming) {
    if (!nextAppointments.has(appointment.patientId)) {
      nextAppointments.set(appointment.patientId, { id: appointment.id, scheduledDate: appointment.scheduledDate });
    }
  }

  return { orders, refundedByOrder, packages, sessionsByPackage, patients, nextAppointments };
}

/** Todos los pacientes que deben, sin filtrar ni ordenar. */
export async function getDebtors(db: Db, now: Date = new Date()): Promise<PatientDebt[]> {
  return buildDebtors(await loadDebtSources(db, now), now);
}

export interface DebtListResult {
  data: PatientDebt[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
  /** De toda la clínica, sin importar los filtros. */
  summary: DebtSummary;
  /** De lo que cumple los filtros (todas las páginas). */
  filtered: { patients: number; debt: number };
}

export async function listDebts(db: Db, query: DebtQuery, now: Date = new Date()): Promise<DebtListResult> {
  const all = await getDebtors(db, now);
  const matching = sortDebtors(filterDebtors(all, query), query.sort);
  const totalPages = Math.max(1, Math.ceil(matching.length / query.limit));
  const page = Math.min(query.page, totalPages);
  return {
    data: matching.slice((page - 1) * query.limit, page * query.limit),
    total: matching.length,
    page,
    totalPages,
    limit: query.limit,
    summary: summarizeDebtors(all),
    filtered: { patients: matching.length, debt: summarizeDebtors(matching).totalDebt },
  };
}

/** La lista completa que cumple los filtros, para la descarga. */
export async function listDebtsForExport(
  db: Db,
  query: Pick<DebtQuery, 'search' | 'situation' | 'age' | 'sort'>,
  now: Date = new Date(),
): Promise<PatientDebt[]> {
  return sortDebtors(filterDebtors(await getDebtors(db, now), query), query.sort);
}
