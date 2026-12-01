import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

/**
 * Cuánto se pagó de una orden de pago y en qué estado queda: una sola
 * definición para todo el sistema.
 *
 * Antes cada pantalla y cada operación hacía su propia cuenta (cuatro versiones
 * del recálculo y varias lecturas que sumaban también los pagos anulados), y se
 * contradecían. Todo lo que necesite "pagado", "saldo pendiente" o el estado de
 * una orden pasa por aquí.
 */

type Decimal = Prisma.Decimal;
/** Cliente de Prisma o transacción: las lecturas sirven con cualquiera. */
type Db = Pick<Prisma.TransactionClient, 'payment' | 'serviceInstanceAdjustment'>;

const ZERO = new Prisma.Decimal(0);

export type DerivedOrderStatus = 'pending' | 'partial' | 'paid';

/**
 * Los pagos que cuentan como "pagado" de una orden: los de tipo pago de orden
 * que no están anulados. Incluye los hechos con saldo a favor (fue dinero del
 * paciente); un abono de saldo o una reserva nunca pagan una orden.
 */
export const ORDER_PAYMENTS = {
  paymentType: 'payment_order_payment',
  voidedAt: null,
} as const satisfies Prisma.PaymentWhereInput;

/** Lo mínimo de un pago para saber si cuenta. Ambos campos son obligatorios a propósito. */
export interface OrderPaymentLike {
  amountPaid: Decimal | number | string;
  paymentType: string;
  voidedAt: Date | string | null;
}

/** Suma de los pagos de una lista que cuentan como pagado de la orden. */
export function sumOrderPayments(payments: readonly OrderPaymentLike[]): Decimal {
  return payments
    .filter((p) => p.voidedAt === null && p.paymentType === ORDER_PAYMENTS.paymentType)
    .reduce((sum, p) => sum.plus(p.amountPaid), ZERO);
}

/** Estado que corresponde a una orden no cancelada. Con total 0 no se debe nada: pagada. */
export function deriveOrderStatus(total: Decimal | number, paidNet: Decimal | number): DerivedOrderStatus {
  const paid = new Prisma.Decimal(paidNet);
  if (paid.greaterThanOrEqualTo(total)) return 'paid';
  return paid.greaterThan(0) ? 'partial' : 'pending';
}

export interface OrderBalance {
  /** Pagado neto: pagos de orden no anulados menos lo ya devuelto a saldo. */
  totalPaid: number;
  /** Lo que esta orden ya devolvió a saldo a favor (neto). */
  refundedNet: number;
  /** Lo que falta pagar; nunca negativo. */
  balance: number;
  /** Lo pagado por encima del total, si lo hay. */
  overpaid: number;
}

/**
 * Las cifras de una orden para mostrar, a partir de sus pagos ya cargados.
 * `balance` nunca es negativo: una orden pagada de más no le resta deuda a otra.
 */
export function orderBalance(
  totalAmount: Decimal | number | string,
  payments: readonly OrderPaymentLike[],
  refundedNet: Decimal | number = 0,
): OrderBalance {
  const total = new Prisma.Decimal(totalAmount);
  const refunded = new Prisma.Decimal(refundedNet);
  const paidNet = sumOrderPayments(payments).minus(refunded);
  const pending = total.minus(paidNet);
  return {
    totalPaid: paidNet.toNumber(),
    refundedNet: refunded.toNumber(),
    balance: Prisma.Decimal.max(pending, ZERO).toNumber(),
    overpaid: Prisma.Decimal.max(pending.negated(), ZERO).toNumber(),
  };
}

/**
 * Devuelto neto a saldo de cada orden: suma con signo de sus ajustes
 * (devoluciones menos conclusiones deshechas). Las que no tienen ajustes no
 * aparecen en el mapa.
 */
export async function getRefundedNetByOrder(db: Db, paymentOrderIds: readonly string[]): Promise<Map<string, Decimal>> {
  const result = new Map<string, Decimal>();
  if (paymentOrderIds.length === 0) return result;
  const rows = await db.serviceInstanceAdjustment.groupBy({
    by: ['paymentOrderId'],
    where: { paymentOrderId: { in: [...paymentOrderIds] } },
    _sum: { balanceDelta: true },
  });
  for (const row of rows) {
    if (row.paymentOrderId) result.set(row.paymentOrderId, row._sum.balanceDelta ?? ZERO);
  }
  return result;
}

export async function getRefundedNet(db: Db, paymentOrderId: string): Promise<Decimal> {
  return (await getRefundedNetByOrder(db, [paymentOrderId])).get(paymentOrderId) ?? ZERO;
}

/** Pagado neto de una orden, leído de la base. */
export async function getOrderPaidNet(db: Db, paymentOrderId: string): Promise<Decimal> {
  // Una consulta tras otra: dentro de una transacción hay una sola conexión.
  const paid = await db.payment.aggregate({ where: { paymentOrderId, ...ORDER_PAYMENTS }, _sum: { amountPaid: true } });
  const refunded = await getRefundedNet(db, paymentOrderId);
  return (paid._sum.amountPaid ?? ZERO).minus(refunded);
}

export interface LockedPaymentOrder {
  id: string;
  patientId: string;
  status: string;
  totalAmount: Decimal;
}

/**
 * Bloquea la orden (FOR UPDATE) hasta el final de la transacción y devuelve su
 * estado actual. Registrar un pago, anularlo y cambiar un precio pasan así de a
 * uno por orden.
 *
 * Orden de bloqueos en todo el sistema: orden de pago -> paquete -> paciente.
 */
export async function lockPaymentOrder(tx: Prisma.TransactionClient, paymentOrderId: string): Promise<LockedPaymentOrder> {
  const rows = await tx.$queryRaw<{ id: string; patient_id: string; status: string; total_amount: Decimal }[]>`
    SELECT id, patient_id, status::text AS status, total_amount
    FROM ordenes_de_pago WHERE id = ${paymentOrderId} FOR UPDATE`;
  if (rows.length === 0) {
    throw new AppError('Orden de pago no encontrada', 404);
  }
  const [row] = rows;
  return {
    id: row.id,
    patientId: row.patient_id,
    status: row.status,
    totalAmount: new Prisma.Decimal(row.total_amount),
  };
}

/**
 * Lo que falta pagar de una orden ya bloqueada, con el mismo total que usa el
 * recálculo (la suma de sus paquetes, no el total guardado, que en órdenes
 * viejas puede estar desfasado). Nunca negativo.
 */
export async function getOrderDebt(tx: Prisma.TransactionClient, order: LockedPaymentOrder): Promise<Decimal> {
  const packages = await tx.serviceInstance.findMany({ where: { paymentOrderId: order.id }, select: { finalPrice: true } });
  const total = packages.length > 0 ? packages.reduce((sum, p) => sum.plus(p.finalPrice), ZERO) : order.totalAmount;
  const paidNet = await getOrderPaidNet(tx, order.id);
  return Prisma.Decimal.max(total.minus(paidNet), ZERO);
}

export interface RecalculatedPaymentOrder {
  id: string;
  totalAmount: Decimal;
  status: string;
  paidNet: Decimal;
  changed: boolean;
}

/**
 * El único recálculo de una orden de pago.
 *
 * - total = suma del precio final de sus paquetes vendidos;
 * - pagado = getOrderPaidNet (pagos de orden no anulados menos lo devuelto);
 * - estado = el que corresponde a esas dos cifras.
 *
 * Una orden cancelada no revive: se devuelve tal cual. Una orden que se quedó
 * sin paquetes conserva el total que tenía (no pasa a valer 0 por eso).
 *
 * Bloquea la orden; llamarla dentro de la transacción que cambió los pagos o
 * los precios.
 */
export async function recalculatePaymentOrder(
  tx: Prisma.TransactionClient,
  paymentOrderId: string,
): Promise<RecalculatedPaymentOrder> {
  const order = await lockPaymentOrder(tx, paymentOrderId);
  const paidNet = await getOrderPaidNet(tx, paymentOrderId);

  if (order.status === 'cancelled') {
    return { id: order.id, totalAmount: order.totalAmount, status: order.status, paidNet, changed: false };
  }

  const packages = await tx.serviceInstance.findMany({
    where: { paymentOrderId },
    select: { finalPrice: true },
  });
  const totalAmount = packages.length > 0
    ? packages.reduce((sum, p) => sum.plus(p.finalPrice), ZERO)
    : order.totalAmount;
  const status = deriveOrderStatus(totalAmount, paidNet);

  const changed = status !== order.status || !totalAmount.equals(order.totalAmount);
  if (changed) {
    await tx.paymentOrder.update({ where: { id: paymentOrderId }, data: { totalAmount, status } });
  }
  if (!totalAmount.equals(order.totalAmount)) {
    // Rastro de cada orden cuyo total cambia: por un precio pactado o porque el
    // total guardado ya no coincidía con sus paquetes (ver docs/operacion/OBSERVABILIDAD.md).
    console.log(JSON.stringify({
      event: 'payment_order_recalculated',
      payment_order_id: paymentOrderId,
      total_before: order.totalAmount.toFixed(2),
      total_after: totalAmount.toFixed(2),
      status_before: order.status,
      status_after: status,
      paid_net: paidNet.toFixed(2),
    }));
  }
  return { id: order.id, totalAmount, status, paidNet, changed };
}
