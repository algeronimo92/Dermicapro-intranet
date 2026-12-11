import { PrismaClient } from '@prisma/client';
import { FinancialAnalyticsData, AnalyticsFilters } from '../../../types/analytics.types';
import { AnalyticsRange, BaseAnalyticsStrategy, clinicMonthKey } from './BaseAnalyticsStrategy';
import { COLLECTED_PAYMENTS, getPeriodCash } from '../../collectedPayments';
import { clinicDateKey } from '../../../utils/dateUtils';
import {
  DEBT_AGE_BUCKETS,
  ageBucketOf,
  clinicDaysBetween,
  getDebtors,
  sortDebtors,
  summarizeDebtors,
  type DebtAgeBucket,
} from '../../debts.service';

const AGING_LABELS: Record<DebtAgeBucket, string> = {
  '0-30': '0-30 días',
  '31-60': '31-60 días',
  '61-90': '61-90 días',
  '90+': '90+ días',
};

export class FinancialAnalyticsStrategy extends BaseAnalyticsStrategy<FinancialAnalyticsData> {
  constructor(prisma: PrismaClient) {
    super(prisma);
  }

  protected async fetchData(
    dateRange: AnalyticsRange,
    _filters?: AnalyticsFilters
  ): Promise<any> {
    const [revenue, cashFlow, accountsReceivable, periodCash] = await Promise.all([
      this.getRevenue(dateRange),
      this.getCashFlow(dateRange),
      this.getAccountsReceivable(),
      // El cuadre del periodo, la misma función que usa la pantalla Pagos.
      getPeriodCash(this.prisma, dateRange),
    ]);

    return {
      // «Cobrado por tratamientos» sale del mismo cuadre: no hay dos sumas que puedan diferir.
      revenue: { ...revenue, total: periodCash.collected },
      cashFlow,
      accountsReceivable,
      periodCash,
      range: {
        dateFrom: clinicDateKey(dateRange.gte),
        dateTo: clinicDateKey(new Date(dateRange.lt.getTime() - 1)),
      },
    };
  }

  // ==================== REVENUE ====================
  private async getRevenue(dateRange: AnalyticsRange) {
    // Total revenue
    const totalResult = await this.prisma.payment.aggregate({
      _sum: { amountPaid: true },
      where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange }
    });

    // By payment method
    const byMethodGrouped = await this.prisma.payment.groupBy({
      by: ['paymentMethod'],
      _sum: { amountPaid: true },
      _count: true,
      where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange }
    });

    const totalRevenue = this.decimalToNumber(totalResult._sum.amountPaid);

    const byPaymentMethod = byMethodGrouped.map((item) => ({
      method: item.paymentMethod,
      amount: this.decimalToNumber(item._sum.amountPaid),
      count: item._count,
      percentage: this.formatPercentage(
        this.decimalToNumber(item._sum.amountPaid),
        totalRevenue
      )
    }));

    // Trend
    const payments = await this.prisma.payment.findMany({
      where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange },
      select: { paymentDate: true, amountPaid: true }
    });

    const grouped = new Map<string, number>();
    payments.forEach((payment) => {
      // Mes del calendario de la clínica, no el del servidor (UTC).
      const monthKey = clinicMonthKey(payment.paymentDate);
      const current = grouped.get(monthKey) || 0;
      grouped.set(monthKey, current + this.decimalToNumber(payment.amountPaid));
    });

    const trend = Array.from(grouped.entries())
      .map(([month, value]) => ({ month, value }))
      .sort((a, b) => a.month.localeCompare(b.month));

    // Precio promedio de los paquetes vendidos en el periodo (valor vendido, no cobrado)
    const orders = await this.prisma.serviceInstance.findMany({
      where: { createdAt: dateRange },
      select: { finalPrice: true }
    });

    const averageTicket = orders.length > 0
      ? orders.reduce((sum, o) => sum + this.decimalToNumber(o.finalPrice), 0) / orders.length
      : 0;

    return {
      total: totalRevenue,
      byPaymentMethod,
      trend,
      averageTicket
    };
  }

  // ==================== CASH FLOW ====================
  private async getCashFlow(dateRange: AnalyticsRange) {
    const payments = await this.prisma.payment.findMany({
      where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange },
      select: { paymentDate: true, amountPaid: true },
      orderBy: { paymentDate: 'asc' }
    });

    // Group by day
    const grouped = new Map<string, number>();
    payments.forEach((payment) => {
      // Día de la clínica: un pago de las 8 p. m. en Lima ya es el día siguiente en UTC.
      const dateKey = clinicDateKey(payment.paymentDate);
      const current = grouped.get(dateKey) || 0;
      grouped.set(dateKey, current + this.decimalToNumber(payment.amountPaid));
    });

    const daily = Array.from(grouped.entries())
      .map(([date, amount]) => ({ date, amount }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Valor de los tratamientos con cita futura: cada paquete vendido se cuenta
    // una sola vez aunque tenga varias citas agendadas (antes un paquete de 6
    // sesiones con 3 citas futuras sumaba su precio 3 veces). Es una foto de
    // hoy en adelante, no depende del periodo elegido.
    const futurePackages = await this.prisma.serviceInstance.findMany({
      where: {
        appointmentServices: {
          some: {
            deletedAt: null,
            appointment: { status: 'reserved', scheduledDate: { gte: new Date() } },
          },
        },
      },
      select: { id: true, finalPrice: true },
    });
    const futureAppointmentsValue = Math.round(
      futurePackages.reduce((sum, pkg) => sum + this.decimalToNumber(pkg.finalPrice), 0) * 100,
    ) / 100;

    return { daily, futureAppointmentsValue, futureAppointmentsTreatments: futurePackages.length };
  }

  // ==================== ACCOUNTS RECEIVABLE ====================
  private async getAccountsReceivable() {
    // La misma cuenta que el módulo Deudas: lo que falta de cada orden de pago
    // más los paquetes sin orden de pago que todavía hay que cobrar.
    const now = new Date();
    const debtors = await getDebtors(this.prisma, now);
    const total = summarizeDebtors(debtors).totalDebt;

    // Antigüedad de cada deuda (orden de pago o paquete sin orden), en días de clínica.
    const aging = DEBT_AGE_BUCKETS.map((bucket) => ({ bucket, range: AGING_LABELS[bucket], amount: 0, count: 0 }));
    for (const debtor of debtors) {
      for (const item of debtor.items) {
        const slot = aging.find((a) => a.bucket === ageBucketOf(clinicDaysBetween(item.since, now)))!;
        slot.amount += item.debt;
        slot.count++;
      }
    }

    const topDebtors = sortDebtors(debtors, 'debt')
      .slice(0, 10)
      .map((d) => ({
        patientId: d.patient.id,
        patientName: `${d.patient.firstName} ${d.patient.lastName}`,
        amount: d.debt,
      }));

    return {
      total,
      aging: aging.map(({ range, amount, count }) => ({ range, amount: Math.round(amount * 100) / 100, count })),
      topDebtors,
    };
  }
}
