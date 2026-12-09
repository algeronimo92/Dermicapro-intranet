import { PaymentMethod, PaymentType, Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { clinicDayRange, clinicTodayKey } from '../utils/dateUtils';
import { parseClinicPeriodQuery } from './clinicPeriod';
import { COLLECTED_PAYMENTS, getPeriodCash, type PeriodCash } from './collectedPayments';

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

export function parsePaymentListQuery(query: unknown, todayKey: string = clinicTodayKey()): PaymentListFilters {
  const raw = (query ?? {}) as Record<string, unknown>;
  // Un filtro repetido (?patientId=a&patientId=b llega como lista) no se ignora: se rechaza.
  for (const key of ['patientId', 'paymentOrderId', 'appointmentId', 'paymentType', 'paymentMethod', 'search']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') throw new AppError('Filtro no válido', 400);
  }

  const paymentType = text(raw.paymentType);
  if (paymentType !== null && !TYPES.includes(paymentType)) throw new AppError('Tipo de pago no válido', 400);
  const paymentMethod = text(raw.paymentMethod);
  if (paymentMethod !== null && !METHODS.includes(paymentMethod)) throw new AppError('Método de pago no válido', 400);

  const { dateFrom, dateTo } = parseClinicPeriodQuery(raw, todayKey);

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
  period: PeriodCash;
}

const toNumber = (value: Prisma.Decimal | null | undefined): number => (value ? Math.round(Number(value) * 100) / 100 : 0);

export async function getPaymentTotals(db: PrismaClient, filters: ListWhereFilters): Promise<PaymentTotals> {
  const where = paymentListWhere(filters);
  const range = clinicDayRange(filters.dateFrom ?? undefined, filters.dateTo ?? undefined) ?? {};

  const [byMethod, period] = await Promise.all([
    db.payment.groupBy({
      by: ['paymentMethod'],
      where: { ...where, voidedAt: null },
      _sum: { amountPaid: true },
      _count: true,
    }),
    getPeriodCash(db, range),
  ]);

  const excluded = (COLLECTED_PAYMENTS.paymentMethod as { not: PaymentMethod }).not;
  const balance = byMethod.find((row) => row.paymentMethod === excluded);
  const real = byMethod.filter((row) => row.paymentMethod !== excluded);
  const rank = (method: string) => (METHOD_ORDER.includes(method) ? METHOD_ORDER.indexOf(method) : METHOD_ORDER.length);

  return {
    collected: Math.round(real.reduce((sum, row) => sum + toNumber(row._sum.amountPaid) * 100, 0)) / 100,
    collectedCount: real.reduce((sum, row) => sum + row._count, 0),
    paidWithBalance: toNumber(balance?._sum.amountPaid),
    paidWithBalanceCount: balance?._count ?? 0,
    byMethod: real
      .map((row) => ({ method: row.paymentMethod as string, amount: toNumber(row._sum.amountPaid), count: row._count }))
      .sort((a, b) => rank(a.method) - rank(b.method)),
    period,
  };
}
