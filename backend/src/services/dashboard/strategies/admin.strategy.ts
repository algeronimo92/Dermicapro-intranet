import { BaseDashboardStrategy, DateRange, PeriodKeys } from './base.strategy';
import {
  AdminDashboardData,
  DashboardFilters,
} from '../../../types/dashboard.types';
import { ActivityMetricsService } from '../activity.metrics';
import { CashBoxMetricsService } from '../cashBox.metrics';
import { Prisma, PrismaClient } from '@prisma/client';
import { COLLECTED_PAYMENTS, getPeriodCash } from '../../collectedPayments';
import { clinicDaysToInstants } from '../../clinicPeriod';
import { clinicDateKey, enumerateDateKeys } from '../../../utils/dateUtils';
import { EARNED_COMMISSION_STATUSES } from '../../commission.service';
type Decimal = Prisma.Decimal;

/**
 * Estrategia para el dashboard del Administrador
 * Proporciona vista global del negocio: ingresos, citas, ventas, comisiones
 */
export class AdminDashboardStrategy extends BaseDashboardStrategy {
  private activityMetrics: ActivityMetricsService;
  private cashBoxMetrics: CashBoxMetricsService;

  constructor(prisma: PrismaClient) {
    super(prisma);
    this.activityMetrics = new ActivityMetricsService(prisma);
    this.cashBoxMetrics = new CashBoxMetricsService(prisma);
  }

  async execute(
    _userId: string,
    filters?: DashboardFilters
  ): Promise<AdminDashboardData> {
    const periodKeys = this.getPeriodKeys(filters?.period);
    const dateRange = clinicDaysToInstants(periodKeys.dateFrom, periodKeys.dateTo);

    // Ejecutar todas las queries en paralelo para mejor performance
    const [financials, appointments, sales, commissions, patients, activity, cashToday] =
      await Promise.all([
        this.getFinancials(dateRange, periodKeys, filters?.period),
        this.getAppointments(dateRange),
        this.getSales(dateRange),
        this.getCommissions(dateRange),
        this.getPatients(dateRange, periodKeys, filters?.period),
        this.activityMetrics.getActivity(filters?.period),
        this.cashBoxMetrics.getToday(),
      ]);

    return {
      financials,
      appointments,
      sales,
      commissions,
      patients,
      activity,
      cashToday,
    };
  }

  /**
   * El dinero del período, con la misma definición que la pantalla Pagos
   * (`getPeriodCash`): lo cobrado por tratamientos, las ventas de productos, lo
   * devuelto a pacientes y el neto. Nada de totales de órdenes: una orden
   * dice lo que se facturó, no lo que entró.
   */
  private async getFinancials(dateRange: DateRange, periodKeys?: PeriodKeys, period?: string) {
    const previousKeys = this.getPreviousPeriodKeys(period);
    const [cash, previousCash, payments, rawPaymentsByMethod] = await Promise.all([
      getPeriodCash(this.prisma, dateRange),
      // El período anterior del mismo tamaño, para que la tendencia de
      // «Cobrado por tratamientos» compare períodos iguales.
      getPeriodCash(this.prisma, clinicDaysToInstants(previousKeys.dateFrom, previousKeys.dateTo)),
      // Cobrado por mes de la clínica, por fecha del pago (un pago corregido
      // conserva la fecha del original aunque se haya registrado después).
      this.prisma.payment.findMany({
        where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange },
        select: { paymentDate: true, amountPaid: true },
      }),
      this.prisma.payment.groupBy({
        by: ['paymentMethod'],
        _sum: { amountPaid: true },
        where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange },
      }),
    ]);

    return {
      ...cash,
      previousCollected: previousCash.collected,
      // Los días que se sumaron, para que el enlace a Pagos abra el mismo período.
      dateFrom: periodKeys?.dateFrom ?? clinicDateKey(dateRange.gte),
      dateTo: periodKeys?.dateTo ?? clinicDateKey(new Date(dateRange.lt.getTime() - 1)),
      monthlyRevenue: this.groupByMonth(
        payments.map((p) => ({ date: p.paymentDate, amount: p.amountPaid }))
      ),
      paymentsByMethod: rawPaymentsByMethod.map((p) => ({
        method: p.paymentMethod,
        amount: this.decimalToNumber(p._sum.amountPaid),
      })),
    };
  }

  /**
   * Obtiene estadísticas de citas: total, hoy, esta semana, por estado
   */
  private async getAppointments(dateRange: DateRange) {
    const today = this.getToday();
    const tomorrow = this.getTomorrow();
    const weekAgo = this.getDaysAgo(7);

    const [total, todayCount, weekCount, byStatus] = await Promise.all([
      // Total de citas en el período
      this.prisma.appointment.count({
        where: { createdAt: dateRange },
      }),

      // Citas programadas para hoy
      this.prisma.appointment.count({
        where: {
          scheduledDate: {
            gte: today,
            lt: tomorrow,
          },
        },
      }),

      // Citas de esta semana
      this.prisma.appointment.count({
        where: {
          scheduledDate: {
            gte: weekAgo,
            lte: new Date(),
          },
        },
      }),

      // Citas agrupadas por estado
      this.prisma.appointment.groupBy({
        by: ['status'],
        _count: true,
        where: {
          createdAt: dateRange,
        },
      }),
    ]);

    return {
      total,
      today: todayCount,
      thisWeek: weekCount,
      byStatus: byStatus.map((s) => ({
        status: s.status,
        count: s._count,
      })),
    };
  }

  /**
   * Obtiene estadísticas de ventas: órdenes totales, valor y top servicios
   */
  private async getSales(dateRange: DateRange) {
    const [totalOrders, topServices] = await Promise.all([
      // Aggregate de todas las órdenes
      this.prisma.serviceInstance.aggregate({
        _count: true,
        _sum: { finalPrice: true },
        where: {
          createdAt: dateRange,
        },
      }),

      // Top 5 servicios más vendidos
      this.prisma.serviceInstance.groupBy({
        by: ['serviceId'],
        _count: true,
        _sum: { finalPrice: true },
        where: {
          createdAt: dateRange,
        },
        orderBy: {
          _count: {
            serviceId: 'desc',
          },
        },
        take: 5,
      }),
    ]);

    // Obtener nombres de servicios
    const serviceIds = topServices.map((s) => s.serviceId);
    const services = await this.prisma.service.findMany({
      where: { id: { in: serviceIds } },
      select: { id: true, name: true },
    });

    return {
      totalOrders: totalOrders._count,
      totalOrdersValue: this.decimalToNumber(totalOrders._sum.finalPrice) || 0,
      topServices: topServices.map((s) => ({
        serviceId: s.serviceId,
        name:
          services.find((srv) => srv.id === s.serviceId)?.name || 'Desconocido',
        count: s._count,
        revenue: this.decimalToNumber(s._sum.finalPrice) || 0,
      })),
    };
  }

  /**
   * Obtiene estadísticas de comisiones: pendientes, aprobadas, pagadas y total
   */
  private async getCommissions(dateRange: DateRange) {
    const summary = await this.prisma.commission.groupBy({
      by: ['status'],
      _count: true,
      _sum: { commissionAmount: true },
      where: {
        createdAt: dateRange,
        // Las canceladas y rechazadas no suman al total.
        status: { in: [...EARNED_COMMISSION_STATUSES] },
      },
    });

    return {
      pending: summary.find((s) => s.status === 'pending')?._count || 0,
      approved: summary.find((s) => s.status === 'approved')?._count || 0,
      paid: summary.find((s) => s.status === 'paid')?._count || 0,
      totalAmount: summary.reduce(
        (sum, s) => sum + this.decimalToNumber(s._sum.commissionAmount),
        0
      ),
    };
  }

  /**
   * Obtiene estadísticas de nuevos pacientes: total y agrupados según el período
   * - today/week/month → agrupa por día (YYYY-MM-DD)
   * - year            → agrupa por mes (YYYY-MM)
   */
  private async getPatients(
    dateRange: DateRange,
    periodKeys: PeriodKeys,
    period?: string
  ) {
    const rows = await this.prisma.patient.findMany({
      where: { createdAt: dateRange },
      select: { createdAt: true },
    });

    const useMonthly = period === 'year';
    const granularity: 'day' | 'month' = useMonthly ? 'month' : 'day';
    const keyOf = (dayKey: string) => (useMonthly ? dayKey.slice(0, 7) : dayKey);

    // Todo el rango con ceros (en días de la clínica) para que el gráfico
    // muestre los huecos, y encima lo registrado.
    const filled = new Map<string, number>();
    for (const dayKey of enumerateDateKeys(periodKeys.dateFrom, periodKeys.dateTo)) {
      filled.set(keyOf(dayKey), 0);
    }
    for (const row of rows) {
      const key = keyOf(clinicDateKey(row.createdAt));
      filled.set(key, (filled.get(key) ?? 0) + 1);
    }

    const byPeriod = Array.from(filled.entries())
      .map(([p, count]) => ({ period: p, count }))
      .sort((a, b) => a.period.localeCompare(b.period));

    return { total: rows.length, byPeriod, granularity };
  }

  /**
   * Helper: Convierte Decimal de Prisma a number de forma segura
   */
  private decimalToNumber(value: Decimal | null | undefined): number {
    if (!value) return 0;
    return parseFloat(value.toString());
  }
}
