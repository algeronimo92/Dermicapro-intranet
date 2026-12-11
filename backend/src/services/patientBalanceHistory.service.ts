import { Prisma } from '@prisma/client';

/**
 * Los movimientos del saldo a favor de un paciente, en una sola lista y con el
 * sentido ya resuelto.
 *
 * Antes cada pantalla deducía el signo a su manera a partir del pago (y una de
 * ellas pintaba las reservas como salidas). Ahora el saldo también se mueve sin
 * que haya un pago: una devolución por tratamiento concluido entra, y una
 * conclusión deshecha sale. La pantalla sólo pinta `direction` y `label`.
 */

type Decimal = Prisma.Decimal;

export type BalanceMovementKind =
  | 'top_up' // abono de saldo
  | 'reservation' // reserva de cita (queda como saldo)
  | 'balance_payment' // pago hecho con saldo a favor
  | 'conclusion_refund' // devolución por tratamiento concluido
  | 'package_change_refund' // devolución por cambio de paquete
  | 'conclusion_reversal' // conclusión deshecha: el saldo devuelto se descuenta
  | 'withdrawal' // dinero entregado al paciente contra su saldo
  | 'withdrawal_void'; // retiro anulado: el dinero vuelve al saldo

export interface BalanceMovement {
  id: string;
  kind: BalanceMovementKind;
  /** 'in' suma al saldo a favor, 'out' lo descuenta. */
  direction: 'in' | 'out';
  label: string;
  /** Siempre positivo; el sentido lo da `direction`. */
  amount: number;
  date: Date;
  /** Cómo entró el dinero (abonos y reservas). */
  paymentMethod: string | null;
  paymentOrderId: string | null;
  receiptUrl: string | null;
  notes: string | null;
  createdBy: { id: string; firstName: string; lastName: string } | null;
  /** Saldo a favor que quedó tras el movimiento (sólo en retiros y sus anulaciones). */
  balanceAfter: number | null;
  /** El retiro al que corresponde el movimiento, para poder anularlo. */
  withdrawalId: string | null;
  /** En un retiro: ya fue anulado (se muestra, pero no se puede anular otra vez). */
  voided: boolean;
}

type Person = { id: string; firstName: string; lastName: string } | null;

export interface BalancePaymentRow {
  id: string;
  amountPaid: Decimal | number | string;
  paymentType: string;
  paymentMethod: string;
  paymentDate: Date;
  paymentOrderId: string | null;
  receiptUrl: string | null;
  notes: string | null;
  createdBy: Person;
}

export interface BalanceAdjustmentRow {
  id: string;
  kind: string;
  balanceDelta: Decimal | number | string;
  createdAt: Date;
  paymentOrderId: string | null;
  note: string | null;
  serviceInstance: { service: { name: string } } | null;
  createdBy: Person;
}

/** Referencia corta de una orden, como la muestran las pantallas. */
const orderRef = (paymentOrderId: string | null): string =>
  paymentOrderId ? ` #${paymentOrderId.slice(0, 6).toUpperCase()}` : '';

function fromPayment(payment: BalancePaymentRow): BalanceMovement | null {
  const base = {
    id: `payment:${payment.id}`,
    amount: new Prisma.Decimal(payment.amountPaid).toNumber(),
    date: payment.paymentDate,
    paymentOrderId: payment.paymentOrderId,
    receiptUrl: payment.receiptUrl,
    notes: payment.notes,
    createdBy: payment.createdBy,
    balanceAfter: null,
    withdrawalId: null,
    voided: false,
  };
  if (payment.paymentType === 'account_credit') {
    return { ...base, kind: 'top_up', direction: 'in', label: 'Abono de saldo', paymentMethod: payment.paymentMethod };
  }
  if (payment.paymentType === 'reservation') {
    return { ...base, kind: 'reservation', direction: 'in', label: 'Reserva de cita', paymentMethod: payment.paymentMethod };
  }
  if (payment.paymentMethod === 'account_credit') {
    const label = payment.paymentOrderId ? `Usado en orden de pago${orderRef(payment.paymentOrderId)}` : 'Pago con saldo a favor';
    return { ...base, kind: 'balance_payment', direction: 'out', label, paymentMethod: null };
  }
  return null; // un pago que no toca el saldo
}

const ADJUSTMENT_KINDS: Record<string, { kind: BalanceMovementKind; label: string }> = {
  early_conclusion: { kind: 'conclusion_refund', label: 'Devolución por tratamiento concluido' },
  package_change: { kind: 'package_change_refund', label: 'Devolución por cambio de paquete' },
  conclusion_reversal: { kind: 'conclusion_reversal', label: 'Conclusión deshecha' },
};

function fromAdjustment(adjustment: BalanceAdjustmentRow): BalanceMovement | null {
  const delta = new Prisma.Decimal(adjustment.balanceDelta);
  const known = ADJUSTMENT_KINDS[adjustment.kind];
  if (delta.isZero() || !known) return null; // un ajuste que no movió saldo
  const service = adjustment.serviceInstance?.service.name;
  return {
    id: `adjustment:${adjustment.id}`,
    kind: known.kind,
    direction: delta.isPositive() ? 'in' : 'out',
    label: service ? `${known.label}: ${service}` : known.label,
    amount: delta.abs().toNumber(),
    date: adjustment.createdAt,
    paymentMethod: null,
    paymentOrderId: adjustment.paymentOrderId,
    receiptUrl: null,
    notes: adjustment.note,
    createdBy: adjustment.createdBy,
    balanceAfter: null,
    withdrawalId: null,
    voided: false,
  };
}

export interface BalanceWithdrawalRow {
  id: string;
  amount: Decimal | number | string;
  method: string;
  balanceAfter: Decimal | number | string;
  note: string;
  createdAt: Date;
  createdBy: Person;
  voidedAt: Date | null;
  voidReason: string | null;
  voidBalanceAfter: Decimal | number | string | null;
  voidedBy: Person;
}

const METHOD_LABELS: Record<string, string> = {
  cash: 'Efectivo', transfer: 'Transferencia', yape: 'Yape', plin: 'Plin', card: 'Tarjeta',
};

/** Un retiro es una salida; si se anuló, además una entrada en la fecha de la anulación. */
function fromWithdrawal(withdrawal: BalanceWithdrawalRow): BalanceMovement[] {
  const amount = new Prisma.Decimal(withdrawal.amount).toNumber();
  const voided = withdrawal.voidedAt !== null;
  const movements: BalanceMovement[] = [{
    id: `withdrawal:${withdrawal.id}`,
    kind: 'withdrawal',
    direction: 'out',
    label: `Dinero devuelto al paciente (${METHOD_LABELS[withdrawal.method] ?? withdrawal.method})`,
    amount,
    date: withdrawal.createdAt,
    paymentMethod: withdrawal.method,
    paymentOrderId: null,
    receiptUrl: null,
    notes: withdrawal.note,
    createdBy: withdrawal.createdBy,
    balanceAfter: new Prisma.Decimal(withdrawal.balanceAfter).toNumber(),
    withdrawalId: withdrawal.id,
    voided,
  }];
  if (withdrawal.voidedAt) {
    movements.push({
      id: `withdrawal-void:${withdrawal.id}`,
      kind: 'withdrawal_void',
      direction: 'in',
      label: 'Retiro anulado',
      amount,
      date: withdrawal.voidedAt,
      paymentMethod: null,
      paymentOrderId: null,
      receiptUrl: null,
      notes: withdrawal.voidReason,
      createdBy: withdrawal.voidedBy,
      balanceAfter: withdrawal.voidBalanceAfter === null ? null : new Prisma.Decimal(withdrawal.voidBalanceAfter).toNumber(),
      withdrawalId: withdrawal.id,
      voided: true,
    });
  }
  return movements;
}

/** Pagos, ajustes y retiros convertidos en movimientos, del más reciente al más antiguo. */
export function toBalanceMovements(
  payments: readonly BalancePaymentRow[],
  adjustments: readonly BalanceAdjustmentRow[],
  withdrawals: readonly BalanceWithdrawalRow[] = [],
): BalanceMovement[] {
  return [...payments.map(fromPayment), ...adjustments.map(fromAdjustment), ...withdrawals.flatMap(fromWithdrawal)]
    .filter((movement): movement is BalanceMovement => movement !== null)
    .sort((a, b) => b.date.getTime() - a.date.getTime());
}

/** Los pagos que tocan el saldo a favor (los anulados ya se revirtieron: no cuentan). */
export const BALANCE_PAYMENTS = {
  voidedAt: null,
  OR: [
    { paymentType: 'account_credit' },
    { paymentMethod: 'account_credit' },
    { paymentType: 'reservation' },
  ],
} satisfies Prisma.PaymentWhereInput;

const PERSON = { select: { id: true, firstName: true, lastName: true } } as const;

/** Movimientos del saldo a favor de un paciente. */
export async function getBalanceMovements(
  db: Pick<Prisma.TransactionClient, 'payment' | 'serviceInstanceAdjustment' | 'balanceWithdrawal'>,
  patientId: string,
): Promise<BalanceMovement[]> {
  const payments = await db.payment.findMany({
    where: { patientId, ...BALANCE_PAYMENTS },
    select: {
      id: true, amountPaid: true, paymentType: true, paymentMethod: true, paymentDate: true,
      paymentOrderId: true, receiptUrl: true, notes: true, createdBy: PERSON,
    },
  });
  const adjustments = await db.serviceInstanceAdjustment.findMany({
    where: { patientId, NOT: { balanceDelta: 0 } },
    select: {
      id: true, kind: true, balanceDelta: true, createdAt: true, paymentOrderId: true, note: true,
      serviceInstance: { select: { service: { select: { name: true } } } },
      createdBy: PERSON,
    },
  });
  const withdrawals = await db.balanceWithdrawal.findMany({
    where: { patientId },
    select: {
      id: true, amount: true, method: true, balanceAfter: true, note: true, createdAt: true, createdBy: PERSON,
      voidedAt: true, voidReason: true, voidBalanceAfter: true, voidedBy: PERSON,
    },
  });
  return toBalanceMovements(payments, adjustments, withdrawals);
}
