import { PaymentMethod, PaymentType, Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { clinicDayRange, clinicTodayKey, isValidDateString, shiftDateKey } from '../utils/dateUtils';
import { COLLECTED_PAYMENTS } from './collectedPayments';

/**
 * Lista de pagos de toda la clínica (pantalla Pagos, sólo administración) con
 * sus filtros y los totales de lo que cumple los filtros.
 *
 * Los totales separan el dinero que entró (efectivo, tarjeta, transferencia,
 * Yape, Plin) de lo pagado con saldo a favor: usar el saldo no es un ingreso,
 * ese dinero ya se contó el día que el paciente pagó la reserva o lo recargó.
 */

export const PAYMENT_PAGE_DEFAULT = 10;
export const PAYMENT_PAGE_MAX = 100;

/** Periodos hechos: siempre terminan hoy (día de la clínica). */
export const PAYMENT_PERIODS = ['today', 'week', 'month', '3months'] as const;
export type PaymentPeriod = typeof PAYMENT_PERIODS[number];

const METHODS: readonly string[] = Object.values(PaymentMethod);
const TYPES: readonly string[] = Object.values(PaymentType);
/** Orden fijo de los métodos, el mismo de la caja de hoy. */
const METHOD_ORDER = ['cash', 'yape', 'plin', 'transfer', 'card'];

export interface PaymentListFilters {
  page: number;
  limit: number;
  patientId: string | null;
  paymentOrderId: string | null;
  appointmentId: string | null;
  paymentType: PaymentType | null;
  paymentMethod: PaymentMethod | null;
  /** Nombre, apellido o DNI del paciente. */
  search: string | null;
  includeVoided: boolean;
  /** Días de la clínica (YYYY-MM-DD), ambos incluidos. null = sin límite. */
  dateFrom: string | null;
  dateTo: string | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

const positiveInt = (value: unknown, fallback: number): number => {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? parseInt(value, 10) : NaN;
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 1_000_000 ? parsed : fallback;
};

/** El mismo día N meses atrás; si ese mes no lo tiene (31 → 30), su último día. */
export function monthsBeforeKey(dateKey: string, months: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 - months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, lastDay))}`;
}

/** Primer y último día de un periodo hecho: 7 días, un mes o tres meses que terminan hoy. */
export function periodRange(period: PaymentPeriod, todayKey: string): { dateFrom: string; dateTo: string } {
  const dateFrom = period === 'today' ? todayKey
    : period === 'week' ? shiftDateKey(todayKey, -6)
      : shiftDateKey(monthsBeforeKey(todayKey, period === 'month' ? 1 : 3), 1);
  return { dateFrom, dateTo: todayKey };
}

export function parsePaymentListQuery(query: unknown, todayKey: string = clinicTodayKey()): PaymentListFilters {
  const raw = (query ?? {}) as Record<string, unknown>;

  const paymentType = text(raw.paymentType);
  if (paymentType !== null && !TYPES.includes(paymentType)) throw new AppError('Tipo de pago no válido', 400);
  const paymentMethod = text(raw.paymentMethod);
  if (paymentMethod !== null && !METHODS.includes(paymentMethod)) throw new AppError('Método de pago no válido', 400);

  const period = text(raw.period);
  let dateFrom = text(raw.dateFrom);
  let dateTo = text(raw.dateTo);
  if (period !== null) {
    if (!PAYMENT_PERIODS.includes(period as PaymentPeriod)) throw new AppError('Periodo no válido', 400);
    if (dateFrom !== null || dateTo !== null) throw new AppError('Elija un periodo o un rango de fechas, no ambos', 400);
    ({ dateFrom, dateTo } = periodRange(period as PaymentPeriod, todayKey));
  }
  for (const key of [dateFrom, dateTo]) {
    if (key !== null && !(/^\d{4}-\d{2}-\d{2}$/.test(key) && isValidDateString(key))) {
      throw new AppError('Fecha no válida (use AAAA-MM-DD)', 400);
    }
  }
  if (dateFrom !== null && dateTo !== null && dateFrom > dateTo) {
    throw new AppError('La fecha «desde» no puede ser posterior a la fecha «hasta»', 400);
  }

  return {
    page: positiveInt(raw.page, 1),
    limit: Math.min(positiveInt(raw.limit, PAYMENT_PAGE_DEFAULT), PAYMENT_PAGE_MAX),
    patientId: text(raw.patientId),
    paymentOrderId: text(raw.paymentOrderId),
    appointmentId: text(raw.appointmentId),
    paymentType: paymentType as PaymentType | null,
    paymentMethod: paymentMethod as PaymentMethod | null,
    search: text(raw.search)?.slice(0, 100) ?? null,
    includeVoided: raw.includeVoided === 'true',
    dateFrom,
    dateTo,
  };
}

type ListWhereFilters = Omit<PaymentListFilters, 'page' | 'limit' | 'includeVoided'>;

/** El filtro en forma de consulta (sin el de anulados, que se aplica aparte). */
export function paymentListWhere(filters: ListWhereFilters): Prisma.PaymentWhereInput {
  const where: Prisma.PaymentWhereInput = {};
  if (filters.patientId) where.patientId = filters.patientId;
  if (filters.paymentOrderId) where.paymentOrderId = filters.paymentOrderId;
  if (filters.appointmentId) where.appointmentId = filters.appointmentId;
  if (filters.paymentType) where.paymentType = filters.paymentType;
  if (filters.paymentMethod) where.paymentMethod = filters.paymentMethod;
  const range = clinicDayRange(filters.dateFrom ?? undefined, filters.dateTo ?? undefined);
  if (range && (range.gte || range.lt)) where.paymentDate = range;
  if (filters.search) {
    // Cada palabra debe aparecer en el nombre, el apellido o el DNI.
    where.AND = filters.search.split(/\s+/).map((word) => ({
      patient: {
        OR: [
          { firstName: { contains: word, mode: 'insensitive' as const } },
          { lastName: { contains: word, mode: 'insensitive' as const } },
          { dni: { contains: word } },
        ],
      },
    }));
  }
  return where;
}

export interface PaymentTotals {
  /** Dinero que entró: pagos no anulados que no se hicieron con saldo a favor. */
  collected: number;
  collectedCount: number;
  /** Pagado con saldo a favor: no es ingreso, es dinero que ya había entrado. */
  paidWithBalance: number;
  paidWithBalanceCount: number;
  /** Lo que entró, por método (nunca incluye saldo a favor). */
  byMethod: { method: string; amount: number; count: number }[];
  /**
   * El cuadre del periodo, sólo por fechas (sin paciente, método ni tipo):
   * lo cobrado por tratamientos, las ventas de productos (su propia tabla),
   * el dinero devuelto a pacientes y el neto = cobrado + productos − devuelto.
   */
  period: { collected: number; productSales: number; withdrawn: number; net: number };
}

const toNumber = (value: Prisma.Decimal | null | undefined): number => (value ? Math.round(Number(value) * 100) / 100 : 0);

export async function getPaymentTotals(db: PrismaClient, filters: ListWhereFilters): Promise<PaymentTotals> {
  const where = paymentListWhere(filters);
  const range = clinicDayRange(filters.dateFrom ?? undefined, filters.dateTo ?? undefined);
  const createdAt = range && (range.gte || range.lt) ? { createdAt: range } : {};

  const paymentDate = range && (range.gte || range.lt) ? { paymentDate: range } : {};

  const [byMethod, periodCollected, withdrawn, productSales] = await Promise.all([
    db.payment.groupBy({
      by: ['paymentMethod'],
      where: { ...where, voidedAt: null },
      _sum: { amountPaid: true },
      _count: true,
    }),
    db.payment.aggregate({ where: { ...COLLECTED_PAYMENTS, ...paymentDate }, _sum: { amountPaid: true } }),
    db.balanceWithdrawal.aggregate({ where: { ...createdAt, voidedAt: null }, _sum: { amount: true } }),
    db.productSale.aggregate({ where: { ...createdAt, voidedAt: null }, _sum: { total: true } }),
  ]);

  const excluded = (COLLECTED_PAYMENTS.paymentMethod as { not: PaymentMethod }).not;
  const balance = byMethod.find((row) => row.paymentMethod === excluded);
  const real = byMethod.filter((row) => row.paymentMethod !== excluded);
  const period = {
    collected: toNumber(periodCollected._sum.amountPaid),
    productSales: toNumber(productSales._sum.total),
    withdrawn: toNumber(withdrawn._sum.amount),
  };
  const rank = (method: string) => (METHOD_ORDER.includes(method) ? METHOD_ORDER.indexOf(method) : METHOD_ORDER.length);

  return {
    collected: Math.round(real.reduce((sum, row) => sum + toNumber(row._sum.amountPaid) * 100, 0)) / 100,
    collectedCount: real.reduce((sum, row) => sum + row._count, 0),
    paidWithBalance: toNumber(balance?._sum.amountPaid),
    paidWithBalanceCount: balance?._count ?? 0,
    byMethod: real
      .map((row) => ({ method: row.paymentMethod as string, amount: toNumber(row._sum.amountPaid), count: row._count }))
      .sort((a, b) => rank(a.method) - rank(b.method)),
    period: { ...period, net: Math.round((period.collected + period.productSales - period.withdrawn) * 100) / 100 },
  };
}
