import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { clinicDateKey, clinicDayStartUtc, shiftDateKey } from '../utils/dateUtils';
import {
  APPOINTMENT_CANCELLED_REASON,
  isOccupyingStatus,
  PACKAGE_CHANGED_REASON,
  TREATMENT_CONCLUDED_REASON,
} from './appointmentSessions.service';
import { PENDING_BILLING } from './paymentOrder.service';
import { orderBalance, type OrderPaymentLike } from './paymentOrderBalance.service';
import { matchesAbsence, parseLeadAbsence, type LeadAbsence } from './lastVisitAbsence';

/**
 * Deudas pendientes: quién debe, cuánto y de qué tratamiento.
 *
 * Es la misma cuenta que «Deuda pendiente» en la ficha del paciente
 * (`getPaymentOrderSummary`), para toda la clínica:
 *
 * - de cada orden de pago no cancelada, lo que falta pagar (`orderBalance`:
 *   sin pagos anulados, descontando lo devuelto a saldo, nunca negativo);
 * - más los paquetes vendidos que todavía no tienen orden de pago
 *   (`PENDING_BILLING`), a su precio final.
 *
 * El saldo a favor del paciente no se resta: el sistema no lo aplica solo.
 * Aquí sólo se consulta; cobrar sigue siendo registrar un pago en la orden.
 *
 * Además de cuánto, la lista dice cómo le fue a cada tratamiento que se debe:
 * a qué citas vino el paciente, a cuáles faltó, cuáles se cancelaron, cuáles
 * quedaron sin marcar y cuántas veces reagendó. Son hechos contados, sin
 * porcentaje ni puntaje, y ninguno cambia la deuda.
 */

type Decimal = Prisma.Decimal;
type Db = Pick<
  Prisma.TransactionClient,
  | 'paymentOrder'
  | 'serviceInstance'
  | 'serviceInstanceAdjustment'
  | 'session'
  | 'appointment'
  | 'appointmentChange'
  | 'patient'
>;

const ZERO = new Prisma.Decimal(0);
const DAY_MS = 24 * 60 * 60 * 1000;

/** `unpaid`: no ha pagado nada de lo que debe. `partial`: lo está pagando por partes. */
export type DebtSituation = 'unpaid' | 'partial';
export const DEBT_SITUATIONS: readonly DebtSituation[] = ['unpaid', 'partial'];

/** Tramos de antigüedad, por los días que lleva la deuda más antigua del paciente. */
export const DEBT_AGE_BUCKETS = ['0-30', '31-60', '61-90', '90+'] as const;
export type DebtAgeBucket = (typeof DEBT_AGE_BUCKETS)[number];

export const DEBT_SORTS = ['debt', 'oldest', 'lastPayment', 'attendedUnpaid', 'nextAppointment'] as const;
export type DebtSort = (typeof DEBT_SORTS)[number];

/**
 * Qué pide atención en la lista:
 * - `unmarked`: tiene una cita pasada que nadie marcó (sigue reservada o en atención);
 * - `missed`: faltó a una sesión y no tiene nueva fecha;
 * - `attendedUnpaid`: ya recibió sesiones que no ha pagado;
 * - `noNextAppointment`: no tiene ninguna cita por venir;
 * - `comingSoon`: su próxima cita es hoy o mañana (día de clínica): ahí se le puede cobrar.
 */
export const DEBT_ATTENTIONS = ['unmarked', 'missed', 'attendedUnpaid', 'noNextAppointment', 'comingSoon'] as const;
export type DebtAttention = (typeof DEBT_ATTENTIONS)[number];

export const DEBT_PAGE_DEFAULT = 20;
export const DEBT_PAGE_MAX = 100;

/** Estado de la cita de una sesión. `cancelled`: la cita se canceló y la sesión se dio de baja con ella. */
export type DebtSessionStatus = 'attended' | 'reserved' | 'in_progress' | 'no_show' | 'cancelled';
/** La última cita nunca es una cancelada. */
export type DebtAppointmentStatus = Exclude<DebtSessionStatus, 'cancelled'>;

/**
 * Qué hay que hacer con la cita de una sesión:
 * - `unmarked`: ya pasó (es de un día anterior a hoy) y sigue reservada o en
 *   atención: falta decir si el paciente vino;
 * - `missed`: el paciente no asistió, esa sesión no tiene nueva fecha y el
 *   tratamiento no está concluido: se puede reagendar.
 */
export type DebtSessionAction = 'unmarked' | 'missed';

/** Una sesión tal como se lee de la base, con el estado de su cita. */
export interface DebtSessionSource {
  /**
   * `null` en datos antiguos sin número, y también cuando el número ya no dice
   * nada del tratamiento de hoy: la falta cuya sesión se dio de baja al
   * concluir o al cambiar de paquete, y la cancelación anterior a un cambio de
   * paquete (que renumeró las sesiones). Se cuentan, pero no piden nueva fecha.
   */
  sessionNumber: number | null;
  appointmentId: string;
  date: Date;
  status: DebtSessionStatus;
  /** Sólo en las canceladas: cuándo y quién canceló la cita. */
  cancelledAt?: Date | null;
  cancelledBy?: string | null;
}

/** Una sesión del tratamiento con la cita en la que está (o estuvo, si se canceló). */
export interface DebtSession {
  sessionNumber: number | null;
  appointmentId: string;
  date: Date;
  status: DebtSessionStatus;
  /** Sólo en las canceladas: cuándo y quién canceló la cita. */
  cancelledAt: Date | null;
  cancelledBy: string | null;
  /** Dónde ofrecer botones; `null` si no hay nada que hacer. */
  needsAction: DebtSessionAction | null;
  /**
   * En una sesión de cita «no asistió» o cancelada: la cita (reservada, en
   * atención o atendida) que hoy tiene ese mismo número de sesión.
   */
  rescheduledIn: string | null;
}

export interface DebtAppointment {
  id: string;
  scheduledDate: Date;
  status: DebtAppointmentStatus;
}

/**
 * Asistencia a las citas de lo que se debe. En un tratamiento se cuentan
 * sesiones; en el paciente, `attended`, `noShow`, `cancelled` y `unmarked` son
 * citas distintas (una cita con dos tratamientos cuenta una vez) y
 * `rescheduled` y `withoutNewDate` son la suma de sus tratamientos.
 */
export interface DebtCounters {
  /** En citas atendidas. */
  attended: number;
  /** En citas «no asistió». */
  noShow: number;
  /** Dadas de baja al cancelar su cita (que sigue cancelada). */
  cancelled: number;
  /** En citas de un día anterior a hoy que siguen reservadas o en atención. */
  unmarked: number;
  /**
   * Veces que una sesión cambió de fecha: citas distintas que tuvieron el mismo
   * número de sesión, menos una, más los cambios de fecha hechos sobre la misma
   * cita (estos sólo se registran desde que existe el historial de citas).
   */
  rescheduled: number;
  /** Números de sesión que quedaron libres por una falta o una cancelación y hoy no están en ninguna cita. */
  withoutNewDate: number;
}

export interface DebtTreatment {
  serviceInstanceId: string;
  serviceName: string;
  /** Nombre del paquete en el catálogo («x6»), si tiene. */
  packageLabel: string | null;
  totalSessions: number;
  /** Sesiones realizadas, contadas de las citas atendidas. */
  attendedSessions: number;
  finalPrice: number;
  soldBy: string;
  concluded: boolean;
  counters: DebtCounters;
  /** Sus citas, de la más antigua a la más nueva, incluidas las canceladas. */
  sessions: DebtSession[];
}

/** Una deuda concreta: una orden de pago con saldo, o un paquete sin orden de pago. */
export interface DebtItem {
  kind: 'payment_order' | 'unbilled';
  /** Id de la orden de pago o, si no tiene, del paquete vendido. */
  id: string;
  paymentOrderId: string | null;
  /** Desde cuándo se debe: fecha de la orden o, sin orden, de la venta. */
  since: Date;
  total: number;
  paid: number;
  debt: number;
  /** Parte de `debt` que corresponde a sesiones ya hechas (ver `PatientDebt.attendedUnpaid`). */
  attendedUnpaid: number;
  treatments: DebtTreatment[];
}

export interface PatientDebt {
  patient: { id: string; firstName: string; lastName: string; dni: string; phone: string | null };
  situation: DebtSituation;
  /** Lo que falta pagar. */
  debt: number;
  /** Total y pagado de lo que todavía debe (no de toda su historia). */
  total: number;
  paid: number;
  oldestSince: Date;
  /** Días de clínica desde la deuda más antigua. */
  daysOwing: number;
  /** Último pago a alguna de las órdenes que todavía debe. */
  lastPaymentAt: Date | null;
  /** Sesiones hechas y totales de los tratamientos que debe. */
  attendedSessions: number;
  totalSessions: number;
  /** Asistencia a las citas de los tratamientos que debe. */
  counters: DebtCounters;
  /** Citas en las que hay algo que hacer: sin marcar, y faltas sin nueva fecha. */
  pendingActions: { unmarked: number; missed: number };
  /**
   * Atendido sin pagar: lo que ya recibió en sesiones (a precio de sesión
   * suelta, con tope en el precio del paquete) menos lo que pagó. Informativo:
   * es parte de `debt`, nunca más que ella.
   */
  attendedUnpaid: number;
  /** La cita más reciente (ya pasada) de alguno de los tratamientos que debe; nunca una cancelada. */
  lastAppointment: DebtAppointment | null;
  nextAppointment: { id: string; scheduledDate: Date } | null;
  /** Última cita atendida del paciente, de cualquier tratamiento (la misma «última visita» de Leads). */
  lastVisitAt: Date | null;
  /** Saldo a favor: informativo, no reduce la deuda. */
  accountBalance: number;
  /** Quiénes vendieron los tratamientos que debe. */
  soldBy: string[];
  items: DebtItem[];
}

export interface DebtSummary {
  totalDebt: number;
  patients: number;
  unpaid: { patients: number; debt: number };
  partial: { patients: number; debt: number };
  /** Cuántos pacientes piden atención por cada motivo. */
  attention: {
    unmarked: { patients: number };
    missed: { patients: number };
    attendedUnpaid: { patients: number; amount: number };
    /** Su próxima cita es hoy o mañana. */
    comingSoon: { patients: number };
    noNextAppointment: { patients: number };
  };
}

// ─── Datos de entrada del cálculo (ya leídos de la base) ────────────────────

interface PackageRow {
  id: string;
  patientId: string;
  paymentOrderId: string | null;
  totalSessions: number;
  finalPrice: Decimal | number | string;
  /** Precio de una sesión suelta, tomado al vender. Sin él no se calcula lo atendido. */
  unitSessionPrice: Decimal | number | string | null;
  concludedAt: Date | null;
  createdAt: Date;
  service: { name: string };
  servicePackage: { label: string | null };
  createdBy: { firstName: string; lastName: string };
}

interface OrderRow {
  id: string;
  patientId: string;
  totalAmount: Decimal | number | string;
  createdAt: Date;
  payments: (OrderPaymentLike & { paymentDate: Date })[];
}

interface PatientRow {
  id: string;
  firstName: string;
  lastName: string;
  dni: string;
  phone: string | null;
  accountBalance: Decimal | number | string;
}

export interface DebtSources {
  /** Órdenes de pago no canceladas, con todos sus pagos. */
  orders: readonly OrderRow[];
  /** Devuelto neto a saldo por orden (ver `getRefundedNetByOrder`). */
  refundedByOrder: ReadonlyMap<string, Decimal | number>;
  /** Paquetes de esas órdenes y paquetes sin orden de pago por cobrar. */
  packages: readonly PackageRow[];
  /**
   * Sesiones de cada paquete: las no eliminadas en citas no canceladas, las de
   * citas que siguen canceladas, y las faltas cuya sesión se dio de baja al
   * concluir el tratamiento o al cambiar de paquete (ver `loadDebtSources`).
   */
  sessionsByPackage: ReadonlyMap<string, readonly DebtSessionSource[]>;
  /** Cambios de fecha registrados sobre la misma cita (historial de citas), por cita. */
  dateChangesByAppointment: ReadonlyMap<string, number>;
  patients: readonly PatientRow[];
  /** Próxima cita vigente de cada paciente. */
  nextAppointments: ReadonlyMap<string, { id: string; scheduledDate: Date }>;
  /** Última cita atendida de cada paciente (de cualquier tratamiento). */
  lastVisits?: ReadonlyMap<string, Date>;
}

const money = (value: Decimal): number => value.toDecimalPlaces(2).toNumber();
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();

/** Días de clínica completos entre dos instantes (hoy = 0). */
export function clinicDaysBetween(from: Date, now: Date): number {
  const start = clinicDayStartUtc(clinicDateKey(from)).getTime();
  const end = clinicDayStartUtc(clinicDateKey(now)).getTime();
  return Math.max(0, Math.round((end - start) / DAY_MS));
}

/** La sesión libera su número: su cita quedó como «no asistió» o se canceló. */
const releasesNumber = (status: DebtSessionStatus): boolean => status === 'no_show' || status === 'cancelled';

/**
 * Las citas de un tratamiento, con lo que se deduce de ellas.
 * `todayStart` es el inicio del día de clínica: una cita de hoy que sigue
 * reservada todavía puede atenderse, no está «sin marcar».
 */
function sessionsOf(
  source: readonly DebtSessionSource[],
  concluded: boolean,
  dateChanges: ReadonlyMap<string, number>,
  todayStart: Date,
): { sessions: DebtSession[]; counters: DebtCounters } {
  const sorted = [...source].sort((a, b) => a.date.getTime() - b.date.getTime());

  // Por número de sesión: en qué citas estuvo, cuál lo tiene hoy y cuál fue la
  // última falta. Una sesión sin número (datos antiguos) no entra en nada de esto.
  const appointmentsByNumber = new Map<number, Set<string>>();
  const holderByNumber = new Map<number, DebtSessionSource>();
  const lastNoShowByNumber = new Map<number, DebtSessionSource>();
  const released = new Set<number>();
  for (const session of sorted) {
    const number = session.sessionNumber;
    if (number === null) continue;
    const appointments = appointmentsByNumber.get(number) ?? new Set<string>();
    appointments.add(session.appointmentId);
    appointmentsByNumber.set(number, appointments);
    if (isOccupyingStatus(session.status)) {
      holderByNumber.set(number, session);
    } else if (releasesNumber(session.status)) {
      released.add(number);
      if (session.status === 'no_show') lastNoShowByNumber.set(number, session);
    }
  }

  const isUnmarked = (session: DebtSessionSource) =>
    (session.status === 'reserved' || session.status === 'in_progress') && session.date.getTime() < todayStart.getTime();

  const sessions = sorted.map((session): DebtSession => {
    const number = session.sessionNumber;
    const holder = number !== null && releasesNumber(session.status) ? holderByNumber.get(number) : undefined;
    let needsAction: DebtSessionAction | null = null;
    if (isUnmarked(session)) {
      needsAction = 'unmarked';
    } else if (
      session.status === 'no_show' &&
      number !== null &&
      !concluded &&
      !holderByNumber.has(number) &&
      // Si faltó dos veces a la misma sesión, se reagenda desde la última falta.
      lastNoShowByNumber.get(number) === session
    ) {
      needsAction = 'missed';
    }
    return {
      sessionNumber: number,
      appointmentId: session.appointmentId,
      date: session.date,
      status: session.status,
      cancelledAt: session.cancelledAt ?? null,
      cancelledBy: session.cancelledBy ?? null,
      needsAction,
      rescheduledIn: holder ? holder.appointmentId : null,
    };
  });

  // Reagendó: la misma sesión en otra cita, o la misma cita con otra fecha.
  let rescheduled = 0;
  for (const appointments of appointmentsByNumber.values()) rescheduled += appointments.size - 1;
  for (const appointmentId of new Set(sorted.map((session) => session.appointmentId))) {
    rescheduled += dateChanges.get(appointmentId) ?? 0;
  }

  return {
    sessions,
    counters: {
      attended: sorted.filter((session) => session.status === 'attended').length,
      noShow: sorted.filter((session) => session.status === 'no_show').length,
      cancelled: sorted.filter((session) => session.status === 'cancelled').length,
      unmarked: sorted.filter(isUnmarked).length,
      rescheduled,
      // Un tratamiento concluido ya no recibe sesiones: no le falta ninguna fecha.
      withoutNewDate: concluded ? 0 : [...released].filter((number) => !holderByNumber.has(number)).length,
    },
  };
}

/**
 * Arma la lista de pacientes que deben a partir de los datos ya leídos. Sin
 * orden propio: quien la use la ordena con `sortDebtors`.
 */
export function buildDebtors(sources: DebtSources, now: Date = new Date()): PatientDebt[] {
  const todayStart = clinicDayStartUtc(clinicDateKey(now));

  /** Lo ya recibido de cada paquete: sesiones hechas a precio de sesión suelta, con tope en su precio. */
  const consumedByPackage = new Map<string, Decimal>();

  const treatmentOf = (p: PackageRow): DebtTreatment => {
    const concluded = p.concludedAt !== null;
    const { sessions, counters } = sessionsOf(
      sources.sessionsByPackage.get(p.id) ?? [],
      concluded,
      sources.dateChangesByAppointment,
      todayStart,
    );
    const price = new Prisma.Decimal(p.finalPrice);
    // Sin precio por sesión (vendido durante un despliegue) no se puede decir cuánto recibió: 0.
    const consumed = p.unitSessionPrice === null
      ? ZERO
      : Prisma.Decimal.min(price, new Prisma.Decimal(p.unitSessionPrice).times(counters.attended));
    consumedByPackage.set(p.id, consumed);
    return {
      serviceInstanceId: p.id,
      serviceName: p.service.name,
      packageLabel: p.servicePackage.label,
      totalSessions: p.totalSessions,
      // Hechas = en citas atendidas, igual que `countAttendedSessions`.
      attendedSessions: counters.attended,
      finalPrice: money(price),
      soldBy: fullName(p.createdBy),
      concluded,
      counters,
      sessions,
    };
  };

  const consumedOf = (treatments: readonly DebtTreatment[]): Decimal =>
    treatments.reduce((acc, t) => acc.plus(consumedByPackage.get(t.serviceInstanceId) ?? ZERO), ZERO);

  const packagesByOrder = new Map<string, PackageRow[]>();
  for (const p of sources.packages) {
    if (!p.paymentOrderId) continue;
    const list = packagesByOrder.get(p.paymentOrderId) ?? [];
    list.push(p);
    packagesByOrder.set(p.paymentOrderId, list);
  }

  interface Draft {
    items: DebtItem[];
    lastPaymentAt: Date | null;
  }
  const drafts = new Map<string, Draft>();
  const draftOf = (patientId: string): Draft => {
    let draft = drafts.get(patientId);
    if (!draft) {
      draft = { items: [], lastPaymentAt: null };
      drafts.set(patientId, draft);
    }
    return draft;
  };

  for (const order of sources.orders) {
    const figures = orderBalance(order.totalAmount, order.payments, sources.refundedByOrder.get(order.id));
    if (figures.balance <= 0) continue;
    const draft = draftOf(order.patientId);
    const treatments = (packagesByOrder.get(order.id) ?? []).map(treatmentOf);
    // Una orden con devolución a saldo puede quedar con pagado neto negativo
    // en datos viejos: para la pantalla, lo pagado nunca baja de 0.
    const paid = Math.max(0, figures.totalPaid);
    // Lo pagado es de la orden entera, no de cada paquete: cubre primero lo ya
    // recibido. Lo que falta de eso nunca es más que lo que debe la orden.
    const prices = treatments.reduce((acc, t) => acc.plus(t.finalPrice), ZERO);
    const received = Prisma.Decimal.min(prices, consumedOf(treatments));
    const attendedUnpaid = Prisma.Decimal.min(figures.balance, Prisma.Decimal.max(ZERO, received.minus(paid)));
    draft.items.push({
      kind: 'payment_order',
      id: order.id,
      paymentOrderId: order.id,
      since: order.createdAt,
      total: money(new Prisma.Decimal(order.totalAmount)),
      paid,
      debt: figures.balance,
      attendedUnpaid: money(attendedUnpaid),
      treatments,
    });
    for (const payment of order.payments) {
      if (payment.voidedAt !== null || payment.paymentType !== 'payment_order_payment') continue;
      if (!draft.lastPaymentAt || payment.paymentDate > draft.lastPaymentAt) draft.lastPaymentAt = payment.paymentDate;
    }
  }

  for (const p of sources.packages) {
    if (p.paymentOrderId) continue;
    const price = new Prisma.Decimal(p.finalPrice);
    if (price.lessThanOrEqualTo(0)) continue;
    const treatment = treatmentOf(p);
    draftOf(p.patientId).items.push({
      kind: 'unbilled',
      id: p.id,
      paymentOrderId: null,
      since: p.createdAt,
      total: money(price),
      paid: 0,
      debt: money(price),
      // Sin orden de pago no hay nada pagado: se debe todo lo ya recibido.
      attendedUnpaid: money(consumedOf([treatment])),
      treatments: [treatment],
    });
  }

  const patients = new Map(sources.patients.map((p) => [p.id, p]));
  const result: PatientDebt[] = [];
  for (const [patientId, draft] of drafts) {
    const patient = patients.get(patientId);
    if (!patient) continue;
    const items = [...draft.items].sort((a, b) => a.since.getTime() - b.since.getTime());
    const sum = (pick: (item: DebtItem) => number) =>
      money(items.reduce((acc, item) => acc.plus(pick(item)), ZERO));
    const paid = sum((item) => item.paid);
    const oldestSince = items[0].since;
    const treatments = items.flatMap((item) => item.treatments);
    const allSessions = treatments.flatMap((t) => t.sessions);
    // La última cita se mide al instante (una de hoy a las 9 ya pasó a las 10);
    // una cancelada no cuenta como cita.
    const past = allSessions
      .filter((session) => session.status !== 'cancelled' && session.date.getTime() <= now.getTime())
      .sort((a, b) => b.date.getTime() - a.date.getTime())[0];

    // Por paciente se cuentan citas distintas: una cita con dos tratamientos es una.
    const appointments = (match: (session: DebtSession) => boolean): number =>
      new Set(allSessions.filter(match).map((session) => session.appointmentId)).size;
    const added = (pick: (counters: DebtCounters) => number): number =>
      treatments.reduce((count, t) => count + pick(t.counters), 0);
    const counters: DebtCounters = {
      attended: appointments((session) => session.status === 'attended'),
      noShow: appointments((session) => session.status === 'no_show'),
      cancelled: appointments((session) => session.status === 'cancelled'),
      unmarked: appointments((session) => session.needsAction === 'unmarked'),
      rescheduled: added((c) => c.rescheduled),
      withoutNewDate: added((c) => c.withoutNewDate),
    };

    result.push({
      patient: {
        id: patient.id,
        firstName: patient.firstName,
        lastName: patient.lastName,
        dni: patient.dni,
        phone: patient.phone,
      },
      situation: paid > 0 ? 'partial' : 'unpaid',
      debt: sum((item) => item.debt),
      total: sum((item) => item.total),
      paid,
      oldestSince,
      daysOwing: clinicDaysBetween(oldestSince, now),
      lastPaymentAt: draft.lastPaymentAt,
      attendedSessions: treatments.reduce((count, t) => count + t.attendedSessions, 0),
      totalSessions: treatments.reduce((count, t) => count + t.totalSessions, 0),
      counters,
      pendingActions: {
        unmarked: counters.unmarked,
        missed: appointments((session) => session.needsAction === 'missed'),
      },
      attendedUnpaid: sum((item) => item.attendedUnpaid),
      lastAppointment: past && past.status !== 'cancelled'
        ? { id: past.appointmentId, scheduledDate: past.date, status: past.status }
        : null,
      nextAppointment: sources.nextAppointments.get(patientId) ?? null,
      lastVisitAt: sources.lastVisits?.get(patientId) ?? null,
      accountBalance: money(new Prisma.Decimal(patient.accountBalance)),
      soldBy: [...new Set(treatments.map((t) => t.soldBy))].sort(),
      items,
    });
  }
  return result;
}

/**
 * La próxima cita es hoy o mañana: desde que empieza el día de clínica de hoy
 * hasta antes de que empiece el de pasado mañana.
 */
export function isComingSoon(scheduledDate: Date, now: Date): boolean {
  const todayKey = clinicDateKey(now);
  const time = scheduledDate.getTime();
  return time >= clinicDayStartUtc(todayKey).getTime() && time < clinicDayStartUtc(shiftDateKey(todayKey, 2)).getTime();
}

/**
 * Si el paciente pide atención por ese motivo (filtro y resumen usan la misma
 * regla). `now` sólo importa para `comingSoon`.
 */
export function needsAttention(debtor: PatientDebt, attention: DebtAttention, now: Date = new Date()): boolean {
  switch (attention) {
    case 'unmarked':
      return debtor.pendingActions.unmarked > 0;
    case 'missed':
      return debtor.pendingActions.missed > 0;
    case 'attendedUnpaid':
      return debtor.attendedUnpaid > 0;
    case 'noNextAppointment':
      return debtor.nextAppointment === null;
    case 'comingSoon':
      return debtor.nextAppointment !== null && isComingSoon(debtor.nextAppointment.scheduledDate, now);
  }
}

export function summarizeDebtors(debtors: readonly PatientDebt[], now: Date = new Date()): DebtSummary {
  const totals = { all: ZERO, unpaid: ZERO, partial: ZERO, attendedUnpaid: ZERO };
  const counts = { unpaid: 0, partial: 0, unmarked: 0, missed: 0, attendedUnpaid: 0, comingSoon: 0, noNextAppointment: 0 };
  for (const d of debtors) {
    totals.all = totals.all.plus(d.debt);
    totals[d.situation] = totals[d.situation].plus(d.debt);
    counts[d.situation] += 1;
    if (needsAttention(d, 'unmarked')) counts.unmarked += 1;
    if (needsAttention(d, 'missed')) counts.missed += 1;
    if (needsAttention(d, 'attendedUnpaid')) {
      counts.attendedUnpaid += 1;
      totals.attendedUnpaid = totals.attendedUnpaid.plus(d.attendedUnpaid);
    }
    if (needsAttention(d, 'comingSoon', now)) counts.comingSoon += 1;
    if (needsAttention(d, 'noNextAppointment')) counts.noNextAppointment += 1;
  }
  return {
    totalDebt: money(totals.all),
    patients: debtors.length,
    unpaid: { patients: counts.unpaid, debt: money(totals.unpaid) },
    partial: { patients: counts.partial, debt: money(totals.partial) },
    attention: {
      unmarked: { patients: counts.unmarked },
      missed: { patients: counts.missed },
      attendedUnpaid: { patients: counts.attendedUnpaid, amount: money(totals.attendedUnpaid) },
      comingSoon: { patients: counts.comingSoon },
      noNextAppointment: { patients: counts.noNextAppointment },
    },
  };
}

// ─── Filtros y orden ────────────────────────────────────────────────────────

export interface DebtQuery {
  /** Clientes antiguos: sólo quien vino por última vez en esas fechas (mismo filtro que Leads). */
  absence?: LeadAbsence;
  search?: string;
  situation?: DebtSituation;
  age?: DebtAgeBucket;
  attention?: DebtAttention;
  sort: DebtSort;
  page: number;
  limit: number;
}

/** Minúsculas y sin tildes, para buscar «Garcia» y encontrar «García». */
const searchKey = (text: string): string =>
  text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export function ageBucketOf(daysOwing: number): DebtAgeBucket {
  if (daysOwing <= 30) return '0-30';
  if (daysOwing <= 60) return '31-60';
  if (daysOwing <= 90) return '61-90';
  return '90+';
}

export function filterDebtors(
  debtors: readonly PatientDebt[],
  query: Pick<DebtQuery, 'absence' | 'search' | 'situation' | 'age' | 'attention'>,
  now: Date = new Date(),
): PatientDebt[] {
  const words = query.search ? searchKey(query.search).split(' ').filter(Boolean) : [];
  return debtors.filter((d) => {
    if (query.absence && !matchesAbsence(d.lastVisitAt, query.absence)) return false;
    if (query.situation && d.situation !== query.situation) return false;
    if (query.age && ageBucketOf(d.daysOwing) !== query.age) return false;
    if (query.attention && !needsAttention(d, query.attention, now)) return false;
    if (words.length === 0) return true;
    const haystack = searchKey(`${d.patient.firstName} ${d.patient.lastName} ${d.patient.dni} ${d.patient.phone ?? ''}`);
    // Cada palabra debe aparecer; un teléfono se encuentra aunque esté guardado con espacios.
    const phoneDigits = (d.patient.phone ?? '').replace(/\D/g, '');
    return words.every((word) => haystack.includes(word) || (/^\d+$/.test(word) && phoneDigits.includes(word)));
  });
}

export function sortDebtors(debtors: readonly PatientDebt[], sort: DebtSort): PatientDebt[] {
  const byName = (a: PatientDebt, b: PatientDebt) =>
    fullName(a.patient).localeCompare(fullName(b.patient), 'es') || a.patient.id.localeCompare(b.patient.id);
  const compare: Record<DebtSort, (a: PatientDebt, b: PatientDebt) => number> = {
    debt: (a, b) => b.debt - a.debt,
    oldest: (a, b) => a.oldestSince.getTime() - b.oldestSince.getTime(),
    // Quien nunca pagó va primero; después, quien lleva más tiempo sin pagar.
    lastPayment: (a, b) => (a.lastPaymentAt?.getTime() ?? 0) - (b.lastPaymentAt?.getTime() ?? 0),
    // Primero quien ya recibió más sin pagarlo.
    attendedUnpaid: (a, b) => b.attendedUnpaid - a.attendedUnpaid,
    // La cita más cercana primero; quien no tiene próxima cita va al final.
    nextAppointment: (a, b) =>
      (a.nextAppointment?.scheduledDate.getTime() ?? Infinity) - (b.nextAppointment?.scheduledDate.getTime() ?? Infinity) || 0,
  };
  return [...debtors].sort((a, b) => compare[sort](a, b) || byName(a, b));
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  throw new AppError(`${label} no válido`, 400);
}

function positiveInt(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1) throw new AppError(`${label} no válido`, 400);
  return parsed;
}

export function parseDebtQuery(raw: Record<string, unknown>, now: Date = new Date()): DebtQuery {
  const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, 100) : '';
  return {
    absence: parseLeadAbsence(raw, now),
    search: search || undefined,
    situation: oneOf(raw.situation, DEBT_SITUATIONS, 'Situación'),
    age: oneOf(raw.age, DEBT_AGE_BUCKETS, 'Antigüedad'),
    attention: oneOf(raw.attention, DEBT_ATTENTIONS, 'Filtro de atención'),
    sort: oneOf(raw.sort, DEBT_SORTS, 'Orden') ?? 'debt',
    page: positiveInt(raw.page, 1, 'Página'),
    limit: Math.min(positiveInt(raw.limit, DEBT_PAGE_DEFAULT, 'Límite'), DEBT_PAGE_MAX),
  };
}

// ─── Lectura de la base ─────────────────────────────────────────────────────

const PACKAGE_SELECT = {
  id: true,
  patientId: true,
  paymentOrderId: true,
  totalSessions: true,
  finalPrice: true,
  unitSessionPrice: true,
  concludedAt: true,
  createdAt: true,
  service: { select: { name: true } },
  servicePackage: { select: { label: true } },
  createdBy: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ServiceInstanceSelect;

/**
 * El número de una sesión cancelada, visto desde el tratamiento de hoy. Un
 * cambio de paquete renumera las sesiones 1..N: el número de una cancelación
 * anterior al cambio es de la numeración vieja y ya no se puede comparar
 * (daría «sin nueva fecha» o «reagendó» que no son). Esa queda sin número.
 */
export function cancelledSessionNumber(
  sessionNumber: number | null,
  cancelledAt: Date | null,
  lastPackageChangeAt: Date | null | undefined,
): number | null {
  if (sessionNumber === null || !lastPackageChangeAt || cancelledAt === null) return sessionNumber;
  return cancelledAt.getTime() < lastPackageChangeAt.getTime() ? null : sessionNumber;
}

/**
 * Lee todo lo que hace falta para la lista. Consultas una tras otra: sirve
 * también dentro de una transacción (una sola conexión).
 */
export async function loadDebtSources(db: Db, now: Date = new Date()): Promise<DebtSources> {
  const allOrders = await db.paymentOrder.findMany({
    where: { status: { not: 'cancelled' } },
    select: {
      id: true,
      patientId: true,
      totalAmount: true,
      createdAt: true,
      payments: { select: { amountPaid: true, paymentType: true, voidedAt: true, paymentDate: true } },
    },
  });

  // Devuelto neto a saldo de cada orden, en una sola consulta (sin lista de ids).
  const refundRows = await db.serviceInstanceAdjustment.groupBy({
    by: ['paymentOrderId'],
    where: { paymentOrderId: { not: null } },
    _sum: { balanceDelta: true },
  });
  const refundedByOrder = new Map<string, Decimal>();
  for (const row of refundRows) {
    if (row.paymentOrderId) refundedByOrder.set(row.paymentOrderId, row._sum.balanceDelta ?? ZERO);
  }

  // De aquí en adelante sólo importan las órdenes que todavía deben algo.
  const orders = allOrders.filter(
    (order) => orderBalance(order.totalAmount, order.payments, refundedByOrder.get(order.id)).balance > 0,
  );

  const orderPackages = orders.length === 0 ? [] : await db.serviceInstance.findMany({
    where: { paymentOrderId: { in: orders.map((o) => o.id) } },
    select: PACKAGE_SELECT,
  });
  const unbilled = await db.serviceInstance.findMany({
    where: { ...PENDING_BILLING, finalPrice: { gt: 0 } },
    select: PACKAGE_SELECT,
  });
  const packages = [...orderPackages, ...unbilled];

  // Las citas de cada tratamiento que se debe: cuándo fueron y si se atendieron.
  const packageIds = packages.map((p) => p.id);
  const sessionRows = packageIds.length === 0 ? [] : await db.session.findMany({
    where: {
      serviceInstanceId: { in: packageIds },
      deletedAt: null,
      appointment: { status: { not: 'cancelled' } },
    },
    select: {
      serviceInstanceId: true,
      sessionNumber: true,
      appointment: { select: { id: true, scheduledDate: true, status: true } },
    },
  });
  // Y las de citas que siguen canceladas: las que se dieron de baja al cancelar
  // la cita y, en citas canceladas hace tiempo (antes de que cancelar diera de
  // baja las sesiones), las que siguen sin baja; de esas no se sabe quién ni
  // cuándo. No entran las bajas por concluir, por cambiar de paquete ni por
  // quitar un tratamiento al editar: esas no son una cita cancelada.
  const cancelledRows = packageIds.length === 0 ? [] : await db.session.findMany({
    where: {
      serviceInstanceId: { in: packageIds },
      appointment: { status: 'cancelled' },
      OR: [{ deletedAt: null }, { deleteReason: APPOINTMENT_CANCELLED_REASON }],
    },
    select: {
      serviceInstanceId: true,
      sessionNumber: true,
      deletedAt: true,
      deletedBy: { select: { firstName: true, lastName: true } },
      appointment: { select: { id: true, scheduledDate: true } },
    },
  });
  // Las faltas no se borran al concluir el tratamiento ni al cambiar de paquete:
  // esas dos operaciones dan de baja la sesión, pero la cita sigue «no asistió».
  const removedMissedRows = packageIds.length === 0 ? [] : await db.session.findMany({
    where: {
      serviceInstanceId: { in: packageIds },
      deletedAt: { not: null },
      deleteReason: { in: [TREATMENT_CONCLUDED_REASON, PACKAGE_CHANGED_REASON] },
      appointment: { status: 'no_show' },
    },
    select: {
      serviceInstanceId: true,
      appointment: { select: { id: true, scheduledDate: true } },
    },
  });
  // Último cambio de paquete de cada tratamiento: desde ahí rige la numeración de hoy.
  const packageChangeRows = packageIds.length === 0 ? [] : await db.serviceInstanceAdjustment.groupBy({
    by: ['serviceInstanceId'],
    where: { serviceInstanceId: { in: packageIds }, kind: 'package_change' },
    _max: { createdAt: true },
  });
  const lastPackageChange = new Map<string, Date>();
  for (const row of packageChangeRows) {
    if (row._max.createdAt) lastPackageChange.set(row.serviceInstanceId, row._max.createdAt);
  }

  const sessionsByPackage = new Map<string, DebtSessionSource[]>();
  const addSession = (serviceInstanceId: string, session: DebtSessionSource) => {
    const list = sessionsByPackage.get(serviceInstanceId) ?? [];
    list.push(session);
    sessionsByPackage.set(serviceInstanceId, list);
  };
  for (const row of sessionRows) {
    addSession(row.serviceInstanceId, {
      sessionNumber: row.sessionNumber,
      appointmentId: row.appointment.id,
      date: row.appointment.scheduledDate,
      status: row.appointment.status,
    });
  }
  // Una falta dada de baja cuenta como falta, sin número: no pide nueva fecha
  // ni entra en «reagendó». Si la misma cita volvió a tener el tratamiento, ya
  // está contada arriba.
  const liveVisits = new Set(sessionRows.map((row) => `${row.serviceInstanceId}:${row.appointment.id}`));
  for (const row of removedMissedRows) {
    const key = `${row.serviceInstanceId}:${row.appointment.id}`;
    if (liveVisits.has(key)) continue;
    liveVisits.add(key);
    addSession(row.serviceInstanceId, {
      sessionNumber: null,
      appointmentId: row.appointment.id,
      date: row.appointment.scheduledDate,
      status: 'no_show',
    });
  }
  for (const row of cancelledRows) {
    addSession(row.serviceInstanceId, {
      sessionNumber: cancelledSessionNumber(row.sessionNumber, row.deletedAt, lastPackageChange.get(row.serviceInstanceId)),
      appointmentId: row.appointment.id,
      date: row.appointment.scheduledDate,
      status: 'cancelled',
      cancelledAt: row.deletedAt,
      cancelledBy: row.deletedBy ? fullName(row.deletedBy) : null,
    });
  }

  // Cambios de fecha hechos sobre la misma cita (los que crearon una cita
  // nueva ya se ven como dos citas con el mismo número de sesión).
  const appointmentIds = [...new Set([...sessionRows, ...cancelledRows].map((row) => row.appointment.id))];
  const changeRows = appointmentIds.length === 0 ? [] : await db.appointmentChange.groupBy({
    by: ['appointmentId'],
    where: { appointmentId: { in: appointmentIds }, kind: 'rescheduled', replacedAppointmentId: null },
    _count: { _all: true },
  });
  const dateChangesByAppointment = new Map<string, number>();
  for (const row of changeRows) {
    dateChangesByAppointment.set(row.appointmentId, row._count._all);
  }

  const patientIds = [...new Set([...orders.map((o) => o.patientId), ...unbilled.map((p) => p.patientId)])];
  const patients = patientIds.length === 0 ? [] : await db.patient.findMany({
    where: { id: { in: patientIds } },
    select: { id: true, firstName: true, lastName: true, dni: true, phone: true, accountBalance: true },
  });

  // Próxima cita vigente desde hoy (día de clínica): ahí se le puede cobrar.
  // Una cita reservada de un día anterior nunca es la «próxima»: es una cita sin marcar.
  const upcoming = patientIds.length === 0 ? [] : await db.appointment.findMany({
    where: {
      patientId: { in: patientIds },
      status: { in: ['reserved', 'in_progress'] },
      scheduledDate: { gte: clinicDayStartUtc(clinicDateKey(now)) },
    },
    select: { id: true, patientId: true, scheduledDate: true },
    orderBy: { scheduledDate: 'asc' },
  });
  const nextAppointments = new Map<string, { id: string; scheduledDate: Date }>();
  for (const appointment of upcoming) {
    if (!nextAppointments.has(appointment.patientId)) {
      nextAppointments.set(appointment.patientId, { id: appointment.id, scheduledDate: appointment.scheduledDate });
    }
  }

  const visits = patientIds.length === 0 ? [] : await db.appointment.groupBy({
    by: ['patientId'],
    where: { patientId: { in: patientIds }, status: 'attended' },
    _max: { scheduledDate: true },
  });
  const lastVisits = new Map<string, Date>();
  for (const row of visits) if (row._max.scheduledDate) lastVisits.set(row.patientId, row._max.scheduledDate);

  return {
    orders, refundedByOrder, packages, sessionsByPackage, dateChangesByAppointment, patients, nextAppointments, lastVisits,
  };
}

/** Todos los pacientes que deben, sin filtrar ni ordenar. */
export async function getDebtors(db: Db, now: Date = new Date()): Promise<PatientDebt[]> {
  return buildDebtors(await loadDebtSources(db, now), now);
}

export interface DebtListResult {
  data: PatientDebt[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
  /** De toda la clínica, sin importar los filtros. */
  summary: DebtSummary;
  /** De lo que cumple los filtros (todas las páginas). */
  filtered: { patients: number; debt: number };
  /** Todos los pacientes que cumplen los filtros, en orden (para «seleccionar todos» al marcar como pagado). */
  filteredPatients: { id: string; debt: number }[];
  /** Antigüedad aplicada, con las fechas ya resueltas, o null. */
  absence: LeadAbsence | null;
}

export async function listDebts(db: Db, query: DebtQuery, now: Date = new Date()): Promise<DebtListResult> {
  const all = await getDebtors(db, now);
  const matching = sortDebtors(filterDebtors(all, query, now), query.sort);
  const totalPages = Math.max(1, Math.ceil(matching.length / query.limit));
  const page = Math.min(query.page, totalPages);
  return {
    data: matching.slice((page - 1) * query.limit, page * query.limit),
    total: matching.length,
    page,
    totalPages,
    limit: query.limit,
    summary: summarizeDebtors(all, now),
    filtered: { patients: matching.length, debt: summarizeDebtors(matching, now).totalDebt },
    filteredPatients: matching.map((d) => ({ id: d.patient.id, debt: d.debt })),
    absence: query.absence ?? null,
  };
}

/** La lista completa que cumple los filtros, para la descarga. */
export async function listDebtsForExport(
  db: Db,
  query: Pick<DebtQuery, 'absence' | 'search' | 'situation' | 'age' | 'attention' | 'sort'>,
  now: Date = new Date(),
): Promise<PatientDebt[]> {
  return sortDebtors(filterDebtors(await getDebtors(db, now), query, now), query.sort);
}
