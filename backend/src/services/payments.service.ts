import { PaymentMethod, PaymentType, Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { adjustPatientBalance } from './patientBalance.service';
import { cancelCommissionsOfVoidedReservation } from './lateReservationCommission.service';
import { getOrderDebt, getRefundedNet, lockPaymentOrder, recalculatePaymentOrder } from './paymentOrderBalance.service';

/**
 * Registrar y anular pagos. Todo ocurre dentro de la transacción del llamador,
 * con los bloqueos siempre en el mismo orden (orden de pago -> pago ->
 * paciente) y el saldo a favor movido sólo por adjustPatientBalance.
 */

export const PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'card', 'transfer', 'yape', 'plin', 'account_credit'];
export const PAYMENT_TYPES: readonly PaymentType[] = [
  'payment_order_payment', 'reservation', 'service_payment', 'account_credit', 'penalty', 'other',
];

export interface NewPaymentInput {
  patientId: string;
  paymentOrderId?: string | null;
  appointmentId?: string | null;
  amountPaid: unknown;
  paymentMethod: unknown;
  paymentType: unknown;
}

export interface ValidatedPayment {
  patientId: string;
  paymentOrderId: string | null;
  appointmentId: string | null;
  amount: Prisma.Decimal;
  paymentMethod: PaymentMethod;
  paymentType: PaymentType;
}

/** Importe en soles con céntimos, mayor que cero. */
export function parseAmount(value: unknown, message = 'El monto pagado debe ser mayor a 0'): Prisma.Decimal {
  let amount: Prisma.Decimal;
  try {
    amount = new Prisma.Decimal(typeof value === 'number' || typeof value === 'string' ? value : NaN);
  } catch {
    throw new AppError(message, 400);
  }
  if (!amount.isFinite() || amount.lessThanOrEqualTo(0)) throw new AppError(message, 400);
  if (!amount.equals(amount.toDecimalPlaces(2))) {
    throw new AppError('El monto no puede tener más de dos decimales', 400);
  }
  return amount;
}

/**
 * Qué acepta «Registrar pago» (POST /payments). Cada tipo de movimiento tiene
 * un único camino, para que el saldo a favor y lo pagado de una orden no se
 * puedan descuadrar desde aquí:
 *
 * - Un pago ligado a una orden es siempre de tipo «pago de orden», y al revés.
 * - El abono de saldo se hace desde «Agregar saldo»: creado aquí y colgado de
 *   una orden contaría dos veces (como saldo y como pagado).
 * - La reserva se registra desde la cita: creada aquí no acreditaría saldo,
 *   pero anularla sí lo descontaría.
 * - Una penalidad u otro cobro no se paga con saldo: sería sacar saldo sin
 *   dejar dicho a qué se aplicó.
 */
export function validateNewPayment(input: NewPaymentInput): ValidatedPayment {
  const { patientId } = input;
  const paymentOrderId = input.paymentOrderId || null;
  const appointmentId = input.appointmentId || null;

  if (!patientId || !input.amountPaid || !input.paymentMethod || !input.paymentType) {
    throw new AppError('Faltan campos requeridos: patientId, amountPaid, paymentMethod, paymentType', 400);
  }
  if (!(PAYMENT_METHODS as readonly unknown[]).includes(input.paymentMethod)) {
    throw new AppError('Método de pago inválido', 400);
  }
  if (!(PAYMENT_TYPES as readonly unknown[]).includes(input.paymentType)) {
    throw new AppError('Tipo de pago inválido', 400);
  }
  const paymentMethod = input.paymentMethod as PaymentMethod;
  const paymentType = input.paymentType as PaymentType;
  const amount = parseAmount(input.amountPaid);

  if (paymentType === 'account_credit') {
    throw new AppError('El saldo a favor se agrega desde «Agregar saldo», en la ficha del paciente', 400);
  }
  if (paymentType === 'reservation') {
    throw new AppError('La reserva se registra desde la cita', 400);
  }
  if (paymentType === 'payment_order_payment' && !paymentOrderId) {
    throw new AppError('paymentOrderId es requerido para pagos de orden de pago', 400);
  }
  if (paymentOrderId && paymentType !== 'payment_order_payment') {
    throw new AppError('Un pago ligado a una orden de pago debe ser de tipo «pago de orden»', 400);
  }
  if (paymentType === 'service_payment' && !appointmentId) {
    throw new AppError('Se requiere appointmentId para pagos de tipo servicio', 400);
  }
  if ((paymentType === 'penalty' || paymentType === 'other') && paymentMethod === 'account_credit') {
    throw new AppError('Una penalidad u otro cobro no se puede pagar con saldo a favor', 400);
  }

  return { patientId, paymentOrderId, appointmentId, amount, paymentMethod, paymentType };
}

/**
 * Motivo de una anulación o corrección: obligatorio, porque es lo único que
 * después explica por qué un cobro ya no cuenta.
 */
export function parseVoidReason(raw: unknown, missing = 'Indique por qué se anula el pago'): string {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) throw new AppError(missing, 400);
  if (reason.length > 500) throw new AppError('El motivo no puede pasar de 500 caracteres', 400);
  return reason;
}

/**
 * Deja la orden lista para recibir un pago: la bloquea y comprueba que sea del
 * paciente, que no esté cancelada y que el pago no supere lo que falta. Va
 * antes de crear el pago.
 *
 * Un pago por encima de la deuda no se acepta: el excedente no iba a ningún
 * lado (la orden quedaba «pagada de más» y ese dinero no era saldo ni deuda de
 * nadie). Si el paciente deja dinero de más, se registra como «Agregar saldo».
 */
export async function lockOrderForPayment(tx: Prisma.TransactionClient, payment: ValidatedPayment): Promise<void> {
  if (!payment.paymentOrderId) return;
  const order = await lockPaymentOrder(tx, payment.paymentOrderId);
  if (order.patientId !== payment.patientId) {
    throw new AppError('La orden de pago no es de este paciente', 400);
  }
  if (order.status === 'cancelled') {
    throw new AppError('La orden de pago está cancelada: no admite pagos', 409);
  }
  const debt = await getOrderDebt(tx, order);
  if (debt.isZero()) {
    throw new AppError('Esta orden de pago ya está pagada: no admite más pagos', 409);
  }
  if (payment.amount.greaterThan(debt)) {
    throw new AppError(
      `El monto supera lo que falta pagar de la orden (S/ ${debt.toFixed(2)}). Si el paciente deja dinero de más, regístrelo con «Agregar saldo»`,
      409,
    );
  }
}

/** Crea la fila del pago ya validado. Los bloqueos y el saldo son del llamador. */
export async function createPaymentInTx(
  tx: Prisma.TransactionClient,
  payment: ValidatedPayment,
  extra: {
    paymentDate: Date;
    notes?: string | null;
    receiptUrl?: string | null;
    receiptUrls?: string[];
    createdById: string;
  },
) {
  return tx.payment.create({
    data: {
      patientId: payment.patientId,
      paymentOrderId: payment.paymentOrderId,
      appointmentId: payment.appointmentId,
      amountPaid: payment.amount,
      paymentMethod: payment.paymentMethod,
      paymentType: payment.paymentType,
      paymentDate: extra.paymentDate,
      receiptUrl: extra.receiptUrl,
      receiptUrls: extra.receiptUrls,
      notes: extra.notes,
      createdById: extra.createdById,
    },
  });
}

/**
 * Lo que sigue a crear el pago: descontar el saldo si se pagó con saldo a favor
 * (409 si no alcanza, comprobado con la fila del paciente bloqueada) y
 * recalcular la orden.
 */
export async function settleNewPayment(tx: Prisma.TransactionClient, payment: ValidatedPayment): Promise<void> {
  if (payment.paymentMethod === 'account_credit') {
    await adjustPatientBalance(tx, payment.patientId, payment.amount.negated());
  }
  if (payment.paymentOrderId) {
    await recalculatePaymentOrder(tx, payment.paymentOrderId);
  }
}

interface VoidablePayment {
  id: string;
  patient_id: string;
  payment_order_id: string | null;
  appointment_id: string | null;
  payment_type: PaymentType;
  payment_method: PaymentMethod;
  amount_paid: Prisma.Decimal;
  voided_at: Date | null;
}

/**
 * Cuánto cambia el saldo a favor al anular un pago (con signo):
 * - reserva o abono de saldo: ese dinero se había acreditado, se descuenta;
 * - pago hecho con saldo a favor: ese saldo se había gastado, vuelve.
 */
export function voidBalanceDelta(payment: {
  paymentType: PaymentType; paymentMethod: PaymentMethod; amountPaid: Prisma.Decimal | number | string;
}): Prisma.Decimal {
  const amount = new Prisma.Decimal(payment.amountPaid);
  let delta = new Prisma.Decimal(0);
  if (payment.paymentType === 'reservation' || payment.paymentType === 'account_credit') delta = delta.minus(amount);
  if (payment.paymentMethod === 'account_credit') delta = delta.plus(amount);
  return delta;
}

const SPENT_BALANCE_MESSAGE: Partial<Record<PaymentType, string>> = {
  account_credit: 'El saldo de este abono ya se usó; no se puede anular',
  reservation: 'El saldo de esta reserva ya se usó; no se puede anular',
};

/**
 * Anula un pago dentro de la transacción del llamador y ajusta el saldo a
 * favor. No recalcula la orden: lo hace el llamador (voidPayment) o no hace
 * falta porque la orden se cancela entera.
 *
 * El llamador debe haber bloqueado antes la orden del pago, si tiene. Aquí se
 * bloquea el pago y se relee: dos anulaciones simultáneas del mismo pago no
 * mueven el saldo dos veces.
 */
export async function voidPaymentInTx(
  tx: Prisma.TransactionClient,
  paymentId: string,
  userId: string,
  reason: string,
): Promise<{ paymentOrderId: string | null }> {
  const rows = await tx.$queryRaw<VoidablePayment[]>`
    SELECT id, patient_id, payment_order_id, appointment_id, payment_type::text AS payment_type,
           payment_method::text AS payment_method, amount_paid, voided_at
    FROM payments WHERE id = ${paymentId} FOR UPDATE`;
  if (rows.length === 0) throw new AppError('Pago no encontrado', 404);
  const [payment] = rows;
  if (payment.voided_at) throw new AppError('El pago ya fue anulado', 409);

  await tx.payment.update({
    where: { id: paymentId },
    data: { voidedAt: new Date(), voidedById: userId, voidReason: reason },
  });

  const delta = voidBalanceDelta({
    paymentType: payment.payment_type,
    paymentMethod: payment.payment_method,
    amountPaid: payment.amount_paid,
  });
  try {
    await adjustPatientBalance(tx, payment.patient_id, delta);
  } catch (error) {
    // El saldo que este pago había acreditado ya se gastó o se retiró.
    const spent = SPENT_BALANCE_MESSAGE[payment.payment_type];
    if (error instanceof AppError && error.statusCode === 409 && spent) throw new AppError(spent, 409);
    throw error;
  }
  // Las comisiones de cabina que dependían de esta separación dejan de valer.
  await cancelCommissionsOfVoidedReservation(tx, {
    id: payment.id, appointmentId: payment.appointment_id, paymentType: payment.payment_type,
  });

  console.log(JSON.stringify({
    event: 'payment_voided',
    payment_id: payment.id,
    payment_order_id: payment.payment_order_id,
    amount: Number(payment.amount_paid),
    method: payment.payment_method,
    voided_by: userId,
    reason,
  }));
  return { paymentOrderId: payment.payment_order_id };
}

/**
 * Una orden que ya devolvió dinero a saldo no admite anular sus pagos: el
 * dinero del pago original ya está en el saldo del paciente, y anularlo lo
 * crearía de la nada. Va con la orden ya bloqueada.
 */
export async function assertOrderHasNoRefund(tx: Prisma.TransactionClient, paymentOrderId: string): Promise<void> {
  const refunded = await getRefundedNet(tx, paymentOrderId);
  if (refunded.greaterThan(0)) {
    throw new AppError(`Esta orden ya devolvió S/ ${refunded.toFixed(2)} a saldo; no se puede anular el pago`, 409);
  }
}

/** Anula un pago suelto (POST /payments/:id/void) y deja su orden recalculada. */
export async function voidPayment(
  tx: Prisma.TransactionClient,
  paymentId: string,
  userId: string,
  reason: string,
): Promise<void> {
  // El pago nunca cambia de orden: se puede leer sin bloqueo para saber cuál
  // bloquear primero. Todo lo demás se relee ya con los bloqueos tomados.
  const found = await tx.payment.findUnique({ where: { id: paymentId }, select: { paymentOrderId: true } });
  if (!found) throw new AppError('Pago no encontrado', 404);

  if (found.paymentOrderId) {
    await lockPaymentOrder(tx, found.paymentOrderId);
    await assertOrderHasNoRefund(tx, found.paymentOrderId);
  }
  await voidPaymentInTx(tx, paymentId, userId, reason);
  if (found.paymentOrderId) {
    await recalculatePaymentOrder(tx, found.paymentOrderId);
  }
}

/**
 * Corrige un pago de una orden que se registró con el monto o el método
 * equivocado (POST /payments/:id/correct): anula el original y registra el
 * correcto en la misma transacción, así la orden nunca queda a medias.
 *
 * El pago nuevo conserva la fecha del original: el dinero entró ese día, y
 * moverlo a hoy descuadraría la caja de los dos días.
 */
/** Con esto empieza el motivo del pago que se anuló al corregirlo. */
export const CORRECTION_REASON_PREFIX = 'Corrección: ';

export async function correctPayment(
  tx: Prisma.TransactionClient,
  paymentId: string,
  userId: string,
  input: { reason: string; amountPaid: unknown; paymentMethod: unknown; notes?: unknown },
): Promise<{ paymentId: string; voidedPaymentId: string }> {
  // Se lee sin bloqueo, igual que en voidPayment: «ya anulado» lo vuelve a
  // comprobar voidPaymentInTx con el pago bloqueado.
  const original = await tx.payment.findUnique({ where: { id: paymentId } });
  if (!original) throw new AppError('Pago no encontrado', 404);
  if (original.voidedAt) throw new AppError('El pago ya fue anulado', 409);
  if (original.paymentType !== 'payment_order_payment') {
    throw new AppError('Sólo se corrigen pagos de una orden de pago', 400);
  }
  if (original.paymentMethod === 'account_credit') {
    throw new AppError('Un pago hecho con saldo a favor no se corrige: anúlelo y regístrelo de nuevo', 400);
  }
  if (input.paymentMethod === 'account_credit') {
    throw new AppError('El pago corregido no puede ser con saldo a favor', 400);
  }

  const corrected = validateNewPayment({
    patientId: original.patientId,
    paymentOrderId: original.paymentOrderId,
    appointmentId: original.appointmentId,
    paymentType: original.paymentType,
    amountPaid: input.amountPaid,
    paymentMethod: input.paymentMethod,
  });
  if (corrected.amount.equals(original.amountPaid) && corrected.paymentMethod === original.paymentMethod) {
    throw new AppError('El pago corregido es igual al original', 400);
  }

  // Primero se anula: así el tope de «lo que falta pagar» ya no cuenta el
  // pago original.
  await voidPayment(tx, paymentId, userId, `${CORRECTION_REASON_PREFIX}${input.reason}`);
  await lockOrderForPayment(tx, corrected);

  // Sin `notes` en la petición se conserva la nota del original; una nota
  // enviada la reemplaza, y vacía la borra (la vieja podía hablar del monto errado).
  const notes = typeof input.notes === 'string' ? (input.notes.trim() || null) : original.notes;
  const created = await createPaymentInTx(tx, corrected, {
    paymentDate: original.paymentDate,
    notes,
    receiptUrl: original.receiptUrl,
    receiptUrls: original.receiptUrls,
    createdById: userId,
  });
  await settleNewPayment(tx, corrected);

  console.log(JSON.stringify({
    event: 'payment_corrected',
    voided_payment_id: paymentId,
    new_payment_id: created.id,
    payment_order_id: original.paymentOrderId,
    amount_before: Number(original.amountPaid),
    amount_after: Number(corrected.amount),
    method_before: original.paymentMethod,
    method_after: corrected.paymentMethod,
    corrected_by: userId,
  }));
  return { paymentId: created.id, voidedPaymentId: paymentId };
}
