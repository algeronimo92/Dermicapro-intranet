import { PrismaClient } from '@prisma/client';
import { DashboardData, DashboardFilters } from '../../../types/dashboard.types';
import { clinicDaysToInstants, monthsBeforeKey, rollingPeriodKeys, RollingPeriod } from '../../clinicPeriod';
import { clinicDateKey, clinicDayStartUtc, clinicTodayKey, shiftDateKey } from '../../../utils/dateUtils';

/** Un período en instantes: desde `gte` (incluido) hasta `lt` (sin incluir). */
export interface DateRange { gte: Date; lt: Date }
/** Primer y último día de la clínica (YYYY-MM-DD) de un período, ambos incluidos. */
export interface PeriodKeys { dateFrom: string; dateTo: string }

/**
 * Interface que define el contrato para todas las estrategias de dashboard
 * Strategy Pattern: Cada rol implementa su propia estrategia
 */
export interface DashboardStrategy {
  execute(userId: string, filters?: DashboardFilters): Promise<DashboardData>;
}

/**
 * Clase base abstracta que proporciona helpers comunes para todas las estrategias
 */
export abstract class BaseDashboardStrategy implements DashboardStrategy {
  constructor(protected prisma: PrismaClient) {}

  /**
   * Método abstracto que cada estrategia debe implementar
   */
  abstract execute(
    userId: string,
    filters?: DashboardFilters
  ): Promise<DashboardData>;

  /**
   * Los días de la clínica (ambos incluidos) que cubre el período elegido:
   * los mismos cortes que Pagos. Sin período = último mes.
   */
  protected getPeriodKeys(period?: string): PeriodKeys {
    const known: RollingPeriod[] = ['today', 'week', 'month', 'year'];
    return rollingPeriodKeys(known.includes(period as RollingPeriod) ? (period as RollingPeriod) : 'month');
  }

  /**
   * El período del mismo tamaño que termina justo antes del elegido: ayer, los
   * 7 días anteriores, el mes de calendario anterior o los doce meses anteriores.
   * Sirve para comparar períodos iguales (nunca dos meses a medias).
   */
  protected getPreviousPeriodKeys(period?: string): PeriodKeys {
    const dateTo = shiftDateKey(this.getPeriodKeys(period).dateFrom, -1);
    const dateFrom = period === 'today' ? dateTo
      : period === 'week' ? shiftDateKey(dateTo, -6)
        : shiftDateKey(monthsBeforeKey(dateTo, period === 'year' ? 12 : 1), 1);
    return { dateFrom, dateTo };
  }

  /** El período como instantes: desde `gte` (incluido) hasta `lt` (sin incluir). */
  protected getDateRange(period?: string): DateRange {
    const { dateFrom, dateTo } = this.getPeriodKeys(period);
    return clinicDaysToInstants(dateFrom, dateTo);
  }

  /**
   * Suma importes por mes de la clínica ('YYYY-MM'): un movimiento de la noche
   * del último día del mes pertenece a ese mes, no al siguiente.
   */
  protected groupByMonth(
    rows: Array<{ date: Date; amount: unknown }>
  ): Array<{ month: string; amount: number }> {
    const grouped = new Map<string, number>();
    for (const row of rows) {
      const month = clinicDateKey(row.date).slice(0, 7);
      grouped.set(month, (grouped.get(month) || 0) + Number(row.amount ?? 0));
    }
    return Array.from(grouped.entries())
      .map(([month, amount]) => ({ month, amount: Math.round(amount * 100) / 100 }))
      .sort((a, b) => a.month.localeCompare(b.month));
  }

  /** Inicio del día de hoy en la clínica. */
  protected getToday(): Date {
    return clinicDayStartUtc(clinicTodayKey());
  }

  /** Inicio del día de mañana en la clínica (fin exclusivo de hoy). */
  protected getTomorrow(): Date {
    return clinicDayStartUtc(shiftDateKey(clinicTodayKey(), 1));
  }

  /** Inicio del día de la clínica de hace N días. */
  protected getDaysAgo(days: number): Date {
    return clinicDayStartUtc(shiftDateKey(clinicTodayKey(), -days));
  }
}
