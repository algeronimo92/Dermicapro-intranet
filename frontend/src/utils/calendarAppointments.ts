import { Appointment, AppointmentStatus, Role } from '../types';
import { getStateConfig, hasPermission } from '../config/appointmentStates.config';
import type { AppointmentActionTarget } from '../components/AppointmentActionSummary';
import type { AppointmentTreatmentLine } from './debtTexts';
import { isPastDay, minutesOfDay } from './calendarGrid';

/**
 * Lo que la agenda dice de cada cita y cómo se filtra. La pantalla no decide
 * reglas: qué se puede mover sale de `appointmentStates.config.ts` y el
 * servidor lo vuelve a comprobar.
 */

export const STATUS_ORDER: AppointmentStatus[] = [
  AppointmentStatus.reserved,
  AppointmentStatus.in_progress,
  AppointmentStatus.attended,
  AppointmentStatus.no_show,
  AppointmentStatus.cancelled,
];

export const statusLabel = (status: AppointmentStatus): string => getStateConfig(status).label.singular;

export const statusClass = (status: AppointmentStatus): string => `cal-status-${status.replace(/_/g, '-')}`;

export const patientName = (appointment: Appointment): string => {
  const name = `${appointment.patient?.firstName ?? ''} ${appointment.patient?.lastName ?? ''}`.trim();
  return name || 'Paciente sin nombre';
};

export const appointmentStart = (appointment: Appointment): Date => new Date(appointment.scheduledDate);

export const appointmentDuration = (appointment: Appointment): number => appointment.durationMinutes || 60;

export const appointmentEnd = (appointment: Appointment): Date =>
  new Date(appointmentStart(appointment).getTime() + appointmentDuration(appointment) * 60_000);

/** Los tratamientos que la cita tiene hoy (los quitados no cuentan). */
export function treatmentLines(appointment: Appointment): AppointmentTreatmentLine[] {
  return (appointment.appointmentServices ?? [])
    .filter((session) => !session.deletedAt)
    .map((session) => ({
      serviceInstanceId: session.serviceInstanceId,
      serviceName: session.serviceInstance?.service?.name ?? 'Servicio',
      packageLabel: session.serviceInstance?.servicePackage?.label ?? null,
      sessionNumber: session.sessionNumber ?? null,
      totalSessions: session.serviceInstance?.totalSessions ?? session.serviceInstance?.servicePackage?.sessions ?? 0,
    }));
}

/** «Sesión 2 de 6» o, en corto, «2/6»; vacío si la sesión no tiene número. */
export function sessionText(line: AppointmentTreatmentLine, short = false): string {
  if (!line.sessionNumber) return '';
  if (!line.totalSessions) return short ? `${line.sessionNumber}` : `Sesión ${line.sessionNumber}`;
  return short ? `${line.sessionNumber}/${line.totalSessions}` : `Sesión ${line.sessionNumber} de ${line.totalSessions}`;
}

/** Una línea para el bloque de la cita: «HIFU 2/6 · Láser 1/3». */
export function treatmentSummary(appointment: Appointment): string {
  const lines = treatmentLines(appointment);
  if (lines.length === 0) return 'Sin tratamiento';
  return lines.map((line) => [line.serviceName, sessionText(line, true)].filter(Boolean).join(' ')).join(' · ');
}

export interface Person {
  id: string;
  name: string;
}

const personOf = (user?: { id?: string; firstName?: string; lastName?: string } | null): Person | null =>
  user?.id ? { id: user.id, name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || 'Sin nombre' } : null;

/** Quiénes atienden la cita: el personal asignado y quien la atendió. */
export function staffOf(appointment: Appointment): Person[] {
  const people = [
    ...(appointment.attendees ?? []).map((attendee) => personOf(attendee.user)),
    personOf(appointment.attendedBy),
  ].filter((person): person is Person => person !== null);
  return people.filter((person, index) => people.findIndex((other) => other.id === person.id) === index);
}

export const sellerOf = (appointment: Appointment): Person | null => personOf(appointment.createdBy);

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('');

/** Una cita reservada sin pago de reserva: es lo que recepción quiere ver de un vistazo. */
export const lacksReservation = (appointment: Appointment): boolean =>
  appointment.status === AppointmentStatus.reserved && !appointment.reservationPayment;

const MOVABLE: AppointmentStatus[] = [AppointmentStatus.reserved, AppointmentStatus.in_progress];

/**
 * ¿Esta persona puede cambiar la hora o la duración de la cita desde la agenda?
 * Sólo citas vigentes, de hoy en adelante, y sólo quien puede editarlas (los
 * asistentes no: el servidor se lo rechazaría).
 */
export function canMoveAppointment(appointment: Appointment, role: Role | undefined, now: Date = new Date()): boolean {
  if (!MOVABLE.includes(appointment.status)) return false;
  if (!hasPermission(appointment.status, 'canEdit', role)) return false;
  return !isPastDay(appointmentStart(appointment), now);
}

const RESCHEDULERS: Role[] = [Role.admin, Role.medical_staff, Role.sales];

/** «Reagendar» (botón): una cita reservada cambia de fecha; de un «No asistió» nace una cita nueva. */
export function canReschedule(appointment: Appointment, role: Role | undefined): boolean {
  return (
    !!role &&
    RESCHEDULERS.includes(role) &&
    (appointment.status === AppointmentStatus.reserved || appointment.status === AppointmentStatus.no_show)
  );
}

/** «No asistió»: sólo cuando la hora de la cita ya pasó y nadie registró qué ocurrió. */
export function canMarkNoShow(appointment: Appointment, role: Role | undefined, now: Date = new Date()): boolean {
  return (
    !!role &&
    RESCHEDULERS.includes(role) &&
    MOVABLE.includes(appointment.status) &&
    appointmentStart(appointment) < now
  );
}

/** La cita tal como la piden los modales de «Reagendar» y «No asistió». */
export function toActionTarget(appointment: Appointment, now: Date = new Date()): AppointmentActionTarget | null {
  const { status } = appointment;
  if (status !== 'reserved' && status !== 'in_progress' && status !== 'no_show') return null;
  return {
    appointmentId: appointment.id,
    patientName: patientName(appointment),
    date: appointment.scheduledDate,
    status,
    isPast: isPastDay(appointmentStart(appointment), now),
    treatments: treatmentLines(appointment),
    // La agenda no sabe cuánto debe el paciente: esos avisos no se muestran desde aquí.
    attendedUnpaid: 0,
    patientDebt: 0,
  };
}

// ============================================
// Filtros
// ============================================

export interface CalendarFilters {
  search: string;
  /** Estados que no se muestran. Por defecto, las canceladas. */
  hiddenStatuses: AppointmentStatus[];
  staffId: string;
  sellerId: string;
  serviceId: string;
}

export const DEFAULT_FILTERS: CalendarFilters = {
  search: '',
  hiddenStatuses: [AppointmentStatus.cancelled],
  staffId: '',
  sellerId: '',
  serviceId: '',
};

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

/** ¿Hay algún filtro puesto además del de estados por defecto? */
export function hasActiveFilters(filters: CalendarFilters): boolean {
  const defaultHidden = DEFAULT_FILTERS.hiddenStatuses;
  const sameHidden =
    filters.hiddenStatuses.length === defaultHidden.length &&
    filters.hiddenStatuses.every((status) => defaultHidden.includes(status));
  return !sameHidden || !!(filters.search.trim() || filters.staffId || filters.sellerId || filters.serviceId);
}

/** Todo menos el filtro de estados: lo que cuentan los chips de estado. */
export function matchesExceptStatus(appointment: Appointment, filters: CalendarFilters): boolean {
  const search = normalize(filters.search);
  if (search) {
    const haystack = normalize(`${patientName(appointment)} ${appointment.patient?.dni ?? ''}`);
    if (!search.split(/\s+/).every((word) => haystack.includes(word))) return false;
  }
  if (filters.staffId && !staffOf(appointment).some((person) => person.id === filters.staffId)) return false;
  if (filters.sellerId && sellerOf(appointment)?.id !== filters.sellerId) return false;
  if (
    filters.serviceId &&
    !(appointment.appointmentServices ?? []).some(
      (session) => !session.deletedAt && session.serviceInstance?.service?.id === filters.serviceId,
    )
  ) {
    return false;
  }
  return true;
}

export function applyFilters(appointments: Appointment[], filters: CalendarFilters): Appointment[] {
  return appointments.filter(
    (appointment) => !filters.hiddenStatuses.includes(appointment.status) && matchesExceptStatus(appointment, filters),
  );
}

export interface FilterOptions {
  staff: Person[];
  sellers: Person[];
  services: Person[];
}

const byName = (a: Person, b: Person) => a.name.localeCompare(b.name, 'es');

const unique = (people: Person[]): Person[] =>
  people.filter((person, index) => people.findIndex((other) => other.id === person.id) === index).sort(byName);

/** Las opciones de los filtros salen de las citas que hay en pantalla. */
export function filterOptions(appointments: Appointment[]): FilterOptions {
  return {
    staff: unique(appointments.flatMap(staffOf)),
    sellers: unique(appointments.map(sellerOf).filter((person): person is Person => person !== null)),
    services: unique(
      appointments.flatMap((appointment) =>
        (appointment.appointmentServices ?? [])
          .filter((session) => !session.deletedAt && session.serviceInstance?.service?.id)
          .map((session) => ({
            id: session.serviceInstance.service!.id,
            name: session.serviceInstance.service!.name,
          })),
      ),
    ),
  };
}

// ============================================
// Cruces de horario
// ============================================

const OCCUPYING: AppointmentStatus[] = [
  AppointmentStatus.reserved,
  AppointmentStatus.in_progress,
  AppointmentStatus.attended,
];

const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean => aStart < bEnd && aEnd > bStart;

/**
 * Citas vigentes que ocupan (aunque sea en parte) ese tramo. El sistema no
 * impide agendar dos citas a la misma hora: la agenda sólo lo avisa.
 */
export function overlappingAppointments(
  appointments: Appointment[],
  start: Date,
  durationMinutes: number,
  excludeId?: string,
): Appointment[] {
  const from = start.getTime();
  const to = from + durationMinutes * 60_000;
  return appointments.filter(
    (appointment) =>
      appointment.id !== excludeId &&
      OCCUPYING.includes(appointment.status) &&
      overlaps(from, to, appointmentStart(appointment).getTime(), appointmentEnd(appointment).getTime()),
  );
}

/**
 * Citas en las que la misma persona figura atendiendo dos a la vez. Devuelve,
 * por cita, los nombres de quienes están en ese cruce.
 */
export function staffConflicts(appointments: Appointment[]): Map<string, string[]> {
  const live = appointments.filter((appointment) => OCCUPYING.includes(appointment.status));
  const conflicts = new Map<string, Set<string>>();
  const note = (id: string, name: string) => {
    if (!conflicts.has(id)) conflicts.set(id, new Set());
    conflicts.get(id)!.add(name);
  };
  for (let i = 0; i < live.length; i += 1) {
    const staffA = staffOf(live[i]);
    if (staffA.length === 0) continue;
    for (let j = i + 1; j < live.length; j += 1) {
      if (
        !overlaps(
          appointmentStart(live[i]).getTime(),
          appointmentEnd(live[i]).getTime(),
          appointmentStart(live[j]).getTime(),
          appointmentEnd(live[j]).getTime(),
        )
      ) {
        continue;
      }
      for (const person of staffOf(live[j])) {
        if (staffA.some((other) => other.id === person.id)) {
          note(live[i].id, person.name);
          note(live[j].id, person.name);
        }
      }
    }
  }
  return new Map([...conflicts].map(([id, names]) => [id, [...names]]));
}

/** Lo que dice la cabecera de cada día: cuántas citas y cuántas reservadas sin reserva pagada. */
export function daySummary(appointments: Appointment[]): { total: number; withoutReservation: number } {
  const counted = appointments.filter((appointment) => appointment.status !== AppointmentStatus.cancelled);
  return { total: counted.length, withoutReservation: counted.filter(lacksReservation).length };
}

/** Tramo del día de una cita, en minutos desde la medianoche (para dibujarla). */
export const appointmentSpan = (appointment: Appointment) => {
  const start = minutesOfDay(appointmentStart(appointment));
  return { id: appointment.id, start, end: start + appointmentDuration(appointment) };
};
