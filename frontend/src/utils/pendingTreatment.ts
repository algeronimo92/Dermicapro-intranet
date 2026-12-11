import { Role } from '../types';
import type { PackageWithoutAppointment } from '../types';
import { money, plural, shortDay } from './debtTexts';
import { isOccupyingStatus } from './sessionOccupancy';

/**
 * Por qué un tratamiento vendido sigue pendiente, con los hechos que trae
 * `GET /patients/:id` en `orders[].appointmentServices` (las sesiones que no
 * se quitaron, con la fecha y el estado de su cita). Aquí no se decide nada:
 * sólo se ponen en palabras.
 *
 * Al cancelar una cita el servidor quita sus sesiones, así que la cancelada no
 * llega en esa lista: viene aparte en `lastCancelledAppointment` (la última
 * cita cancelada del tratamiento).
 */

export interface PendingTreatmentLike {
  totalSessions: number;
  /** Cuándo se vendió. */
  createdAt?: string | null;
  /** La última cita cancelada del tratamiento (fecha de la cita y cuándo se canceló). */
  lastCancelledAppointment?: { scheduledDate: string; cancelledAt: string } | null;
  appointmentServices?: ReadonlyArray<{
    sessionNumber?: number | null;
    appointment?: { status?: string; scheduledDate?: string } | null;
  }> | null;
}

export interface PendingTreatmentFacts {
  total: number;
  /** Sesiones hechas (de citas atendidas). */
  attended: number;
  /** Sesiones con cita reservada o en atención. */
  scheduled: number;
  /** Las que faltan hacer: total menos hechas. */
  toDo: number;
  /** La cita agendada más próxima. */
  nextAppointmentDate: string | null;
  /** La última cita a la que faltó y cuya sesión sigue sin nueva fecha. */
  missedDate: string | null;
  /** Para cuándo era la última cita cancelada cuya sesión sigue sin nueva fecha. */
  cancelledDate: string | null;
  /** Cuándo se canceló (sólo de cancelaciones recientes, que el servidor manda aparte). */
  cancelledAt: string | null;
  lastAttendedDate: string | null;
  soldDate: string | null;
}

const latest = (dates: Array<string | undefined>): string | null =>
  dates.filter((date): date is string => !!date).sort().reverse()[0] ?? null;

const earliest = (dates: Array<string | undefined>): string | null =>
  dates.filter((date): date is string => !!date).sort()[0] ?? null;

export function pendingTreatmentFacts(order: PendingTreatmentLike): PendingTreatmentFacts {
  const sessions = order.appointmentServices ?? [];
  const withStatus = (...statuses: string[]) =>
    sessions.filter((session) => statuses.includes(session.appointment?.status ?? ''));

  const occupiedNumbers = new Set(
    sessions.filter((session) => isOccupyingStatus(session.appointment?.status)).map((session) => session.sessionNumber),
  );
  // Una falta o una cancelación ya no cuenta si esa misma sesión tiene otra cita.
  const withoutNewDate = (status: string) =>
    withStatus(status).filter((session) => session.sessionNumber == null || !occupiedNumbers.has(session.sessionNumber));

  const attended = withStatus('attended');
  const scheduled = withStatus('reserved', 'in_progress');
  const dateOf = (session: (typeof sessions)[number]) => session.appointment?.scheduledDate;

  return {
    total: order.totalSessions,
    attended: attended.length,
    scheduled: scheduled.length,
    toDo: Math.max(0, order.totalSessions - attended.length),
    nextAppointmentDate: earliest(scheduled.map(dateOf)),
    missedDate: latest(withoutNewDate('no_show').map(dateOf)),
    // El servidor sólo manda la cancelación que sigue sin nueva fecha. Las de
    // antes (sesión sin quitar) llegan en la lista, sin fecha de cancelación.
    cancelledDate: order.lastCancelledAppointment?.scheduledDate
      ?? latest(withoutNewDate('cancelled').map(dateOf)),
    cancelledAt: order.lastCancelledAppointment?.cancelledAt ?? null,
    lastAttendedDate: latest(attended.map(dateOf)),
    soldDate: order.createdAt ?? null,
  };
}

/** Por qué está en la lista: «Sin cita agendada · se vendió el 30 nov», «Faltó a su cita del 28 nov»… */
export function pendingTreatmentReason(order: PendingTreatmentLike, now: Date = new Date()): string {
  const facts = pendingTreatmentFacts(order);
  const day = (date: string) => shortDay(date, now);

  if (facts.scheduled > 0) {
    // Una cita agendada de un día que ya pasó no es «tiene cita»: nadie marcó
    // si vino (lo mismo que «Sin marcar» en Deudas).
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dates = (order.appointmentServices ?? [])
      .filter((s) => s.appointment?.status === 'reserved' || s.appointment?.status === 'in_progress')
      .map((s) => s.appointment?.scheduledDate)
      .filter((d): d is string => !!d);
    const upcoming = dates.filter((d) => new Date(d) >= startOfToday).sort();
    const unmarked = dates.filter((d) => new Date(d) < startOfToday).sort();
    if (upcoming.length === 0 && unmarked.length > 0) {
      const last = unmarked[unmarked.length - 1];
      return unmarked.length === 1
        ? `Su cita del ${day(last)} quedó sin marcar: no se registró si vino`
        : `${unmarked.length} citas pasadas sin marcar si vino · la última, el ${day(last)}`;
    }
    const count = upcoming.length || facts.scheduled;
    const when = upcoming[0] ? day(upcoming[0]) : facts.nextAppointmentDate ? day(facts.nextAppointmentDate) : null;
    if (count === 1) return when ? `Tiene cita el ${when}` : 'Tiene una cita agendada';
    return when
      ? `Tiene ${count} citas agendadas · la próxima, el ${when}`
      : `Tiene ${count} citas agendadas`;
  }
  if (facts.missedDate) return `Faltó a su cita del ${day(facts.missedDate)} y no tiene nueva fecha`;
  // Una cancelación hecha antes de su última sesión hecha ya es historia: se
  // compara cuándo se canceló, no para cuándo era la cita.
  const cancelledWhen = facts.cancelledAt ?? facts.cancelledDate;
  if (facts.cancelledDate && cancelledWhen && (!facts.lastAttendedDate || cancelledWhen > facts.lastAttendedDate)) {
    return facts.cancelledAt
      ? `Sin cita agendada · su cita del ${day(facts.cancelledDate)} se canceló el ${day(facts.cancelledAt)}`
      : `Sin cita agendada · su cita del ${day(facts.cancelledDate)} se canceló`;
  }
  if (facts.lastAttendedDate) return `Sin cita agendada · su última sesión fue el ${day(facts.lastAttendedDate)}`;
  return facts.soldDate ? `Sin cita agendada · se vendió el ${day(facts.soldDate)}` : 'Sin cita agendada';
}

/** «Sesiones hechas: 1 de 3 · 2 por hacer». */
export function pendingTreatmentProgress(order: PendingTreatmentLike): string {
  const { attended, total, toDo } = pendingTreatmentFacts(order);
  return `Sesiones hechas: ${attended} de ${total} · ${toDo} por hacer`;
}

/** Sin sesiones hechas el tratamiento se cancela; con alguna, se concluye. */
export const stopTreatmentLabel = (attendedSessions: number): string =>
  attendedSessions > 0 ? 'Concluir tratamiento' : 'Ya no lo quiere';

const CAN_CONCLUDE: readonly string[] = [Role.admin, Role.sales, Role.medical_staff, Role.assistant];

/** Quién puede concluir o cancelar un tratamiento (lo mismo que acepta el servidor). */
export const canConcludeTreatments = (roleName: string | undefined | null): boolean =>
  !!roleName && CAN_CONCLUDE.includes(roleName);

/** La comisión es información interna: en el resumen sólo la ven administración y ventas. */
export const seesCommissionNote = (roleName: string | undefined | null): boolean =>
  roleName === Role.admin || roleName === Role.sales;

/* ── Tratamientos que quedaron sin cita al cancelar una ── */

/** «Hollywood Peel (x3)». */
export const packageName = (pkg: Pick<PackageWithoutAppointment, 'serviceName' | 'packageLabel'>): string =>
  pkg.packageLabel ? `${pkg.serviceName} (${pkg.packageLabel})` : pkg.serviceName;

/** «3 sesiones · S/ 400.00». */
export const packageFacts = (pkg: Pick<PackageWithoutAppointment, 'totalSessions' | 'finalPrice'>): string =>
  `${plural(pkg.totalSessions, 'sesión', 'sesiones')} · ${money(pkg.finalPrice)}`;

export function withoutAppointmentQuestion(packages: readonly PackageWithoutAppointment[]): string {
  if (packages.length === 1) {
    return `${packageName(packages[0])} quedó sin cita. ¿El paciente va a reagendar o ya no quiere el tratamiento?`;
  }
  return `${packages.length} tratamientos quedaron sin cita. Para cada uno: ¿el paciente va a reagendar o ya no lo quiere?`;
}

/** Lo que se avisa tras cancelar un tratamiento desde esta pregunta o desde «Sesiones pendientes». */
export const treatmentStoppedText = (name: string, attendedSessions: number, balanceDelta: number): string => {
  const what = `${name}: tratamiento ${attendedSessions > 0 ? 'concluido' : 'cancelado'}.`;
  return balanceDelta > 0 ? `${what} Se sumaron ${money(balanceDelta)} a su saldo a favor.` : what;
};
