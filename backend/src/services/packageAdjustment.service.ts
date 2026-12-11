import { PaymentOrderStatus, Prisma } from '@prisma/client';
import prisma from '../config/database';
import { AppError } from '../middlewares/errorHandler';
import { recordStatusChange } from './appointmentChanges.service';
import { lockAppointment, TREATMENT_CONCLUDED_REASON } from './appointmentSessions.service';
import { BINDING_COMMISSIONS, lockPackageCommissions } from './commission.service';
import { adjustPatientBalance } from './patientBalance.service';
import {
  deriveOrderStatus,
  getOrderPaidNet,
  lockPaymentOrder,
  recalculatePaymentOrder,
} from './paymentOrderBalance.service';

/**
 * Concluir un tratamiento antes de terminar sus sesiones, y deshacerlo.
 *
 * Antes «Concluir» sólo marcaba una fecha: no tocaba el precio, las sesiones
 * agendadas ni el dinero, y anular la orden era una segunda llamada que podía
 * fallar sola. Ahora es una sola operación:
 *
 * - las sesiones realizadas se cobran al precio de una sesión suelta (sin el
 *   descuento del paquete), y el precio del paquete baja a ese valor;
 * - lo pagado de más en su orden pasa al saldo a favor del paciente (nunca se
 *   entrega dinero desde aquí: eso es un retiro de saldo, otro registro);
 * - las sesiones que quedaban agendadas se dan de baja;
 * - todo queda escrito en service_instance_adjustments.
 *
 * El monto lo calcula el servidor. La pantalla muestra la vista previa y al
 * confirmar manda el monto que vio: si ya no coincide, no se guarda nada.
 */

type Decimal = Prisma.Decimal;
type Db = Prisma.TransactionClient;

const ZERO = new Prisma.Decimal(0);
export const money = (value: Decimal): number => value.toDecimalPlaces(2).toNumber();

// ---------------------------------------------------------------------------
// Motivos
// ---------------------------------------------------------------------------

/** Por qué se concluye. «Otro» exige una nota. */
export const CONCLUDE_REASONS = {
  patient_declined: 'El paciente no desea continuar',
  adverse_reaction: 'Reacción al tratamiento',
  relocation: 'Mudanza o viaje',
  /** Sólo para el regalo de una golden offer: no lo quiso o no lo toleró. No se cobra. */
  gift_declined: 'El cliente desistió del regalo',
  other: 'Otro',
} as const;

/** Motivo reservado al regalo de una golden offer. */
export const GIFT_DECLINED_REASON = 'gift_declined' satisfies keyof typeof CONCLUDE_REASONS;

export type ConcludeReason = keyof typeof CONCLUDE_REASONS;

const SESSION_DELETE_REASON = TREATMENT_CONCLUDED_REASON;
const NOTE_MAX_LENGTH = 500;

const ALREADY_CONCLUDED = 'Este tratamiento ya fue concluido. Si fue un error, administración puede deshacerlo.';
const IN_PROGRESS_BLOCKER = 'Hay una cita en atención con este tratamiento. Termínela antes de concluir.';
export const CHANGED_WHILE_SAVING = 'El tratamiento cambió mientras se guardaba. Vuelva a abrir el resumen';
export const AMOUNTS_CHANGED = 'Los montos cambiaron, revise el resumen.';
const BALANCE_ALREADY_USED = 'El saldo devuelto ya se usó; no se puede deshacer.';

// ---------------------------------------------------------------------------
// El cálculo (sin base de datos)
// ---------------------------------------------------------------------------

/** Por qué no hay nada que pasar a saldo. */
export type NoCreditReason =
  | 'no_payment_order' // el tratamiento no está en ninguna orden de pago
  | 'order_cancelled' // su orden ya estaba cancelada
  | 'nothing_paid' // no se ha pagado nada de la orden
  | 'sessions_cover_price' // las sesiones hechas, a precio suelto, igualan o superan el precio del paquete
  | 'other_packages_first' // lo pagado cubre primero los otros tratamientos de la misma orden
  | 'debt_remains'; // lo pagado no supera el valor de las sesiones hechas

export interface ConclusionOrderInput {
  /** Total guardado en la orden. */
  totalBefore: Decimal;
  statusBefore: string;
  /** Suma del precio final de los demás paquetes de la orden. */
  otherPackagesTotal: Decimal;
  otherPackages: number;
  /** Pagado neto: pagos de orden no anulados menos lo ya devuelto a saldo. */
  paidNet: Decimal;
}

export interface ConclusionInput {
  attendedSessions: number;
  /** Precio de una sesión suelta, sin descuento de paquete. */
  unitPrice: Decimal;
  originalPrice: Decimal;
  finalPrice: Decimal;
  order: ConclusionOrderInput | null;
}

export interface ConclusionFigures {
  /** Sesiones realizadas a precio de sesión suelta. */
  consumedValue: Decimal;
  finalPriceAfter: Decimal;
  discountAfter: Decimal;
  order: {
    totalAfter: Decimal;
    statusAfter: string;
    debtBefore: Decimal;
    debtAfter: Decimal;
  } | null;
  /** Lo que pasa a saldo a favor. Nunca negativo. */
  creditAmount: Decimal;
  noCreditReason: NoCreditReason | null;
}

/**
 * La cuenta de una conclusión:
 *
 *   valor consumido = sesiones realizadas × precio de sesión suelta
 *   precio nuevo    = el menor entre el precio actual y el valor consumido
 *   total nuevo     = los demás paquetes de la orden + el precio nuevo
 *   a saldo         = lo pagado neto de la orden − el total nuevo, si es positivo
 *
 * El precio nunca sube y el saldo nunca baja: pedir la conclusión no aumenta
 * la deuda ni deja al paciente debiendo. Lo pagado se mira sobre la orden
 * entera, no por paquete: los pagos son de la orden.
 */
export function calculateConclusion(input: ConclusionInput): ConclusionFigures {
  const consumedValue = input.unitPrice.times(input.attendedSessions);
  const finalPriceAfter = Prisma.Decimal.min(input.finalPrice, consumedValue);
  const discountAfter = input.originalPrice.minus(finalPriceAfter);
  const priceDropped = finalPriceAfter.lessThan(input.finalPrice);

  if (!input.order) {
    return { consumedValue, finalPriceAfter, discountAfter, order: null, creditAmount: ZERO, noCreditReason: 'no_payment_order' };
  }

  const { order } = input;
  const debtBefore = Prisma.Decimal.max(order.totalBefore.minus(order.paidNet), ZERO);

  // Una orden ya cancelada no se toca ni devuelve nada: sus pagos se anularon
  // al cancelarla (o ya se devolvieron con otra conclusión).
  if (order.statusBefore === 'cancelled') {
    return {
      consumedValue, finalPriceAfter, discountAfter,
      order: { totalAfter: order.totalBefore, statusAfter: order.statusBefore, debtBefore: ZERO, debtAfter: ZERO },
      creditAmount: ZERO,
      noCreditReason: 'order_cancelled',
    };
  }

  const totalAfter = order.otherPackagesTotal.plus(finalPriceAfter);
  const creditAmount = Prisma.Decimal.max(order.paidNet.minus(totalAfter), ZERO);
  const debtAfter = Prisma.Decimal.max(totalAfter.minus(order.paidNet), ZERO);
  // Una orden que se queda en cero (no se hizo ninguna sesión) se cancela: ya
  // no cobra nada. Sus pagos no se anulan: ese dinero se cobró y ahora es saldo.
  const statusAfter = totalAfter.isZero() && order.totalBefore.greaterThan(0)
    ? 'cancelled'
    : deriveOrderStatus(totalAfter, order.paidNet.minus(creditAmount));

  let noCreditReason: NoCreditReason | null = null;
  if (creditAmount.isZero()) {
    if (!order.paidNet.greaterThan(0)) noCreditReason = 'nothing_paid';
    else if (!priceDropped) noCreditReason = 'sessions_cover_price';
    else if (order.otherPackages > 0) noCreditReason = 'other_packages_first';
    else noCreditReason = 'debt_remains';
  }

  return {
    consumedValue, finalPriceAfter, discountAfter,
    order: { totalAfter, statusAfter, debtBefore, debtAfter },
    creditAmount,
    noCreditReason,
  };
}

// ---------------------------------------------------------------------------
// Lo que llega en la petición
// ---------------------------------------------------------------------------

export function parseClientRequestId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 64 || !/^[\w-]+$/.test(value)) {
    throw new AppError('El identificador de la operación no es válido: recargue la página e inténtelo de nuevo', 400);
  }
  return value;
}

export function parseNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new AppError('Nota inválida', 400);
  const note = value.trim();
  if (note.length > NOTE_MAX_LENGTH) throw new AppError(`La nota no puede pasar de ${NOTE_MAX_LENGTH} caracteres`, 400);
  return note === '' ? null : note;
}

export function parseExpectedAmount(value: unknown): Decimal {
  let amount: Decimal;
  try {
    amount = new Prisma.Decimal(typeof value === 'number' || typeof value === 'string' ? value : NaN);
  } catch {
    throw new AppError('Falta el monto del resumen: vuelva a abrirlo', 400);
  }
  if (!amount.isFinite() || amount.isNegative() || !amount.equals(amount.toDecimalPlaces(2))) {
    throw new AppError('Falta el monto del resumen: vuelva a abrirlo', 400);
  }
  return amount;
}

export interface ConcludeInput {
  reason: ConcludeReason;
  note: string | null;
  clientRequestId: string;
  expectedCreditAmount: Decimal;
}

export function parseConcludeInput(body: unknown): ConcludeInput {
  const raw = (body ?? {}) as Record<string, unknown>;
  if (typeof raw.reason !== 'string' || !Object.prototype.hasOwnProperty.call(CONCLUDE_REASONS, raw.reason)) {
    throw new AppError('Indique el motivo de la conclusión', 400);
  }
  const reason = raw.reason as ConcludeReason;
  const note = parseNote(raw.note);
  if (reason === 'other' && !note) {
    throw new AppError('Con el motivo «Otro» escriba una nota', 400);
  }
  return {
    reason,
    note,
    clientRequestId: parseClientRequestId(raw.clientRequestId),
    expectedCreditAmount: parseExpectedAmount(raw.expectedCreditAmount),
  };
}

export interface RevertInput {
  reason: string;
  clientRequestId: string;
}

export function parseRevertInput(body: unknown): RevertInput {
  const raw = (body ?? {}) as Record<string, unknown>;
  const reason = parseNote(raw.reason);
  if (!reason) throw new AppError('Indique por qué se deshace la conclusión', 400);
  return { reason, clientRequestId: parseClientRequestId(raw.clientRequestId) };
}

/** Texto que queda en el paquete: «Otro: se mudó de ciudad». */
function concludeReasonText(reason: ConcludeReason, note: string | null): string {
  return note ? `${CONCLUDE_REASONS[reason]}: ${note}` : CONCLUDE_REASONS[reason];
}

// ---------------------------------------------------------------------------
// Estado del paquete y resumen
// ---------------------------------------------------------------------------

export interface PackageSession {
  id: string;
  sessionNumber: number | null;
  appointmentId: string;
  status: string;
  scheduledDate: Date;
}

export interface PackageState {
  id: string;
  patientId: string;
  serviceId: string;
  serviceName: string;
  packageLabel: string | null;
  servicePackageId: string;
  totalSessions: number;
  originalPrice: Decimal;
  finalPrice: Decimal;
  discount: Decimal;
  unitPrice: Decimal;
  unitPriceSource: 'sale' | 'backfill';
  concludedAt: Date | null;
  concludeReason: string | null;
  hasCommission: boolean;
  balance: Decimal;
  sessions: PackageSession[];
  order: (ConclusionOrderInput & { id: string }) | null;
  /** Es el regalo de una golden offer. */
  isGift: boolean;
  /**
   * Regalos de la misma golden offer que el paciente ya se hizo: si abandona lo
   * pagado, dejan de ser regalo y se cobran a precio de lista. Vacío si este
   * paquete no es lo pagado de una golden offer o ya está concluido.
   */
  giftCharges: GiftCharge[];
  /**
   * Regalos de la misma golden offer que siguen pendientes sin haberse hecho.
   * Mientras existan no se puede dejar lo pagado: el regalo quedaría gratis sin
   * su tratamiento. Primero se quita el regalo («No quiere el regalo»).
   */
  pendingGifts: string[];
}

export interface GiftCharge {
  serviceInstanceId: string;
  serviceName: string;
  attendedSessions: number;
  /** Lo que pasa a costar: sesiones hechas a precio de sesión suelta, sin pasar de su precio de lista. */
  amount: Decimal;
  discountAfter: Decimal;
  /** Su orden de pago (null = sin orden: queda pendiente de cobro). */
  paymentOrderId: string | null;
}

/**
 * Los regalos ya hechos de la golden offer de `instance` (lo pagado de la oferta).
 * Regla del dueño: si el paciente se hizo el regalo y abandona el tratamiento
 * pagado, el regalo se cobra a precio de lista.
 */
async function loadGiftCharges(
  db: Db,
  instance: { id: string; goldenOfferSaleId: string | null; isGift: boolean; concludedAt: Date | null },
): Promise<{ charges: GiftCharge[]; pending: string[] }> {
  if (!instance.goldenOfferSaleId || instance.isGift || instance.concludedAt) return { charges: [], pending: [] };
  const gifts = await db.serviceInstance.findMany({
    where: { goldenOfferSaleId: instance.goldenOfferSaleId, isGift: true, id: { not: instance.id }, finalPrice: 0 },
    select: {
      id: true, originalPrice: true, unitSessionPrice: true, paymentOrderId: true, concludedAt: true,
      service: { select: { name: true } },
      servicePackage: { select: { unitPrice: true } },
      appointmentServices: {
        where: { deletedAt: null, appointment: { status: 'attended' } },
        select: { id: true },
      },
    },
    orderBy: { id: 'asc' },
  });
  const pending = gifts
    .filter((gift) => gift.appointmentServices.length === 0 && !gift.concludedAt)
    .map((gift) => gift.service.name);
  const charges = gifts
    .filter((gift) => gift.appointmentServices.length > 0)
    .map((gift) => {
      const attended = gift.appointmentServices.length;
      const amount = Prisma.Decimal.min(
        gift.originalPrice,
        (gift.unitSessionPrice ?? gift.servicePackage.unitPrice).times(attended),
      );
      return {
        serviceInstanceId: gift.id,
        serviceName: gift.service.name,
        attendedSessions: attended,
        amount,
        discountAfter: gift.originalPrice.minus(amount),
        paymentOrderId: gift.paymentOrderId,
      };
    })
    .filter((gift) => gift.amount.greaterThan(0));
  return { charges, pending };
}

/** Todo lo que hace falta para calcular, leído de una vez. */
export async function loadPackageState(db: Db, serviceInstanceId: string): Promise<PackageState> {
  const instance = await db.serviceInstance.findUnique({
    where: { id: serviceInstanceId },
    select: {
      id: true, patientId: true, serviceId: true, servicePackageId: true, totalSessions: true,
      originalPrice: true, finalPrice: true, discount: true,
      unitSessionPrice: true, unitSessionPriceSource: true,
      concludedAt: true, concludeReason: true, paymentOrderId: true,
      goldenOfferSaleId: true, isGift: true,
      service: { select: { name: true } },
      servicePackage: { select: { label: true, unitPrice: true } },
      patient: { select: { accountBalance: true } },
      commissions: { where: BINDING_COMMISSIONS, select: { id: true }, take: 1 },
      appointmentServices: {
        where: { deletedAt: null },
        select: {
          id: true, sessionNumber: true, appointmentId: true,
          appointment: { select: { status: true, scheduledDate: true } },
        },
      },
    },
  });
  if (!instance) throw new AppError('Tratamiento no encontrado', 404);

  const { charges: giftCharges, pending: pendingGifts } = await loadGiftCharges(db, instance);

  let order: PackageState['order'] = null;
  if (instance.paymentOrderId) {
    // Una consulta tras otra: dentro de una transacción hay una sola conexión.
    const paymentOrder = await db.paymentOrder.findUnique({
      where: { id: instance.paymentOrderId },
      select: { id: true, totalAmount: true, status: true },
    });
    if (!paymentOrder) throw new AppError('Orden de pago no encontrada', 404);
    const others = await db.serviceInstance.findMany({
      where: { paymentOrderId: paymentOrder.id, id: { not: instance.id } },
      select: { finalPrice: true },
    });
    order = {
      id: paymentOrder.id,
      totalBefore: paymentOrder.totalAmount,
      statusBefore: paymentOrder.status,
      // Los regalos de la misma orden que pasan a cobrarse suben el total que
      // queda: lo pagado los cubre antes de devolver nada a saldo.
      otherPackagesTotal: others
        .reduce((sum, other) => sum.plus(other.finalPrice), ZERO)
        .plus(giftCharges
          .filter((gift) => gift.paymentOrderId === paymentOrder.id)
          .reduce((sum, gift) => sum.plus(gift.amount), ZERO)),
      otherPackages: others.length,
      paidNet: await getOrderPaidNet(db, paymentOrder.id),
    };
  }

  return {
    id: instance.id,
    patientId: instance.patientId,
    serviceId: instance.serviceId,
    serviceName: instance.service.name,
    packageLabel: instance.servicePackage.label,
    servicePackageId: instance.servicePackageId,
    totalSessions: instance.totalSessions,
    originalPrice: instance.originalPrice,
    finalPrice: instance.finalPrice,
    discount: instance.discount,
    // Sin foto del día de la venta (lo vendido durante un despliegue): el catálogo de hoy.
    unitPrice: instance.unitSessionPrice ?? instance.servicePackage.unitPrice,
    unitPriceSource: instance.unitSessionPrice !== null && instance.unitSessionPriceSource === 'sale' ? 'sale' : 'backfill',
    concludedAt: instance.concludedAt,
    concludeReason: instance.concludeReason,
    hasCommission: instance.commissions.length > 0,
    balance: instance.patient.accountBalance,
    sessions: instance.appointmentServices.map((session) => ({
      id: session.id,
      sessionNumber: session.sessionNumber,
      appointmentId: session.appointmentId,
      status: session.appointment.status,
      scheduledDate: session.appointment.scheduledDate,
    })),
    order,
    isGift: instance.isGift,
    giftCharges,
    pendingGifts,
  };
}

const attendedOf = (state: PackageState): number => state.sessions.filter((s) => s.status === 'attended').length;

/** Sesiones que la conclusión da de baja: las de citas reservadas y «no asistió». */
const removableOf = (state: PackageState): PackageSession[] =>
  state.sessions.filter((s) => s.status === 'reserved' || s.status === 'no_show');

/**
 * Citas reservadas que se quedan sin ningún tratamiento al dar de baja estas
 * sesiones: pasan a canceladas. Las «no asistió» conservan su estado.
 */
export async function appointmentsLeftEmpty(db: Db, removed: readonly PackageSession[]): Promise<Set<string>> {
  const reserved = removed.filter((s) => s.status === 'reserved');
  const result = new Set<string>();
  if (reserved.length === 0) return result;
  const removedIds = removed.map((s) => s.id);
  const appointmentIds = [...new Set(reserved.map((s) => s.appointmentId))];
  const remaining = await db.session.groupBy({
    by: ['appointmentId'],
    where: { appointmentId: { in: appointmentIds }, deletedAt: null, id: { notIn: removedIds } },
    _count: { _all: true },
  });
  const stillUsed = new Set(remaining.map((row) => row.appointmentId));
  for (const appointmentId of appointmentIds) {
    if (!stillUsed.has(appointmentId)) result.add(appointmentId);
  }
  return result;
}

/**
 * Cancela las citas reservadas que se quedaron sin tratamientos y lo deja en el
 * historial de cada una (quién, cuándo y por qué). Devuelve cuántas canceló.
 */
export async function cancelEmptiedAppointments(
  tx: Db,
  leftEmpty: ReadonlySet<string>,
  reason: string,
  userId: string,
): Promise<number> {
  if (leftEmpty.size === 0) return 0;
  // Se relee cuáles siguen reservadas: sólo esas se cancelan y sólo de esas se escribe.
  const reserved = await tx.appointment.findMany({
    where: { id: { in: [...leftEmpty] }, status: 'reserved' },
    select: { id: true },
  });
  const ids = reserved.map((appointment) => appointment.id);
  if (ids.length === 0) return 0;
  await tx.appointment.updateMany({
    where: { id: { in: ids }, status: 'reserved' },
    data: { status: 'cancelled' },
  });
  for (const appointmentId of ids) {
    await recordStatusChange(tx, { appointmentId, fromStatus: 'reserved', toStatus: 'cancelled', reason, userId });
  }
  return ids.length;
}

export interface ConclusionSummary {
  serviceInstanceId: string;
  patientId: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  attendedSessions: number;
  unitPrice: number;
  /** 'backfill': el precio por sesión no es el del día de la venta, es el del catálogo. */
  unitPriceSource: 'sale' | 'backfill';
  consumedValue: number;
  finalPriceBefore: number;
  finalPriceAfter: number;
  paymentOrder: {
    id: string;
    totalBefore: number;
    totalAfter: number;
    statusBefore: string;
    statusAfter: string;
    paidNet: number;
    debtBefore: number;
    debtAfter: number;
    otherPackages: number;
  } | null;
  creditAmount: number;
  noCreditReason: NoCreditReason | null;
  balanceBefore: number;
  balanceAfter: number;
  removedSessions: {
    sessionNumber: number | null;
    appointmentId: string;
    scheduledDate: Date;
    appointmentStatus: string;
    cancelsAppointment: boolean;
  }[];
  /** La comisión de quien vendió el paquete no cambia al concluir. */
  hasCommission: boolean;
  /** Es el regalo de una golden offer: concluirlo es «el cliente desistió del regalo». */
  isGift: boolean;
  /** Regalos ya hechos de su golden offer que pasan a cobrarse a precio de lista. */
  giftCharges: { serviceInstanceId: string; serviceName: string; attendedSessions: number; amount: number }[];
  /** Lo que impide concluir ahora mismo (vacío = se puede). */
  blockers: string[];
}

function figuresOf(state: PackageState): ConclusionFigures {
  return calculateConclusion({
    attendedSessions: attendedOf(state),
    unitPrice: state.unitPrice,
    originalPrice: state.originalPrice,
    finalPrice: state.finalPrice,
    order: state.order,
  });
}

function blockersOf(state: PackageState): string[] {
  const blockers: string[] = [];
  if (state.sessions.some((s) => s.status === 'in_progress')) blockers.push(IN_PROGRESS_BLOCKER);
  for (const gift of state.pendingGifts) {
    blockers.push(`Esta golden offer tiene un regalo sin hacer (${gift}). Quítelo primero con «No quiere el regalo»: sin lo pagado, el regalo no se entrega.`);
  }
  return blockers;
}

function assertCanBeConcluded(state: PackageState): void {
  if (state.concludedAt) throw new AppError(ALREADY_CONCLUDED, 409);
  if (attendedOf(state) >= state.totalSessions) {
    throw new AppError('Este tratamiento ya completó todas sus sesiones: no hay nada que concluir', 409);
  }
}

function summarize(state: PackageState, figures: ConclusionFigures, leftEmpty: ReadonlySet<string>): ConclusionSummary {
  return {
    serviceInstanceId: state.id,
    patientId: state.patientId,
    serviceName: state.serviceName,
    packageLabel: state.packageLabel,
    totalSessions: state.totalSessions,
    attendedSessions: attendedOf(state),
    unitPrice: money(state.unitPrice),
    unitPriceSource: state.unitPriceSource,
    consumedValue: money(figures.consumedValue),
    finalPriceBefore: money(state.finalPrice),
    finalPriceAfter: money(figures.finalPriceAfter),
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
        otherPackages: state.order.otherPackages,
      }
      : null,
    creditAmount: money(figures.creditAmount),
    noCreditReason: figures.noCreditReason,
    balanceBefore: money(state.balance),
    balanceAfter: money(state.balance.plus(figures.creditAmount)),
    removedSessions: removableOf(state)
      .map((session) => ({
        sessionNumber: session.sessionNumber,
        appointmentId: session.appointmentId,
        scheduledDate: session.scheduledDate,
        appointmentStatus: session.status,
        cancelsAppointment: leftEmpty.has(session.appointmentId),
      }))
      .sort((a, b) => a.scheduledDate.getTime() - b.scheduledDate.getTime()),
    hasCommission: state.hasCommission,
    isGift: state.isGift,
    giftCharges: state.giftCharges.map((gift) => ({
      serviceInstanceId: gift.serviceInstanceId,
      serviceName: gift.serviceName,
      attendedSessions: gift.attendedSessions,
      amount: money(gift.amount),
    })),
    blockers: blockersOf(state),
  };
}

/** Lo que pasaría al concluir, sin guardar nada. */
export async function previewConclusion(serviceInstanceId: string): Promise<ConclusionSummary> {
  const state = await loadPackageState(prisma, serviceInstanceId);
  assertCanBeConcluded(state);
  const leftEmpty = await appointmentsLeftEmpty(prisma, removableOf(state));
  return summarize(state, figuresOf(state), leftEmpty);
}

// ---------------------------------------------------------------------------
// Reintentos
// ---------------------------------------------------------------------------

export type AdjustmentKind = 'early_conclusion' | 'conclusion_reversal' | 'package_change';

export interface AdjustmentResult {
  /** null sólo al deshacer una conclusión anterior a este historial (no movió dinero). */
  adjustmentId: string | null;
  serviceInstanceId: string;
  kind: AdjustmentKind;
  /** Con signo: lo que sumó (concluir) o restó (deshacer) al saldo a favor. */
  balanceDelta: number;
  balanceAfter: number;
  finalPriceBefore: number;
  finalPriceAfter: number;
  /** true: esta operación ya se había guardado; se devuelve lo guardado. */
  replayed: boolean;
}

export const RESULT_FIELDS = {
  id: true, serviceInstanceId: true, kind: true, servicePackageIdAfter: true,
  balanceDelta: true, balanceAfter: true, finalPriceBefore: true, finalPriceAfter: true,
} satisfies Prisma.ServiceInstanceAdjustmentSelect;

type StoredAdjustment = Prisma.ServiceInstanceAdjustmentGetPayload<{ select: typeof RESULT_FIELDS }>;

export function toResult(adjustment: StoredAdjustment, replayed: boolean): AdjustmentResult {
  return {
    adjustmentId: adjustment.id,
    serviceInstanceId: adjustment.serviceInstanceId,
    kind: adjustment.kind as AdjustmentKind,
    balanceDelta: money(adjustment.balanceDelta),
    balanceAfter: money(adjustment.balanceAfter),
    finalPriceBefore: money(adjustment.finalPriceBefore),
    finalPriceAfter: money(adjustment.finalPriceAfter),
    replayed,
  };
}

/**
 * Si esta persona ya guardó una operación con ese identificador, la devuelve:
 * tras un envío cuya respuesta se perdió, el reintento encuentra el paquete ya
 * concluido y recepción no sabría si el saldo se acreditó. Un identificador
 * usado en otra cosa es un error, no un reintento.
 */
async function findReplay(
  userId: string,
  clientRequestId: string,
  serviceInstanceId: string,
  kind: AdjustmentKind,
  servicePackageIdAfter?: string,
): Promise<AdjustmentResult | null> {
  const existing = await prisma.serviceInstanceAdjustment.findUnique({
    where: { createdById_clientRequestId: { createdById: userId, clientRequestId } },
    select: RESULT_FIELDS,
  });
  if (!existing) return null;
  if (
    existing.serviceInstanceId !== serviceInstanceId || existing.kind !== kind
    || (servicePackageIdAfter !== undefined && existing.servicePackageIdAfter !== servicePackageIdAfter)
  ) {
    throw new AppError('Esta operación ya se registró con otros datos: recargue la página', 409);
  }
  return toResult(existing, true);
}

/** ¿Es el choque del índice único (persona, identificador)? Dos envíos que llegaron a la vez. */
function isClientRequestConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const text = `${error.message} ${error.meta ? JSON.stringify(error.meta) : ''}`;
  return text.includes('client_request') || text.includes('clientRequestId');
}

/**
 * Ejecuta la operación con el reintento resuelto antes y después: antes, por si
 * ya se guardó; después, por si otro envío idéntico se guardó a la vez (el
 * choque se captura fuera de la transacción, que ya se deshizo).
 */
export async function withReplay(
  userId: string,
  clientRequestId: string,
  serviceInstanceId: string,
  kind: AdjustmentKind,
  run: () => Promise<AdjustmentResult>,
  /** En un cambio de paquete: el paquete nuevo también tiene que coincidir. */
  servicePackageIdAfter?: string,
): Promise<AdjustmentResult> {
  const replayed = await findReplay(userId, clientRequestId, serviceInstanceId, kind, servicePackageIdAfter);
  if (replayed) return replayed;
  try {
    return await run();
  } catch (error) {
    if (!isClientRequestConflict(error)) throw error;
    const saved = await findReplay(userId, clientRequestId, serviceInstanceId, kind, servicePackageIdAfter);
    if (saved) return saved;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Concluir
// ---------------------------------------------------------------------------

/**
 * Concluye el tratamiento. Bloqueos, en el orden de todo el sistema: citas ->
 * orden de pago -> paquete -> paciente.
 *
 * Se bloquean todas las citas que tienen una sesión del paquete, no sólo las
 * que se van a tocar: atender, deshacer una atención o reactivar una cita
 * empiezan bloqueando su cita, así que esperan a que esto termine y ya ven el
 * tratamiento concluido.
 */
export async function concludeServiceInstance(
  userId: string,
  serviceInstanceId: string,
  input: ConcludeInput,
): Promise<AdjustmentResult> {
  return withReplay(userId, input.clientRequestId, serviceInstanceId, 'early_conclusion', () =>
    prisma.$transaction((tx) => concludeInTransaction(tx, userId, serviceInstanceId, input)));
}

async function concludeInTransaction(
  tx: Db,
  userId: string,
  serviceInstanceId: string,
  input: ConcludeInput,
): Promise<AdjustmentResult> {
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
  assertCanBeConcluded(state);
  // Entre la lectura previa y los bloqueos pudo entrar una cita nueva o cambiar
  // la orden: con el paquete ya bloqueado no puede volver a pasar.
  if ((state.order?.id ?? null) !== found.paymentOrderId || state.sessions.some((s) => !lockedAppointments.has(s.appointmentId))) {
    throw new AppError(CHANGED_WHILE_SAVING, 409);
  }
  // «Desistió del regalo» es del regalo, y el regalo no tiene otro motivo: así
  // la ficha dice siempre por qué no se hizo.
  if ((input.reason === GIFT_DECLINED_REASON) !== state.isGift) {
    throw new AppError(
      state.isGift
        ? 'Este tratamiento es un regalo: conclúyalo con el motivo «El cliente desistió del regalo»'
        : 'Ese motivo es sólo para el regalo de una golden offer',
      400,
    );
  }
  const [blocker] = blockersOf(state);
  if (blocker) throw new AppError(blocker, 409);

  const figures = figuresOf(state);
  if (!figures.creditAmount.equals(input.expectedCreditAmount)) {
    throw new AppError(AMOUNTS_CHANGED, 409);
  }

  const now = new Date();
  const reasonText = concludeReasonText(input.reason, input.note);

  // 1. El paquete: precio nuevo y cierre. totalSessions no se toca: la ficha
  //    sigue diciendo «2 de 3».
  await tx.serviceInstance.update({
    where: { id: state.id },
    data: {
      finalPrice: figures.finalPriceAfter,
      discount: figures.discountAfter,
      concludedAt: now,
      concludedById: userId,
      concludeReason: reasonText,
    },
  });

  // 2. Las sesiones que quedaban agendadas (y las de inasistencias, que podrían
  //    reactivarse) se dan de baja. Las realizadas no se tocan.
  const removed = removableOf(state);
  const leftEmpty = await appointmentsLeftEmpty(tx, removed);
  if (removed.length > 0) {
    await tx.session.updateMany({
      where: { id: { in: removed.map((s) => s.id) } },
      data: { deletedAt: now, deletedById: userId, deleteReason: SESSION_DELETE_REASON },
    });
  }
  // Su reserva, si la tenía, ya es saldo a favor del paciente y se conserva.
  await cancelEmptiedAppointments(tx, leftEmpty, SESSION_DELETE_REASON, userId);

  // 2.5 Los regalos de su golden offer que el paciente ya se hizo dejan de ser
  //     regalo: se cobran a precio de lista. Los de esta misma orden entran en
  //     el recálculo de abajo; los de otra orden recalculan la suya.
  for (const gift of state.giftCharges) {
    await tx.serviceInstance.update({
      where: { id: gift.serviceInstanceId },
      data: { finalPrice: gift.amount, discount: gift.discountAfter },
    });
    if (gift.paymentOrderId && gift.paymentOrderId !== state.order?.id) {
      await lockPaymentOrder(tx, gift.paymentOrderId);
      await recalculatePaymentOrder(tx, gift.paymentOrderId);
    }
  }

  // 3. La orden de pago, con el recálculo único.
  let orderAfter: { total: Decimal; status: string } | null = null;
  if (state.order && figures.order) {
    if (state.order.statusBefore === 'cancelled') {
      orderAfter = { total: state.order.totalBefore, status: 'cancelled' };
    } else {
      const recalculated = await recalculatePaymentOrder(tx, state.order.id);
      orderAfter = { total: recalculated.totalAmount, status: recalculated.status };
      if (figures.order.statusAfter === 'cancelled') {
        await tx.paymentOrder.update({
          where: { id: state.order.id },
          data: {
            status: 'cancelled',
            cancelledAt: now,
            cancelledById: userId,
            cancelReason: `Tratamiento cancelado: ${reasonText}`,
          },
        });
        orderAfter.status = 'cancelled';
      }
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
      kind: 'early_conclusion',
      servicePackageIdBefore: state.servicePackageId,
      servicePackageIdAfter: state.servicePackageId,
      totalSessionsBefore: state.totalSessions,
      totalSessionsAfter: state.totalSessions,
      finalPriceBefore: state.finalPrice,
      finalPriceAfter: figures.finalPriceAfter,
      discountBefore: state.discount,
      discountAfter: figures.discountAfter,
      orderTotalBefore: state.order?.totalBefore ?? null,
      orderTotalAfter: orderAfter?.total ?? null,
      orderStatusBefore: (state.order?.statusBefore as PaymentOrderStatus | undefined) ?? null,
      orderStatusAfter: (orderAfter?.status as PaymentOrderStatus | undefined) ?? null,
      attendedSessions: attendedOf(state),
      unitPriceUsed: state.unitPrice,
      unitPriceSource: state.unitPriceSource,
      paidNetBefore: state.order?.paidNet ?? ZERO,
      balanceDelta: figures.creditAmount,
      balanceAfter,
      reason: input.reason,
      note: input.note,
      createdById: userId,
      clientRequestId: input.clientRequestId,
    },
    select: RESULT_FIELDS,
  });

  console.log(JSON.stringify({
    event: 'package_concluded',
    service_instance_id: state.id,
    payment_order_id: state.order?.id ?? null,
    attended_sessions: attendedOf(state),
    final_price_before: state.finalPrice.toFixed(2),
    final_price_after: figures.finalPriceAfter.toFixed(2),
    credited: figures.creditAmount.toFixed(2),
    removed_sessions: removed.length,
    cancelled_appointments: leftEmpty.size,
    gifts_charged: state.giftCharges.map((gift) => ({ id: gift.serviceInstanceId, amount: gift.amount.toFixed(2) })),
  }));

  return toResult(adjustment, false);
}

// ---------------------------------------------------------------------------
// Deshacer una conclusión (sólo administración)
// ---------------------------------------------------------------------------

const REVERSAL_SOURCE_FIELDS = {
  id: true, finalPriceBefore: true, discountBefore: true, balanceDelta: true,
  orderStatusBefore: true, orderStatusAfter: true, unitPriceUsed: true, unitPriceSource: true,
} satisfies Prisma.ServiceInstanceAdjustmentSelect;

type ReversalSource = Prisma.ServiceInstanceAdjustmentGetPayload<{ select: typeof REVERSAL_SOURCE_FIELDS }>;

/**
 * La conclusión vigente del paquete: la última que no se ha deshecho. Un
 * tratamiento concluido antes de que existiera este historial no tiene: sólo
 * se había marcado la fecha, sin tocar precio ni dinero.
 */
function findLiveConclusion(db: Db, serviceInstanceId: string): Promise<ReversalSource | null> {
  return db.serviceInstanceAdjustment.findFirst({
    where: { serviceInstanceId, kind: 'early_conclusion', revertedBy: { is: null } },
    orderBy: { createdAt: 'desc' },
    select: REVERSAL_SOURCE_FIELDS,
  });
}

interface ReversalFigures {
  /** Lo que se descuenta del saldo a favor (lo que la conclusión acreditó). */
  creditAmount: Decimal;
  finalPriceAfter: Decimal;
  discountAfter: Decimal;
  /** La conclusión canceló la orden (se quedó en cero): al deshacer vuelve a cobrar. */
  revivesOrder: boolean;
  order: { totalAfter: Decimal; statusAfter: string; debtAfter: Decimal } | null;
}

function calculateReversal(state: PackageState, source: ReversalSource | null): ReversalFigures {
  const creditAmount = source?.balanceDelta ?? ZERO;
  const finalPriceAfter = source?.finalPriceBefore ?? state.finalPrice;
  const discountAfter = source?.discountBefore ?? state.discount;

  if (!state.order) {
    return { creditAmount, finalPriceAfter, discountAfter, revivesOrder: false, order: null };
  }
  const revivesOrder = state.order.statusBefore === 'cancelled'
    && source?.orderStatusAfter === 'cancelled'
    && source.orderStatusBefore !== 'cancelled';
  if (state.order.statusBefore === 'cancelled' && !revivesOrder) {
    return {
      creditAmount, finalPriceAfter, discountAfter, revivesOrder,
      order: { totalAfter: state.order.totalBefore, statusAfter: 'cancelled', debtAfter: ZERO },
    };
  }
  const totalAfter = state.order.otherPackagesTotal.plus(finalPriceAfter);
  // Lo devuelto vuelve a contar como pagado de la orden.
  const paidNetAfter = state.order.paidNet.plus(creditAmount);
  return {
    creditAmount, finalPriceAfter, discountAfter, revivesOrder,
    order: {
      totalAfter,
      statusAfter: deriveOrderStatus(totalAfter, paidNetAfter),
      debtAfter: Prisma.Decimal.max(totalAfter.minus(paidNetAfter), ZERO),
    },
  };
}

export interface ReversalSummary {
  serviceInstanceId: string;
  patientId: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  attendedSessions: number;
  concludedAt: Date;
  concludeReason: string | null;
  finalPriceBefore: number;
  finalPriceAfter: number;
  /** Lo que se descuenta del saldo a favor. */
  creditAmount: number;
  balanceBefore: number;
  balanceAfter: number;
  paymentOrder: {
    id: string;
    totalBefore: number;
    totalAfter: number;
    statusBefore: string;
    statusAfter: string;
    debtAfter: number;
  } | null;
  blockers: string[];
}

/** Lo que pasaría al deshacer la conclusión, sin guardar nada. */
export async function previewConclusionReversal(serviceInstanceId: string): Promise<ReversalSummary> {
  const state = await loadPackageState(prisma, serviceInstanceId);
  if (!state.concludedAt) throw new AppError('Este tratamiento no está concluido', 409);
  const figures = calculateReversal(state, await findLiveConclusion(prisma, serviceInstanceId));
  const enough = state.balance.greaterThanOrEqualTo(figures.creditAmount);
  return {
    serviceInstanceId: state.id,
    patientId: state.patientId,
    serviceName: state.serviceName,
    packageLabel: state.packageLabel,
    totalSessions: state.totalSessions,
    attendedSessions: attendedOf(state),
    concludedAt: state.concludedAt,
    concludeReason: state.concludeReason,
    finalPriceBefore: money(state.finalPrice),
    finalPriceAfter: money(figures.finalPriceAfter),
    creditAmount: money(figures.creditAmount),
    balanceBefore: money(state.balance),
    balanceAfter: money(Prisma.Decimal.max(state.balance.minus(figures.creditAmount), ZERO)),
    paymentOrder: state.order && figures.order
      ? {
        id: state.order.id,
        totalBefore: money(state.order.totalBefore),
        totalAfter: money(figures.order.totalAfter),
        statusBefore: state.order.statusBefore,
        statusAfter: figures.order.statusAfter,
        debtAfter: money(figures.order.debtAfter),
      }
      : null,
    blockers: enough ? [] : [BALANCE_ALREADY_USED],
  };
}

/**
 * Deshace una conclusión: el paquete vuelve a su precio, el saldo que se había
 * acreditado se descuenta (si el paciente ya lo gastó o lo retiró, no se puede)
 * y la orden vuelve al estado que le corresponde. No devuelve las sesiones ni
 * las citas que se dieron de baja: se vuelven a agendar. La comisión no cambia.
 */
export async function revertConclusion(
  userId: string,
  serviceInstanceId: string,
  input: RevertInput,
): Promise<AdjustmentResult> {
  return withReplay(userId, input.clientRequestId, serviceInstanceId, 'conclusion_reversal', () =>
    prisma.$transaction((tx) => revertInTransaction(tx, userId, serviceInstanceId, input)));
}

/**
 * Deshace el cobro de los regalos que hizo la conclusión de lo pagado de una
 * golden offer: vuelven a S/ 0. Un regalo sólo tiene precio por ese camino.
 * Devuelve las órdenes de pago (distintas de la del paquete) que hay que recalcular.
 */
async function restoreChargedGifts(
  tx: Db,
  serviceInstanceId: string,
  instance: { paymentOrderId: string | null; goldenOfferSaleId: string | null; isGift: boolean },
): Promise<string[]> {
  if (!instance.goldenOfferSaleId || instance.isGift) return [];
  const charged = await tx.serviceInstance.findMany({
    where: {
      goldenOfferSaleId: instance.goldenOfferSaleId, isGift: true,
      id: { not: serviceInstanceId }, finalPrice: { gt: 0 },
    },
    select: { id: true, originalPrice: true, paymentOrderId: true },
  });
  for (const gift of charged) {
    // Cobrado en otra orden y ya pagado: devolverlo a regalo dejaría esa orden
    // en cero con dinero adentro. Se corrige primero ese pago.
    if (gift.paymentOrderId && gift.paymentOrderId !== instance.paymentOrderId
      && (await getOrderPaidNet(tx, gift.paymentOrderId)).greaterThan(0)) {
      throw new AppError(
        'El regalo que se cobró al concluir ya tiene pagos en su orden. Anule o corrija esos pagos antes de deshacer la conclusión',
        409,
      );
    }
    await tx.serviceInstance.update({
      where: { id: gift.id },
      data: { finalPrice: 0, discount: gift.originalPrice },
    });
  }
  return [...new Set(charged
    .map((gift) => gift.paymentOrderId)
    .filter((orderId): orderId is string => orderId !== null && orderId !== instance.paymentOrderId))].sort();
}

async function revertInTransaction(
  tx: Db,
  userId: string,
  serviceInstanceId: string,
  input: RevertInput,
): Promise<AdjustmentResult> {
  const found = await tx.serviceInstance.findUnique({
    where: { id: serviceInstanceId },
    select: { paymentOrderId: true, goldenOfferSaleId: true, isGift: true, concludedAt: true },
  });
  if (!found) throw new AppError('Tratamiento no encontrado', 404);

  if (found.paymentOrderId) await lockPaymentOrder(tx, found.paymentOrderId);
  await lockPackageCommissions(tx, [serviceInstanceId]);

  // Si al concluir se cobraron regalos de su golden offer, vuelven a ser
  // regalo antes de leer nada: el resto del cálculo ya los ve en S/ 0.
  const otherOrdersOfGifts = found.concludedAt ? await restoreChargedGifts(tx, serviceInstanceId, found) : [];

  const state = await loadPackageState(tx, serviceInstanceId);
  if (!state.concludedAt) throw new AppError('Este tratamiento no está concluido', 409);
  if ((state.order?.id ?? null) !== found.paymentOrderId) throw new AppError(CHANGED_WHILE_SAVING, 409);

  const source = await findLiveConclusion(tx, serviceInstanceId);
  const figures = calculateReversal(state, source);

  await tx.serviceInstance.update({
    where: { id: state.id },
    data: {
      finalPrice: figures.finalPriceAfter,
      discount: figures.discountAfter,
      concludedAt: null,
      concludedById: null,
      concludeReason: null,
    },
  });

  // Única excepción a «una orden cancelada no revive»: la que canceló esta
  // misma conclusión por haberse quedado en cero.
  if (state.order && figures.revivesOrder) {
    await tx.paymentOrder.update({
      where: { id: state.order.id },
      data: { status: 'pending', cancelledAt: null, cancelledById: null, cancelReason: null },
    });
  }

  let balanceAfter: Decimal;
  try {
    balanceAfter = await adjustPatientBalance(tx, state.patientId, figures.creditAmount.negated());
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 409) throw new AppError(BALANCE_ALREADY_USED, 409);
    throw error;
  }

  let result: AdjustmentResult;
  if (source) {
    const adjustment = await tx.serviceInstanceAdjustment.create({
      data: {
        serviceInstanceId: state.id,
        patientId: state.patientId,
        paymentOrderId: state.order?.id ?? null,
        kind: 'conclusion_reversal',
        revertsAdjustmentId: source.id,
        servicePackageIdBefore: state.servicePackageId,
        servicePackageIdAfter: state.servicePackageId,
        totalSessionsBefore: state.totalSessions,
        totalSessionsAfter: state.totalSessions,
        finalPriceBefore: state.finalPrice,
        finalPriceAfter: figures.finalPriceAfter,
        discountBefore: state.discount,
        discountAfter: figures.discountAfter,
        orderTotalBefore: state.order?.totalBefore ?? null,
        orderTotalAfter: figures.order?.totalAfter ?? null,
        orderStatusBefore: (state.order?.statusBefore as PaymentOrderStatus | undefined) ?? null,
        orderStatusAfter: (figures.order?.statusAfter as PaymentOrderStatus | undefined) ?? null,
        attendedSessions: attendedOf(state),
        unitPriceUsed: source.unitPriceUsed,
        unitPriceSource: source.unitPriceSource,
        paidNetBefore: state.order?.paidNet ?? ZERO,
        balanceDelta: figures.creditAmount.negated(),
        balanceAfter,
        reason: input.reason,
        createdById: userId,
        clientRequestId: input.clientRequestId,
      },
      select: RESULT_FIELDS,
    });
    result = toResult(adjustment, false);
  } else {
    // Conclusión anterior a este historial: sólo se había marcado la fecha.
    result = {
      adjustmentId: null,
      serviceInstanceId: state.id,
      kind: 'conclusion_reversal',
      balanceDelta: 0,
      balanceAfter: money(balanceAfter),
      finalPriceBefore: money(state.finalPrice),
      finalPriceAfter: money(figures.finalPriceAfter),
      replayed: false,
    };
  }

  // El recálculo va después de la constancia: lo devuelto que se descuenta del
  // saldo vuelve a contar como pagado de la orden.
  if (state.order && figures.order && figures.order.statusAfter !== 'cancelled') {
    const recalculated = await recalculatePaymentOrder(tx, state.order.id);
    if (!recalculated.totalAmount.equals(figures.order.totalAfter) || recalculated.status !== figures.order.statusAfter) {
      throw new AppError(CHANGED_WHILE_SAVING, 409);
    }
  }

  for (const orderId of otherOrdersOfGifts) {
    await lockPaymentOrder(tx, orderId);
    await recalculatePaymentOrder(tx, orderId);
  }

  console.log(JSON.stringify({
    event: 'package_conclusion_reverted',
    service_instance_id: state.id,
    payment_order_id: state.order?.id ?? null,
    reverts_adjustment_id: source?.id ?? null,
    final_price_before: state.finalPrice.toFixed(2),
    final_price_after: figures.finalPriceAfter.toFixed(2),
    debited: figures.creditAmount.toFixed(2),
    reason: input.reason,
  }));

  return result;
}
