import { PrismaClient } from '@prisma/client';
import { AnalyticsFilters, TrendData } from '../../../types/analytics.types';
import { IAnalyticsStrategy } from './IAnalyticsStrategy';
import { AppError } from '../../../middlewares/errorHandler';
import { clinicDaysToInstants, rollingPeriodKeys } from '../../clinicPeriod';
import { clinicDateKey } from '../../../utils/dateUtils';

/** Periodo de consulta: desde `gte` (incluido) hasta `lt` (sin incluir). */
export interface AnalyticsRange { gte: Date; lt: Date }

/** Mes (AAAA-MM) al que pertenece un instante en el calendario de la clínica. */
export const clinicMonthKey = (date: Date): string => clinicDateKey(date).slice(0, 7);


export abstract class BaseAnalyticsStrategy<T> implements IAnalyticsStrategy<T> {
  constructor(protected prisma: PrismaClient) {}

  // Template Method (puede ser sobreescrito)
  async execute(filters?: AnalyticsFilters): Promise<T> {
    this.validateFilters(filters);
    const dateRange = this.getDateRange(filters);
    const data = await this.fetchData(dateRange, filters);
    return this.transformData(data);
  }

  // Hook method (puede ser sobreescrito)
  protected async fetchData(
    _dateRange: AnalyticsRange,
    _filters?: AnalyticsFilters
  ): Promise<any> {
    // Default implementation - las clases hijas pueden sobrescribir
    return {};
  }

  // Hook method (puede ser sobreescrito)
  protected transformData(data: any): T {
    return data as T;
  }

  // Validación: el periodo personalizado llega como dos días de la clínica (AAAA-MM-DD)
  validateFilters(filters?: AnalyticsFilters): void {
    if (filters?.period === 'custom') {
      if (!filters.startDate || !filters.endDate) {
        throw new AppError('Elija la fecha de inicio y la fecha de fin', 400);
      }
      if (filters.startDate > filters.endDate) {
        throw new AppError('La fecha de inicio no puede ser posterior a la fecha de fin', 400);
      }
    }
  }

  /**
   * El periodo en días de la clínica (America/Lima), ambos incluidos, igual que
   * la pantalla Pagos: «hoy» es el día de la clínica, «semana» los últimos 7
   * días, «mes» un mes de calendario y «año» doce, todos terminando hoy.
   * Se consulta desde `gte` hasta antes de `lt` (inicio del día siguiente).
   */
  protected getDateRange(filters?: AnalyticsFilters, todayKey?: string): AnalyticsRange {
    if (filters?.period === 'custom') {
      return clinicDaysToInstants(filters.startDate!, filters.endDate!);
    }
    const { dateFrom, dateTo } = rollingPeriodKeys(filters?.period ?? 'month', todayKey);
    return clinicDaysToInstants(dateFrom, dateTo);
  }

  // Helper: convertir Decimal a number
  protected decimalToNumber(value: any): number {
    if (!value) return 0;
    return parseFloat(value.toString());
  }

  // Helper: calcular porcentaje
  protected formatPercentage(value: number, total: number): number {
    if (total === 0) return 0;
    return Math.round((value / total) * 100 * 100) / 100;
  }

  // Helper: agrupar por mes
  protected groupByMonth<T extends { createdAt?: Date; paymentDate?: Date }>(
    data: T[]
  ): TrendData[] {
    const grouped = new Map<string, number>();

    data.forEach(item => {
      const date = item.createdAt || item.paymentDate || new Date();
      const monthKey = clinicMonthKey(date);

      const current = grouped.get(monthKey) || 0;
      grouped.set(monthKey, current + 1);
    });

    return Array.from(grouped.entries())
      .map(([month, value]) => ({ month, value }))
      .sort((a, b) => a.month.localeCompare(b.month));
  }
}
