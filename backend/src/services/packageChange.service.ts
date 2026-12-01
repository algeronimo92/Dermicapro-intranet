import { PaymentOrderStatus, Prisma } from '@prisma/client';
import prisma from '../config/database';
import { AppError } from '../middlewares/errorHandler';
import { lockAppointment } from './appointmentSessions.service';
import { lockPackageCommissions } from './commission.service';
import {
  AdjustmentResult,
  AMOUNTS_CHANGED,
  appointmentsLeftEmpty,
  CHANGED_WHILE_SAVING,
  loadPackageState,
  money,
  PackageSession,
  PackageState,
  parseClientRequestId,
  parseExpectedAmount,
  parseNote,
  RESULT_FIELDS,
  toResult,
  withReplay,
} from './packageAdjustment.service';
import { adjustPatientBalance } from './patientBalance.service';
import { deriveOrderStatus, lockPaymentOrder, recalculatePaymentOrder } from './paymentOrderBalance.service';
import { soldPackageSnapshot } from './servicePackagePricing';

/**
 * Cambiar el paquete vendido antes de la primera sesión (x3 -> x1, o al revés).
 *
 * El paciente reservó un paquete y al llegar decide otro del mismo servicio.
 * Antes eso se hacía desde «Editar cita» quitando el tratamiento y vendiendo
 * otro, lo que dejaba el primero cobrado y sin sesiones. Ahora es una sola
 * operación sobre el mismo paquete vendido:
 *
 * - entra al precio del paquete nuevo en el catálogo (una rebaja pactada a
 *   mano en el anterior no se arrastra) y toma su número de sesiones;
 * - se conserva la sesión de la cita desde la que se pide y, hasta completar
 *   el paquete nuevo, las más próximas; las demás se dan de baja;
 * - lo pagado de más en su orden pasa al saldo a favor del paciente;
 * - queda escrito en service_instance_adjustments.
 *
 * Sólo antes de empezar: con una sesión realizada o la comisión ya nacida, el
 * paciente sigue con su paquete y, si decide parar, se concluye el tratamiento.
 * Como la comisión todavía no existe, nacerá sobre el paquete nuevo.
 */

type Decimal = Prisma.Decimal;
type Db = Prisma.TransactionClient;

const ZERO = new Prisma.Decimal(0);
const SESSION_DELETE_REASON = 'Cambio de paquete';

const ALREADY_STARTED =
  'Este tratamiento ya tiene sesiones realizadas o comisión: no se cambia de paquete. Si el paciente decide parar, concluya el tratamiento desde su ficha.';
const OTHER_IN_PROGRESS = 'Hay otra cita en atención con este tratamiento. Termínela antes de cambiar el paquete.';

// ---------------------------------------------------------------------------
// El cálculo (sin base de datos)
// ---------------------------------------------------------------------------

export interface ChangeOrderInput {
  totalBefore: Decimal;
  statusBefore: string;
  otherPackagesTotal: Decimal;
  paidNet: Decimal;
}

export interface ChangeFigures {
  order: { totalAfter: Decimal; statusAfter: string; debtBefore: Decimal; debtAfter: Decimal } | null;
  /** Lo que pasa a saldo a favor. Nunca negativo. */
  creditAmount: Decimal;
}

/**
 * La cuenta de un cambio de paquete: el total de la orden pasa a ser los demás
 * tratamientos más el precio del paquete nuevo, y lo pagado por encima de eso
 * va a saldo. Si el paquete nuevo es más caro, sólo sube la deuda.
 */
export function calculatePackageChange(newPrice: Decimal, order: ChangeOrderInput | null): ChangeFigures {
  if (!order) return { order: null, creditAmount: ZERO };
  if (order.statusBefore === 'cancelled') {
    // Una orden ya cancelada no se toca ni devuelve nada.
    return {
      order: { totalAfter: order.totalBefore, statusAfter: 'cancelled', debtBefore: ZERO, debtAfter: ZERO },
      creditAmount: ZERO,
    };
  }
  const totalAfter = order.otherPackagesTotal.plus(newPrice);
  const creditAmount = Prisma.Decimal.max(order.paidNet.minus(totalAfter), ZERO);
  return {
    order: {
      totalAfter,
      statusAfter: deriveOrderStatus(totalAfter, order.paidNet.minus(creditAmount)),
      debtBefore: Prisma.Decimal.max(order.totalBefore.minus(order.paidNet), ZERO),
      debtAfter: Prisma.Decimal.max(totalAfter.minus(order.paidNet), ZERO),
    },
    creditAmount,
  };
}

export interface SessionPlan<T> {
  /** Sesiones que se quedan, en orden de fecha: la primera será la sesión 1. */
  kept: T[];
  removed: T[];
}

/**
 * Qué sesiones se quedan con un paquete de `newTotal` sesiones.
 *
 * - Las de citas «no asistió» se dan de baja siempre (no ocupan su número).
 * - La de la cita desde la que se pide el cambio se conserva pase lo que pase.
 * - Se completa con las más próximas, y todas se renumeran 1..N por fecha: no
 *   hay sesiones realizadas, así que no se altera ninguna historia.
 */
export function planSessions<T extends { appointmentId: string; status: string; scheduledDate: Date; sessionNumber: number | null }>(
  sessions: readonly T[],
  originAppointmentId: string,
  newTotal: number,
): SessionPlan<T> {
  const byDate = (a: T, b: T) =>
    a.scheduledDate.getTime() - b.scheduledDate.getTime() || (a.sessionNumber ?? 0) - (b.sessionNumber ?? 0);
  const occupied = sessions.filter((s) => s.status === 'reserved' || s.status === 'in_progress').sort(byDate);
  const origin = occupied.find((s) => s.appointmentId === originAppointmentId);
  const others = occupied.filter((s) => s !== origin);
  const kept = [...(origin ? [origin] : []), ...others.slice(0, Math.max(newTotal - (origin ? 1 : 0), 0))].sort(byDate);
  const keptSet = new Set(kept);
  return { kept, removed: sessions.filter((s) => !keptSet.has(s)).sort(byDate) };
}

// ---------------------------------------------------------------------------
// Lo que llega en la petición
// ---------------------------------------------------------------------------

function parseId(value: unknown, missing: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new AppError(missing, 400);
  return value;
}

export interface ChangeTarget {
  appointmentId: string;
  newServicePackageId: string;
}

export function parseChangeTarget(body: unknown): ChangeTarget {
  const raw = (body ?? {}) as Record<string, unknown>;
  return {
    appointmentId: parseId(raw.appointmentId, 'Falta la cita desde la que se cambia el paquete'),
    newServicePackageId: parseId(raw.newServicePackageId, 'Elija el paquete nuevo'),
  };
}

export interface ChangeInput extends ChangeTarget {
  reason: string | null;
  clientRequestId: string;
  expectedCreditAmount: Decimal;
}

export function parseChangeInput(body: unknown): ChangeInput {
  const raw = (body ?? {}) as Record<string, unknown>;
  return {
    ...parseChangeTarget(body),
    reason: parseNote(raw.reason),
    clientRequestId: parseClientRequestId(raw.clientRequestId),
    expectedCreditAmount: parseExpectedAmount(raw.expectedCreditAmount),
  };
}

// ---------------------------------------------------------------------------
// Condiciones y resumen
// ---------------------------------------------------------------------------

interface CatalogPackage {
  id: string;
  serviceId: string;
  label: string | null;
  sessions: number;
  price: Decimal;
  unitPrice: Decimal;
}

const CATALOG_FIELDS = { id: true, serviceId: true, label: true, sessions: true, price: true, unitPrice: true } as const;

/** Paquetes del mismo servicio a los que se puede cambiar (activos, distintos del actual). */
function loadOptions(db: Db, state: PackageState): Promise<CatalogPackage[]> {
  return db.servicePackage.findMany({
    where: { serviceId: state.serviceId, isActive: true, deletedAt: null, id: { not: state.servicePackageId } },
    select: CATALOG_FIELDS,
    orderBy: [{ sessions: 'asc' }, { price: 'asc' }],
  });
}

async function loadTarget(db: Db, state: PackageState, newServicePackageId: string): Promise<CatalogPackage> {
  if (newServicePackageId === state.servicePackageId) {
    throw new AppError('El tratamiento ya es de ese paquete', 400);
  }
  const target = await db.servicePackage.findUnique({
    where: { id: newServicePackageId },
    select: { ...CATALOG_FIELDS, isActive: true, deletedAt: true },
  });
  if (!target) throw new AppError('Paquete no encontrado', 404);
  if (target.serviceId !== state.serviceId) {
    throw new AppError('Sólo se puede cambiar por otro paquete del mismo servicio', 400);
  }
  if (!target.isActive || target.deletedAt) throw new AppError('Ese paquete ya no está disponible en el catálogo', 400);
  return target;
}

/** La cita de origen tiene que estar reservada o en atención y llevar una sesión de este paquete. */
function assertOrigin(state: PackageState, appointmentId: string): void {
  const inAppointment = state.sessions.filter((s) => s.appointmentId === appointmentId);
  if (inAppointment.length === 0) throw new AppError('Esta cita no tiene ninguna sesión de ese tratamiento', 400);
  if (!inAppointment.some((s) => s.status === 'reserved' || s.status === 'in_progress')) {
    throw new AppError('El paquete sólo se cambia desde una cita reservada o en atención', 409);
  }
}

/** Lo que impide el cambio ahora mismo (vacío = se puede). */
function blockersOf(state: PackageState, appointmentId: string): string[] {
  const blockers: string[] = [];
  if (state.hasCommission || state.sessions.some((s) => s.status === 'attended')) blockers.push(ALREADY_STARTED);
  if (state.sessions.some((s) => s.status === 'in_progress' && s.appointmentId !== appointmentId)) blockers.push(OTHER_IN_PROGRESS);
  return blockers;
}

function assertNotConcluded(state: PackageState): void {
  if (state.concludedAt) {
    throw new AppError('Este tratamiento ya fue concluido. Si fue un error, administración puede deshacerlo.', 409);
  }
}

const packageInfo = (pkg: { id: string; label: string | null; sessions: number; price: Decimal }) => ({
  id: pkg.id, label: pkg.label, sessions: pkg.sessions, price: money(pkg.price),
});

export interface ChangeOptions {
  serviceInstanceId: string;
  serviceName: string;
  current: { id: string; label: string | null; sessions: number; price: number };
  /** Los demás paquetes activos del mismo servicio. */
  options: { id: string; label: string | null; sessions: number; price: number }[];
  blockers: string[];
}

/** A qué paquetes se puede cambiar este tratamiento desde esta cita, y qué lo impide. */
export async function getChangeOptions(serviceInstanceId: string, appointmentId: string): Promise<ChangeOptions> {
  const state = await loadPackageState(prisma, serviceInstanceId);
  assertNotConcluded(state);
  assertOrigin(state, appointmentId);
  const options = await loadOptions(prisma, state);
  return {
    serviceInstanceId: state.id,
    serviceName: state.serviceName,
    current: { id: state.servicePackageId, label: state.packageLabel, sessions: state.totalSessions, price: money(state.finalPrice) },
    options: options.map(packageInfo),
    blockers: blockersOf(state, appointmentId),
  };
}

export interface ChangeSummary {
  serviceInstanceId: string;
  patientId: string;
  serviceName: string;
  from: { id: string; label: string | null; sessions: number; price: number };
  to: { id: string; label: string | null; sessions: number; price: number };
  /** El paquete anterior tenía un precio pactado distinto del de lista: no se arrastra. */
  negotiatedPriceDropped: boolean;
  paymentOrder: {
    id: string;
    totalBefore: number;
    totalAfter: number;
    statusBefore: string;
    statusAfter: string;
    paidNet: number;
    debtBefore: number;
    debtAfter: number;
  } | null;
  creditAmount: number;
  balanceBefore: number;
  balanceAfter: number;
  /** Sesiones que se quedan, ya con su número nuevo. */
  keptSessions: { appointmentId: string; scheduledDate: Date; sessionNumberBefore: number | null; sessionNumberAfter: number }[];
  removedSessions: {
    sessionNumber: number | null;
    appointmentId: string;
    scheduledDate: Date;
    appointmentStatus: string;
    cancelsAppointment: boolean;
  }[];
  blockers: string[];
}

function summarize(
  state: PackageState,
  target: CatalogPackage,
  figures: ChangeFigures,
  plan: SessionPlan<PackageSession>,
  leftEmpty: ReadonlySet<string>,
  appointmentId: string,
): ChangeSummary {
  return {
    serviceInstanceId: state.id,
    patientId: state.patientId,
    serviceName: state.serviceName,
    from: { id: state.servicePackageId, label: state.packageLabel, sessions: state.totalSessions, price: money(state.finalPrice) },
    to: packageInfo(target),
    negotiatedPriceDropped: !state.finalPrice.equals(state.originalPrice),
    paymentOrder: state.order && figures.order
      ? {
        id: state.order.id,
        totalBefore: money(state.order.totalBefore),
        totalAfter: money(figures.order.totalAfter),
        statusBefore: state.order.statusBefore,
        statusAfter: figures.order.statusAfter,
        paidNet: money(state.order.paidNet),
        debtBefore: money(figures.order.debtBefore),
        debtAfter: money(figures.order.debtAfter),
      }
      : null,
    creditAmount: money(figures.creditAmount),
    balanceBefore: money(state.balance),
    balanceAfter: money(state.balance.plus(figures.creditAmount)),
    keptSessions: plan.kept.map((session, index) => ({
      appointmentId: session.appointmentId,
      scheduledDate: session.scheduledDate,
      sessionNumberBefore: session.sessionNumber,
      sessionNumberAfter: index + 1,
    })),
    removedSessions: plan.removed.map((session) => ({
      sessionNumber: session.sessionNumber,
      appointmentId: session.appointmentId,
      scheduledDate: session.scheduledDate,
      appointmentStatus: session.status,
      cancelsAppointment: leftEmpty.has(session.appointmentId),
    })),
    blockers: blockersOf(state, appointmentId),
  };
}

/** Lo que pasaría al cambiar el paquete, sin guardar nada. */
export async function previewPackageChange(serviceInstanceId: string, target: ChangeTarget): Promise<ChangeSummary> {
  const state = await loadPackageState(prisma, serviceInstanceId);
  assertNotConcluded(state);
  assertOrigin(state, target.appointmentId);
  const newPackage = await loadTarget(prisma, state, target.newServicePackageId);
  const plan = planSessions(state.sessions, target.appointmentId, newPackage.sessions);
  const leftEmpty = await appointmentsLeftEmpty(prisma, plan.removed);
  return summarize(state, newPackage, calculatePackageChange(newPackage.price, state.order), plan, leftEmpty, target.appointmentId);
}

// ---------------------------------------------------------------------------
// Cambiar
// ---------------------------------------------------------------------------

/**
 * Cambia el paquete. Bloqueos, en el orden de todo el sistema: citas -> orden
 * de pago -> paquete -> paciente (los mismos que al concluir).
 */
export async function changeServicePackage(userId: string, serviceInstanceId: string, input: ChangeInput): Promise<AdjustmentResult> {
  return withReplay(
    userId, input.clientRequestId, serviceInstanceId, 'package_change',
    () => prisma.$transaction((tx) => changeInTransaction(tx, userId, serviceInstanceId, input)),
    input.newServicePackageId,
  );
}

async function changeInTransaction(tx: Db, userId: string, serviceInstanceId: string, input: ChangeInput): Promise<AdjustmentResult> {
  // Lectura previa sólo para saber qué bloquear; lo que decide se relee después.
  const found = await tx.serviceInstance.findUnique({
    where: { id: serviceInstanceId },
    select: {
      paymentOrderId: true,
      appointmentServices: { where: { deletedAt: null }, select: { appointmentId: true } },
    },
  });
  if (!found) throw new AppError('Tratamiento no encontrado', 404);

  const lockedAppointments = new Set(found.appointmentServices.map((s) => s.appointmentId));
  for (const appointmentId of [...lockedAppointments].sort()) {
    await lockAppointment(tx, appointmentId);
  }
  if (found.paymentOrderId) await lockPaymentOrder(tx, found.paymentOrderId);
  await lockPackageCommissions(tx, [serviceInstanceId]);

  const state = await loadPackageState(tx, serviceInstanceId);
  assertNotConcluded(state);
  if ((state.order?.id ?? null) !== found.paymentOrderId || state.sessions.some((s) => !lockedAppointments.has(s.appointmentId))) {
    throw new AppError(CHANGED_WHILE_SAVING, 409);
  }
  assertOrigin(state, input.appointmentId);
  const [blocker] = blockersOf(state, input.appointmentId);
  if (blocker) throw new AppError(blocker, 409);

  const target = await loadTarget(tx, state, input.newServicePackageId);
  const figures = calculatePackageChange(target.price, state.order);
  if (!figures.creditAmount.equals(input.expectedCreditAmount)) {
    throw new AppError(AMOUNTS_CHANGED, 409);
  }

  const now = new Date();

  // 1. El mismo paquete vendido pasa a ser del paquete nuevo, a su precio de
  //    catálogo. El tamaño sale del catálogo, nunca de la petición.
  await tx.serviceInstance.update({
    where: { id: state.id },
    data: {
      servicePackageId: target.id,
      totalSessions: target.sessions,
      originalPrice: target.price,
      finalPrice: target.price,
      discount: 0,
      ...soldPackageSnapshot(target),
    },
  });

  // 2. Sesiones: se quedan las del plan, renumeradas por fecha; el resto se da de baja.
  const plan = planSessions(state.sessions, input.appointmentId, target.sessions);
  const leftEmpty = await appointmentsLeftEmpty(tx, plan.removed);
  if (plan.removed.length > 0) {
    await tx.session.updateMany({
      where: { id: { in: plan.removed.map((s) => s.id) } },
      data: { deletedAt: now, deletedById: userId, deleteReason: SESSION_DELETE_REASON },
    });
  }
  for (const [index, session] of plan.kept.entries()) {
    if (session.sessionNumber !== index + 1) {
      await tx.session.update({ where: { id: session.id }, data: { sessionNumber: index + 1 } });
    }
  }
  if (leftEmpty.size > 0) {
    // Su reserva, si la tenía, ya es saldo a favor del paciente y se conserva.
    await tx.appointment.updateMany({
      where: { id: { in: [...leftEmpty] }, status: 'reserved' },
      data: { status: 'cancelled' },
    });
  }

  // 3. La orden de pago, con el recálculo único.
  let orderAfter: { total: Decimal; status: string } | null = null;
  if (state.order && figures.order) {
    if (state.order.statusBefore === 'cancelled') {
      orderAfter = { total: state.order.totalBefore, status: 'cancelled' };
    } else {
      const recalculated = await recalculatePaymentOrder(tx, state.order.id);
      orderAfter = { total: recalculated.totalAmount, status: recalculated.status };
      if (!orderAfter.total.equals(figures.order.totalAfter) || orderAfter.status !== figures.order.statusAfter) {
        throw new AppError(CHANGED_WHILE_SAVING, 409);
      }
    }
  }

  // 4. El saldo a favor (el paciente siempre al final) y la constancia.
  const balanceAfter = await adjustPatientBalance(tx, state.patientId, figures.creditAmount);
  const adjustment = await tx.serviceInstanceAdjustment.create({
    data: {
      serviceInstanceId: state.id,
      patientId: state.patientId,
      paymentOrderId: state.order?.id ?? null,
      appointmentId: input.appointmentId,
      kind: 'package_change',
      servicePackageIdBefore: state.servicePackageId,
      servicePackageIdAfter: target.id,
      totalSessionsBefore: state.totalSessions,
      totalSessionsAfter: target.sessions,
      finalPriceBefore: state.finalPrice,
      finalPriceAfter: target.price,
      discountBefore: state.discount,
      discountAfter: ZERO,
      orderTotalBefore: state.order?.totalBefore ?? null,
      orderTotalAfter: orderAfter?.total ?? null,
      orderStatusBefore: (state.order?.statusBefore as PaymentOrderStatus | undefined) ?? null,
      orderStatusAfter: (orderAfter?.status as PaymentOrderStatus | undefined) ?? null,
      attendedSessions: 0,
      paidNetBefore: state.order?.paidNet ?? ZERO,
      balanceDelta: figures.creditAmount,
      balanceAfter,
      reason: input.reason,
      createdById: userId,
      clientRequestId: input.clientRequestId,
    },
    select: RESULT_FIELDS,
  });

  console.log(JSON.stringify({
    event: 'package_changed',
    service_instance_id: state.id,
    appointment_id: input.appointmentId,
    payment_order_id: state.order?.id ?? null,
    service_package_before: state.servicePackageId,
    service_package_after: target.id,
    final_price_before: state.finalPrice.toFixed(2),
    final_price_after: target.price.toFixed(2),
    credited: figures.creditAmount.toFixed(2),
    removed_sessions: plan.removed.length,
    cancelled_appointments: leftEmpty.size,
  }));

  return toResult(adjustment, false);
}
