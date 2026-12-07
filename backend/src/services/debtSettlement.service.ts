import { Prisma, type PaymentMethod, type PrismaClient } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { RESERVATION_METHODS } from './appointmentInput';
import { getDebtors, type PatientDebt } from './debts.service';
import { createPaymentInTx, parseAmount, settleNewPayment, type ValidatedPayment } from './payments.service';
import { getOrderDebt, lockPaymentOrder, recalculatePaymentOrder } from './paymentOrderBalance.service';

/**
 * «Marcar como pagado» desde Deudas (sólo administración): salda de una vez
 * todo lo que deben los pacientes elegidos.
 *
 * Son pagos normales, uno por orden de pago con saldo, por lo que falte y con
 * el método elegido: cuentan como cobrado hoy en caja, Pagos y Analíticas, y
 * liberan comisiones igual que cualquier pago (decisión de la dueña, 2026-12-07).
 * Un paquete que todavía no tiene orden de pago recibe una (una por paciente,
 * con todos sus paquetes sin orden) y se paga igual.
 *
 * Todo o nada: una sola transacción. El total se vuelve a calcular con las
 * órdenes bloqueadas; si no es el que la persona confirmó, no se guarda nada.
 */

export const SETTLE_MAX_PATIENTS = 200;
export const SETTLE_METHODS: readonly PaymentMethod[] = RESERVATION_METHODS;
export const SETTLE_NOTE_PREFIX = 'Marcado como pagado desde Deudas';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO = new Prisma.Decimal(0);

export interface SettlementPreviewPatient {
  patient: PatientDebt['patient'];
  debt: number;
  /** Pagos que se registrarán: uno por orden con saldo, más uno si tiene paquetes sin orden. */
  payments: number;
  /** Tiene paquetes sin orden de pago: se les creará una. */
  createsOrder: boolean;
}

export interface SettlementPreview {
  patients: SettlementPreviewPatient[];
  total: number;
  payments: number;
  /** Pacientes pedidos que ya no deben nada (no se les registra ningún pago). */
  withoutDebt: number;
}

export function parsePatientIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new AppError('Seleccione al menos un paciente', 400);
  if (raw.some((id) => typeof id !== 'string' || !UUID.test(id))) throw new AppError('Paciente no válido', 400);
  const ids = [...new Set(raw as string[])];
  if (ids.length > SETTLE_MAX_PATIENTS) {
    throw new AppError(`Se pueden marcar como pagados hasta ${SETTLE_MAX_PATIENTS} pacientes a la vez`, 400);
  }
  return ids;
}

export interface SettleInput {
  patientIds: string[];
  paymentMethod: PaymentMethod;
  note: string | null;
  expectedTotal: Prisma.Decimal;
}

export function parseSettleInput(raw: unknown): SettleInput {
  const body = (raw ?? {}) as Record<string, unknown>;
  const patientIds = parsePatientIds(body.patientIds);
  if (!(SETTLE_METHODS as readonly unknown[]).includes(body.paymentMethod)) {
    throw new AppError('Elija el método de pago: efectivo, tarjeta, transferencia, Yape o Plin', 400);
  }
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null && body.note !== '') {
    if (typeof body.note !== 'string') throw new AppError('Nota no válida', 400);
    note = body.note.trim() || null;
    if (note && note.length > 500) throw new AppError('La nota no puede pasar de 500 caracteres', 400);
  }
  const expectedTotal = parseAmount(body.expectedTotal, 'Falta el total confirmado');
  return { patientIds, paymentMethod: body.paymentMethod as PaymentMethod, note, expectedTotal };
}

function previewOf(debtors: readonly PatientDebt[], patientIds: readonly string[]): SettlementPreview {
  const wanted = new Set(patientIds);
  const chosen = debtors.filter((d) => wanted.has(d.patient.id) && d.debt > 0);
  const patients = chosen.map((d) => {
    const orders = d.items.filter((item) => item.kind === 'payment_order' && item.debt > 0).length;
    const createsOrder = d.items.some((item) => item.kind === 'unbilled' && item.debt > 0);
    return { patient: d.patient, debt: d.debt, payments: orders + (createsOrder ? 1 : 0), createsOrder };
  });
  const totalCents = patients.reduce((sum, p) => sum + Math.round(p.debt * 100), 0);
  return {
    patients,
    total: totalCents / 100,
    payments: patients.reduce((sum, p) => sum + p.payments, 0),
    withoutDebt: wanted.size - patients.length,
  };
}

/** Qué se registraría: no guarda nada. */
export async function previewSettlement(
  db: Parameters<typeof getDebtors>[0],
  patientIds: readonly string[],
  now: Date = new Date(),
): Promise<SettlementPreview> {
  return previewOf(await getDebtors(db, now), patientIds);
}

export interface SettlementResult {
  patients: number;
  payments: number;
  total: number;
  ordersCreated: number;
}

export async function settleDebts(
  prisma: PrismaClient,
  input: SettleInput,
  userId: string,
  now: Date = new Date(),
): Promise<SettlementResult> {
  const notes = input.note ? `${SETTLE_NOTE_PREFIX}: ${input.note}` : SETTLE_NOTE_PREFIX;

  const result = await prisma.$transaction(async (tx) => {
    const wanted = new Set(input.patientIds);
    const debtors = (await getDebtors(tx, now)).filter((d) => wanted.has(d.patient.id) && d.debt > 0);
    if (debtors.length === 0) {
      throw new AppError('Ninguno de los pacientes elegidos tiene deuda pendiente. Actualice la lista', 409);
    }

    // Paquetes sin orden de pago: una orden por paciente. Sólo se vinculan los que
    // siguen sin orden (si alguien generó una a la vez, no se factura dos veces).
    const orderOwners = new Map<string, string>();
    let ordersCreated = 0;
    for (const debtor of debtors) {
      const packageIds = debtor.items
        .filter((item) => item.kind === 'unbilled' && item.debt > 0)
        .flatMap((item) => item.treatments.map((t) => t.serviceInstanceId));
      if (packageIds.length === 0) continue;
      const order = await tx.paymentOrder.create({
        data: { patientId: debtor.patient.id, totalAmount: 0, status: 'pending', createdById: userId },
      });
      const linked = await tx.serviceInstance.updateMany({
        where: { id: { in: packageIds }, patientId: debtor.patient.id, paymentOrderId: null },
        data: { paymentOrderId: order.id },
      });
      if (linked.count !== packageIds.length) {
        throw new AppError('Alguno de los tratamientos ya tiene orden de pago. Actualice la lista', 409);
      }
      await recalculatePaymentOrder(tx, order.id);
      orderOwners.set(order.id, debtor.patient.id);
      ordersCreated += 1;
    }
    for (const debtor of debtors) {
      for (const item of debtor.items) {
        if (item.kind === 'payment_order' && item.paymentOrderId) orderOwners.set(item.paymentOrderId, debtor.patient.id);
      }
    }

    // Órdenes en orden de id: dos operaciones a la vez no se bloquean entre sí.
    let total = ZERO;
    let payments = 0;
    const paidPatients = new Set<string>();
    for (const orderId of [...orderOwners.keys()].sort()) {
      const order = await lockPaymentOrder(tx, orderId);
      if (order.status === 'cancelled' || order.patientId !== orderOwners.get(orderId)) continue;
      const debt = await getOrderDebt(tx, order);
      if (debt.lessThanOrEqualTo(ZERO)) continue;
      const payment: ValidatedPayment = {
        patientId: order.patientId,
        paymentOrderId: order.id,
        appointmentId: null,
        amount: debt,
        paymentMethod: input.paymentMethod,
        paymentType: 'payment_order_payment',
      };
      await createPaymentInTx(tx, payment, { paymentDate: now, notes, createdById: userId });
      await settleNewPayment(tx, payment);
      total = total.plus(debt);
      payments += 1;
      paidPatients.add(order.patientId);
    }

    // Lo que se confirmó en pantalla debe ser lo que se cobra: si alguien pagó o
    // cambió un precio entre medio, no se guarda nada.
    if (!total.equals(input.expectedTotal)) {
      throw new AppError(
        `Los montos cambiaron: ahora suman S/ ${total.toFixed(2)}. Actualice la lista y vuelva a confirmar`,
        409,
      );
    }
    return { patients: paidPatients.size, payments, total: total.toNumber(), ordersCreated };
  }, { timeout: 120_000, maxWait: 15_000 });

  console.log(JSON.stringify({
    level: 'info',
    event: 'debts_settled',
    userId,
    patients: result.patients,
    payments: result.payments,
    ordersCreated: result.ordersCreated,
    total: result.total,
    paymentMethod: input.paymentMethod,
  }));
  return result;
}
