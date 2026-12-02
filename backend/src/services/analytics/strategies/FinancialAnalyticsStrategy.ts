import { PrismaClient } from '@prisma/client';
import { BaseAnalyticsStrategy } from './BaseAnalyticsStrategy';
import { FinancialAnalyticsData, AnalyticsFilters } from '../../../types/analytics.types';
import { COLLECTED_PAYMENTS } from '../../collectedPayments';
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
    dateRange: { gte: Date; lte: Date },
    _filters?: AnalyticsFilters
  ): Promise<any> {
    const [revenue, cashFlow, accountsReceivable] = await Promise.all([
      this.getRevenue(dateRange),
      this.getCashFlow(dateRange),
      this.getAccountsReceivable()
    ]);

    return { revenue, cashFlow, accountsReceivable };
  }

  // ==================== REVENUE ====================
  private async getRevenue(dateRange: { gte: Date; lte: Date }) {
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
      const monthKey = `${payment.paymentDate.getFullYear()}-${String(
        payment.paymentDate.getMonth() + 1
      ).padStart(2, '0')}`;
      const current = grouped.get(monthKey) || 0;
      grouped.set(monthKey, current + this.decimalToNumber(payment.amountPaid));
    });

    const trend = Array.from(grouped.entries())
      .map(([month, value]) => ({ month, value }))
      .sort((a, b) => a.month.localeCompare(b.month));

    // Average ticket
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
  private async getCashFlow(dateRange: { gte: Date; lte: Date }) {
    const payments = await this.prisma.payment.findMany({
      where: { ...COLLECTED_PAYMENTS, paymentDate: dateRange },
      select: { paymentDate: true, amountPaid: true },
      orderBy: { paymentDate: 'asc' }
    });

    // Group by day
    const grouped = new Map<string, number>();
    payments.forEach((payment) => {
      const dateKey = payment.paymentDate.toISOString().split('T')[0];
      const current = grouped.get(dateKey) || 0;
      grouped.set(dateKey, current + this.decimalToNumber(payment.amountPaid));
    });

    const daily = Array.from(grouped.entries())
      .map(([date, amount]) => ({ date, amount }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Projected revenue (from scheduled appointments)
    const futureAppointments = await this.prisma.appointment.findMany({
      where: {
        scheduledDate: { gte: new Date() },
        status: 'reserved'
      },
      include: {
        appointmentServices: {
          include: {
            serviceInstance: { select: { finalPrice: true } }
          }
        }
      }
    });

    const projected = futureAppointments.reduce((sum, apt) => {
      return sum + apt.appointmentServices.reduce((s, as) => {
        return s + (as.serviceInstance ? this.decimalToNumber(as.serviceInstance.finalPrice) : 0);
      }, 0);
    }, 0);

    return { daily, projected };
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
