/**
 * Cuánto se pagó de una orden de pago y cuánto falta: la misma cuenta que el
 * backend (services/paymentOrderBalance.service.ts), para que todas las
 * pantallas muestren la misma cifra.
 *
 * Si la orden viene de los endpoints de órdenes de pago ya trae `totalPaid` y
 * `balance` calculados y se usan tal cual. Si viene dentro de otra respuesta
 * (por ejemplo, de una cita) se calcula aquí con la misma regla:
 * cuentan los pagos de tipo «pago de orden» que no están anulados, menos lo que
 * la orden ya devolvió a saldo; lo que falta pagar nunca es negativo.
 */

interface PaymentLike {
  amountPaid: number | string;
  paymentType?: string | null;
  voidedAt?: string | null;
}

interface PaymentOrderLike {
  totalAmount?: number | string | null;
  payments?: PaymentLike[] | null;
  totalPaid?: number;
  balance?: number;
  refundedNet?: number;
}

export interface OrderFigures {
  /** Pagado neto de la orden. */
  totalPaid: number;
  /** Lo que falta pagar; nunca negativo. */
  balance: number;
}

const cents = (value: number) => Math.round(value * 100);

const countsAsPaid = (payment: PaymentLike) =>
  !payment.voidedAt && (payment.paymentType == null || payment.paymentType === 'payment_order_payment');

export function orderFigures(paymentOrder: PaymentOrderLike | null | undefined): OrderFigures {
  if (!paymentOrder) return { totalPaid: 0, balance: 0 };
  if (typeof paymentOrder.totalPaid === 'number' && typeof paymentOrder.balance === 'number') {
    return { totalPaid: paymentOrder.totalPaid, balance: paymentOrder.balance };
  }
  const paid = (paymentOrder.payments ?? [])
    .filter(countsAsPaid)
    .reduce((sum, payment) => sum + cents(Number(payment.amountPaid) || 0), 0);
  const paidNet = paid - cents(paymentOrder.refundedNet ?? 0);
  const total = cents(Number(paymentOrder.totalAmount) || 0);
  return { totalPaid: paidNet / 100, balance: Math.max(0, total - paidNet) / 100 };
}
