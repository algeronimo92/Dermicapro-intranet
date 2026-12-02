import { Prisma, PrismaClient } from '@prisma/client';
import { CashBoxDay } from '../../types/dashboard.types';
import { clinicDayStartUtc, clinicTodayKey, shiftDateKey } from '../../utils/dateUtils';
import { COLLECTED_PAYMENTS } from '../collectedPayments';
import { CORRECTION_REASON_PREFIX } from '../payments.service';

type Decimal = Prisma.Decimal;

const toNumber = (value: Decimal | null | undefined): number => (value ? parseFloat(value.toString()) : 0);
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Orden fijo de los métodos, para que la tabla no baile de un día a otro. */
const METHOD_ORDER = ['cash', 'yape', 'plin', 'transfer', 'card'];

/**
 * La caja de hoy (día de la clínica): lo cobrado, lo entregado a pacientes
 * contra su saldo a favor y el neto.
 *
 * Son tres cifras a propósito: restar los retiros en silencio escondería el
 * movimiento y nadie podría cuadrar la caja. Por método se muestran lo cobrado
 * y lo retirado en columnas separadas, sin restar: un cobro con tarjeta que se
 * devuelve en efectivo dejaría el efectivo «en negativo».
 *
 * Como el retiro ya no pasa por administración (lo registra también el
 * personal médico), el control es posterior: aquí se listan todos los de hoy
 * con su autor.
 *
 * Los pagos anulados hoy también se listan, con quién y por qué: una
 * anulación de un pago de otro día cambia una caja que ya se había cerrado.
 */
export class CashBoxMetricsService {
  constructor(private prisma: PrismaClient) {}

  async getToday(): Promise<CashBoxDay> {
    const todayKey = clinicTodayKey();
    const range = { gte: clinicDayStartUtc(todayKey), lt: clinicDayStartUtc(shiftDateKey(todayKey, 1)) };

    const [collectedByMethod, withdrawals, voidedPayments] = await Promise.all([
      this.prisma.payment.groupBy({
        by: ['paymentMethod'],
        where: { ...COLLECTED_PAYMENTS, paymentDate: range },
        _sum: { amountPaid: true },
      }),
      // Los anulados de hoy también se listan (tachados): que un retiro se haya
      // anulado es justo lo que administración quiere ver.
      this.prisma.balanceWithdrawal.findMany({
        where: { createdAt: range },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, amount: true, method: true, note: true, createdAt: true, voidedAt: true,
          patient: { select: { id: true, firstName: true, lastName: true } },
          createdBy: { select: { firstName: true, lastName: true } },
        },
      }),
      // Pagos anulados hoy, sean de hoy o de un día anterior. Los hechos con
      // saldo a favor no movieron dinero de la caja: no van.
      this.prisma.payment.findMany({
        where: { voidedAt: range, paymentMethod: { not: 'account_credit' } },
        orderBy: { voidedAt: 'desc' },
        select: {
          id: true, amountPaid: true, paymentMethod: true, paymentDate: true, voidedAt: true, voidReason: true,
          patient: { select: { id: true, firstName: true, lastName: true } },
          voidedBy: { select: { firstName: true, lastName: true } },
        },
      }),
    ]);

    const byMethod = new Map<string, { collected: number; withdrawn: number }>();
    const entry = (method: string) => {
      if (!byMethod.has(method)) byMethod.set(method, { collected: 0, withdrawn: 0 });
      return byMethod.get(method)!;
    };
    for (const row of collectedByMethod) {
      entry(row.paymentMethod).collected += toNumber(row._sum.amountPaid);
    }
    // Un retiro anulado no salió de la caja: se lista, pero no suma.
    for (const withdrawal of withdrawals.filter((w) => w.voidedAt === null)) {
      entry(withdrawal.method).withdrawn += toNumber(withdrawal.amount);
    }

    const collected = [...byMethod.values()].reduce((sum, m) => sum + m.collected, 0);
    const withdrawn = [...byMethod.values()].reduce((sum, m) => sum + m.withdrawn, 0);
    const rank = (method: string) => (METHOD_ORDER.includes(method) ? METHOD_ORDER.indexOf(method) : METHOD_ORDER.length);

    return {
      date: todayKey,
      collected: round2(collected),
      withdrawn: round2(withdrawn),
      net: round2(collected - withdrawn),
      byMethod: [...byMethod.entries()]
        .sort(([a], [b]) => rank(a) - rank(b))
        .map(([method, amounts]) => ({ method, collected: round2(amounts.collected), withdrawn: round2(amounts.withdrawn) })),
      withdrawals: withdrawals.map((w) => ({
        id: w.id,
        createdAt: w.createdAt,
        amount: round2(toNumber(w.amount)),
        method: w.method,
        note: w.note,
        voided: w.voidedAt !== null,
        patientId: w.patient.id,
        patientName: `${w.patient.firstName} ${w.patient.lastName}`,
        createdByName: `${w.createdBy.firstName} ${w.createdBy.lastName}`,
      })),
      // Sólo informa: un pago anulado ya no está en «cobrado» (COLLECTED_PAYMENTS).
      voidedPayments: voidedPayments.map((p) => ({
        id: p.id,
        voidedAt: p.voidedAt!,
        paymentDate: p.paymentDate,
        amount: round2(toNumber(p.amountPaid)),
        method: p.paymentMethod,
        reason: p.voidReason,
        isCorrection: p.voidReason?.startsWith(CORRECTION_REASON_PREFIX) ?? false,
        patientId: p.patient.id,
        patientName: `${p.patient.firstName} ${p.patient.lastName}`,
        voidedByName: p.voidedBy ? `${p.voidedBy.firstName} ${p.voidedBy.lastName}` : null,
        fromEarlierDay: p.paymentDate < range.gte,
      })),
    };
  }
}
