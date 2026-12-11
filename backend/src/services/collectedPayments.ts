import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Filtro de los pagos que representan dinero que realmente entró a la clínica.
 * Úsalo en todo lo que sume pagos como ingreso ("Cobrado", ingresos por método,
 * tendencias, flujo de caja).
 *
 * - Los pagos anulados no cuentan.
 * - Los pagos con saldo a favor (`account_credit`) tampoco: ese dinero ya se
 *   contó cuando el paciente pagó la reserva o recargó saldo con efectivo, Yape,
 *   etc. Sumarlos otra vez al usar el saldo lo duplicaría.
 */
export const COLLECTED_PAYMENTS: Prisma.PaymentWhereInput = {
  voidedAt: null,
  paymentMethod: { not: 'account_credit' },
};

/** Un periodo en instantes: desde `gte` (incluido) hasta `lt` (sin incluir). Vacío = todo el historial. */
export interface InstantRange { gte?: Date; lt?: Date }

/**
 * El cuadre de un periodo, igual en todas las pantallas (Pagos, tablero,
 * analíticas): lo cobrado por tratamientos, las ventas de productos (su propia
 * tabla), el dinero devuelto a pacientes y el neto = cobrado + productos −
 * devuelto. Los pagos van por su fecha de pago; productos y retiros, por el
 * momento en que se registraron. Nada anulado suma.
 */
export interface PeriodCash { collected: number; productSales: number; withdrawn: number; net: number }

const round2 = (value: number): number => Math.round(value * 100) / 100;
const amount = (value: Prisma.Decimal | null | undefined): number => (value ? round2(Number(value)) : 0);

export async function getPeriodCash(
  db: Pick<PrismaClient, 'payment' | 'balanceWithdrawal' | 'productSale'>,
  range: InstantRange = {},
): Promise<PeriodCash> {
  const bounded = range.gte !== undefined || range.lt !== undefined;
  const [payments, withdrawals, products] = await Promise.all([
    db.payment.aggregate({ where: { ...COLLECTED_PAYMENTS, ...(bounded ? { paymentDate: range } : {}) }, _sum: { amountPaid: true } }),
    db.balanceWithdrawal.aggregate({ where: { voidedAt: null, ...(bounded ? { createdAt: range } : {}) }, _sum: { amount: true } }),
    db.productSale.aggregate({ where: { voidedAt: null, ...(bounded ? { createdAt: range } : {}) }, _sum: { total: true } }),
  ]);
  const collected = amount(payments._sum.amountPaid);
  const productSales = amount(products._sum.total);
  const withdrawn = amount(withdrawals._sum.amount);
  return { collected, productSales, withdrawn, net: round2(collected + productSales - withdrawn) };
}
