import { AppError } from '../middlewares/errorHandler';
import { clinicDayRange, clinicTodayKey, isValidDateString, shiftDateKey } from '../utils/dateUtils';

/**
 * El periodo que piden las pantallas de dinero (Pagos, dinero devuelto): uno
 * hecho que termina hoy, o dos fechas. Siempre en días de la clínica, ambos
 * incluidos, para que todas las pantallas corten el día en el mismo sitio.
 */

/** Periodos hechos: siempre terminan hoy (día de la clínica). */
export const PAYMENT_PERIODS = ['today', 'week', 'month', '3months'] as const;
export type PaymentPeriod = typeof PAYMENT_PERIODS[number];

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

export interface ClinicPeriod {
  /** Días de la clínica (YYYY-MM-DD), ambos incluidos. null = sin límite. */
  dateFrom: string | null;
  dateTo: string | null;
}

/** Lee `period` o `dateFrom`/`dateTo` de una consulta. Lo que no se entiende es 400. */
export function parseClinicPeriodQuery(query: unknown, todayKey: string = clinicTodayKey()): ClinicPeriod {
  const raw = (query ?? {}) as Record<string, unknown>;
  const read = (key: string): string | null => {
    const value = raw[key];
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string') throw new AppError('Filtro no válido', 400);
    return value.trim() || null;
  };
  const period = read('period');
  let dateFrom = read('dateFrom');
  let dateTo = read('dateTo');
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
  return { dateFrom, dateTo };
}

/**
 * Los periodos del tablero y las analíticas (hoy, semana, mes, año) en días de
 * la clínica que terminan hoy: «semana» son 7 días, «mes» un mes de calendario
 * y «año» doce, los mismos cortes que usa Pagos.
 */
export type RollingPeriod = 'today' | 'week' | 'month' | 'year';

export function rollingPeriodKeys(period: RollingPeriod, todayKey: string = clinicTodayKey()): { dateFrom: string; dateTo: string } {
  if (period === 'year') return { dateFrom: shiftDateKey(monthsBeforeKey(todayKey, 12), 1), dateTo: todayKey };
  return periodRange(period, todayKey);
}

/** Dos días de la clínica (ambos incluidos) como instantes: desde `gte` hasta antes de `lt`. */
export function clinicDaysToInstants(dateFrom: string, dateTo: string): { gte: Date; lt: Date } {
  const range = clinicDayRange(dateFrom, dateTo);
  if (!range?.gte || !range.lt) throw new AppError('Fecha no válida (use AAAA-MM-DD)', 400);
  return { gte: range.gte, lt: range.lt };
}
