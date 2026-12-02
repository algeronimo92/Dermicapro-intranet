import type {
  DebtAppointment,
  DebtAttention,
  DebtCounters,
  DebtSession,
  DebtSessionAction,
  DebtSummary,
  DebtTreatment,
  PatientDebt,
} from '../services/debts.service';
import { formatDate, formatDateTime } from './dateUtils';

/**
 * Cómo se dice en «Deudas» lo que el servidor ya contó: asistencia, estado de
 * cada cita y de qué tratamientos es la deuda. Aquí no se calcula ninguna
 * regla: sólo se ponen en palabras los datos de `GET /debts`.
 */

export const SHORT_DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
const DAY_AND_MONTH: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
const LONG_DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
const HOUR: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true };

const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', ...SHORT_DAY, ...HOUR };

/** Fecha y hora de una cita, completa: «sáb, 14 nov 2026, 4:00 p. m.». */
export const appointmentWhen = (date: Date | string) => formatDateTime(date, WHEN);

const sameYear = (date: Date | string, now: Date) => new Date(date).getFullYear() === now.getFullYear();

/** «14 nov»; con el año sólo si no es el año en curso. */
export const shortDay = (date: Date | string, now: Date = new Date()) =>
  formatDate(date, sameYear(date, now) ? DAY_AND_MONTH : SHORT_DAY);

/** «14 nov, 4:30 p. m.»; con el año sólo si no es el año en curso. */
export const shortDayTime = (date: Date | string, now: Date = new Date()) =>
  formatDateTime(date, { ...(sameYear(date, now) ? DAY_AND_MONTH : SHORT_DAY), ...HOUR });

/** «14 de noviembre», para los nombres accesibles de los botones. */
export const longDay = (date: Date | string) => formatDate(date, LONG_DAY);

export const money = (amount: number) =>
  `S/ ${amount.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const daysText = (days: number) => (days === 0 ? 'hoy' : `hace ${plural(days, 'día', 'días')}`);

/** Días de calendario desde una fecha hasta hoy. */
export function daysSince(iso: string, now: Date = new Date()): number {
  const then = new Date(iso);
  const a = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** Estado de una cita: decide el icono y el color; siempre va acompañado del texto. */
export type DebtVisitTone = 'attended' | 'missed' | 'cancelled' | 'unmarked' | 'neutral';

/** Estado de la cita de una sesión, en palabras. */
export function sessionStatus(session: DebtSession, now: Date = new Date()): { text: string; tone: DebtVisitTone } {
  switch (session.status) {
    case 'attended':
      return { text: 'Asistió', tone: 'attended' };
    case 'no_show':
      return { text: 'No asistió', tone: 'missed' };
    case 'cancelled': {
      const when = session.cancelledAt ? ` el ${shortDay(session.cancelledAt, now)}` : '';
      const who = session.cancelledBy ? ` por ${session.cancelledBy}` : '';
      return { text: `Cancelada${when}${who}`, tone: 'cancelled' };
    }
    default:
      if (session.needsAction === 'unmarked') return { text: 'Falta registrar si asistió', tone: 'unmarked' };
      return { text: session.status === 'in_progress' ? 'En atención' : 'Agendada', tone: 'neutral' };
  }
}

export const sessionLabel = (sessionNumber: number | null) =>
  (sessionNumber ? `Sesión ${sessionNumber}` : 'Sesión sin número');

/** Los contadores que no están en cero, con los mismos nombres que el Excel. */
export function countersParts(counters: DebtCounters): string[] {
  const parts: [number, string][] = [
    [counters.attended, 'Asistió'],
    [counters.noShow, 'No asistió'],
    [counters.cancelled, 'Canceladas'],
    [counters.unmarked, 'Falta registrar'],
    [counters.rescheduled, 'Cambios de fecha'],
  ];
  return parts.filter(([count]) => count > 0).map(([count, label]) => `${label} ${count}`);
}

export const allTreatments = (debtor: PatientDebt): DebtTreatment[] =>
  debtor.items.flatMap((item) => item.treatments);

/** «HIFU facial · 4 sesiones»: el tratamiento en corto, para la fila. */
export const treatmentShort = (treatment: DebtTreatment) =>
  `${treatment.serviceName} · ${plural(treatment.totalSessions, 'sesión', 'sesiones')}`;

/** «HIFU facial · x4 · 4 sesiones»: con el nombre del paquete, para el detalle. */
export const treatmentFull = (treatment: DebtTreatment) =>
  [treatment.serviceName, treatment.packageLabel, plural(treatment.totalSessions, 'sesión', 'sesiones')]
    .filter(Boolean)
    .join(' · ');

/** Los primeros tratamientos que debe y cuántos más quedan sin nombrar. */
export function treatmentsSummary(debtor: PatientDebt, max = 2): { shown: string[]; more: number } {
  const all = allTreatments(debtor);
  return { shown: all.slice(0, max).map(treatmentShort), more: Math.max(0, all.length - max) };
}

/** De qué es la deuda en un renglón («HIFU facial · 4 sesiones +1 más») y la lista completa para el `title`. */
export function treatmentsLine(debtor: PatientDebt): { text: string; title: string } {
  const all = allTreatments(debtor).map(treatmentShort);
  if (all.length === 0) return { text: 'Orden de pago sin tratamientos', title: '' };
  return {
    text: all.length > 1 ? `${all[0]} +${all.length - 1} más` : all[0],
    title: all.join('\n'),
  };
}

/** Lo que una cita tiene de los tratamientos que el paciente debe. */
export interface AppointmentTreatmentLine {
  serviceInstanceId: string;
  serviceName: string;
  packageLabel: string | null;
  sessionNumber: number | null;
  totalSessions: number;
}

export function appointmentTreatmentLines(debtor: PatientDebt, appointmentId: string): AppointmentTreatmentLine[] {
  return allTreatments(debtor).flatMap((treatment) =>
    treatment.sessions
      .filter((session) => session.appointmentId === appointmentId)
      .map((session) => ({
        serviceInstanceId: treatment.serviceInstanceId,
        serviceName: treatment.serviceName,
        packageLabel: treatment.packageLabel,
        sessionNumber: session.sessionNumber,
        totalSessions: treatment.totalSessions,
      })),
  );
}

/** ¿El servidor señaló esa cita como pasada y sin registrar si el paciente asistió? */
export const isUnmarkedAppointment = (debtor: PatientDebt, appointmentId: string): boolean =>
  allTreatments(debtor).some((treatment) =>
    treatment.sessions.some((s) => s.appointmentId === appointmentId && s.needsAction === 'unmarked'));

/** Cómo le fue en la última cita, para la fila. */
export function lastAppointmentNote(
  debtor: PatientDebt,
  last: DebtAppointment,
  now: Date = new Date(),
): { text: string; tone: DebtVisitTone } {
  const day = shortDay(last.scheduledDate, now);
  if (last.status === 'attended') {
    return { text: `Asistió · ${daysText(daysSince(last.scheduledDate, now))}`, tone: 'attended' };
  }
  if (last.status === 'no_show') return { text: `No asistió · ${day}`, tone: 'missed' };
  if (isUnmarkedAppointment(debtor, last.id)) return { text: `Falta registrar · ${day}`, tone: 'unmarked' };
  // Reservada o en atención, pero de hoy: todavía no es un pendiente.
  return { text: last.status === 'in_progress' ? `En atención · ${day}` : `Agendada · ${day}`, tone: 'neutral' };
}

/** Lo que pide resolver un paciente; en la fila sólo se muestra la primera señal. */
export type DebtSignalKind = 'unmarked' | 'missed' | 'withoutNewDate' | 'attendedUnpaid';
export interface DebtSignal { kind: DebtSignalKind; label: string }

/**
 * Las señales del paciente, de la más urgente a la menos. No decide nada: lee
 * los contadores y pendientes que ya calculó el servidor. «No asistió» sólo se
 * dice cuando el servidor señaló un «No asistió» sin nueva fecha; si la sesión quedó
 * libre por una cancelación, la señal es «Sesión sin nueva fecha».
 */
export function debtSignals(debtor: PatientDebt): DebtSignal[] {
  const signals: DebtSignal[] = [];
  if (debtor.counters.unmarked > 0 || debtor.pendingActions.unmarked > 0) {
    signals.push({ kind: 'unmarked', label: 'Falta registrar si asistió' });
  }
  if (debtor.pendingActions.missed > 0) {
    signals.push({ kind: 'missed', label: 'No asistió y sin nueva fecha' });
  } else if (debtor.counters.withoutNewDate > 0) {
    signals.push({ kind: 'withoutNewDate', label: 'Sesión sin nueva fecha' });
  }
  if (debtor.attendedUnpaid > 0) signals.push({ kind: 'attendedUnpaid', label: 'Sesiones hechas sin pagar' });
  return signals;
}

/** «No asistió 2 veces», o nada si nunca faltó. */
export const noShowText = (count: number): string | null =>
  (count > 0 ? `No asistió ${plural(count, 'vez', 'veces')}` : null);

/** Una cita con algo por resolver, con lo que tiene de los tratamientos que se deben. */
export interface PendingLine {
  appointmentId: string;
  kind: DebtSessionAction;
  date: string;
  status: DebtSession['status'];
  /** «HIFU facial · Sesión 2», uno por tratamiento de la cita que pide resolverse. */
  what: string[];
  /** «la sesión 2 de HIFU facial», para los nombres accesibles. */
  spoken: string;
}

const PENDING_REASON: Record<DebtSessionAction, string> = {
  unmarked: 'falta registrar si asistió',
  missed: 'no asistió y no tiene nueva fecha',
};

export const pendingReason = (kind: DebtSessionAction) => PENDING_REASON[kind];

const spokenSession = (serviceName: string, sessionNumber: number | null) =>
  (sessionNumber ? `la sesión ${sessionNumber} de ${serviceName}` : `la sesión de ${serviceName}`);

/**
 * Las citas del paciente que el servidor marcó con algo por hacer (`needsAction`),
 * de la más antigua a la más nueva. Una cita con dos tratamientos es una sola
 * línea: los botones actúan sobre la cita entera.
 */
export function pendingLines(debtor: PatientDebt): PendingLine[] {
  type Building = PendingLine & { spokenParts: string[] };
  const byAppointment = new Map<string, Building>();
  for (const treatment of allTreatments(debtor)) {
    for (const session of treatment.sessions) {
      if (session.needsAction === null) continue;
      const key = `${session.appointmentId}-${session.needsAction}`;
      const line: Building = byAppointment.get(key) ?? {
        appointmentId: session.appointmentId,
        kind: session.needsAction,
        date: session.date,
        status: session.status,
        what: [],
        spoken: '',
        spokenParts: [],
      };
      line.what.push(`${treatment.serviceName} · ${sessionLabel(session.sessionNumber)}`);
      line.spokenParts.push(spokenSession(treatment.serviceName, session.sessionNumber));
      byAppointment.set(key, line);
    }
  }
  return [...byAppointment.values()]
    .map(({ spokenParts, ...line }) => ({ ...line, spoken: spokenParts.join(' y ') }))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

/** Fecha de una línea por resolver: con hora si la cita sigue abierta. */
export const pendingWhen = (line: PendingLine, now: Date = new Date()) =>
  (line.kind === 'unmarked' ? shortDayTime(line.date, now) : shortDay(line.date, now));

/** «Reagendar la sesión 2 de HIFU facial de María Pérez, cita del 14 de noviembre». */
export const actionAriaLabel = (verb: string, line: PendingLine, patientName: string) =>
  `${verb} ${line.spoken} de ${patientName}, cita del ${longDay(line.date)}`;

/** Qué se hizo con una cita desde la lista. */
export type DebtActionKind = 'noShow' | 'reschedule' | 'cancel';

/** La línea verde que queda en la fila después de actuar. */
export function doneText(kind: DebtActionKind, newDate?: string, now: Date = new Date()): string {
  if (kind === 'noShow') return 'Listo: se registró que no asistió';
  if (kind === 'cancel') return 'Listo: cita cancelada';
  return newDate ? `Listo: reagendada para el ${shortDayTime(newDate, now)}` : 'Listo: reagendada';
}

/** El aviso de éxito, con el dato concreto. */
export function doneToast(
  kind: DebtActionKind,
  appointmentDate: string,
  result?: { newDate: string; created: boolean; carriedSessions?: number; skippedSessions?: number },
  now: Date = new Date(),
): string {
  const day = shortDay(appointmentDate, now);
  if (kind === 'noShow') return `Cita del ${day}: se registró que no asistió`;
  if (kind === 'cancel') return `Cita del ${day} cancelada`;
  if (!result) return `Cita del ${day} reagendada`;
  const when = shortDayTime(result.newDate, now);
  if (!result.created) return `Cita del ${day} reagendada para el ${when}`;
  // De un «No asistió» sólo pasan las sesiones que seguían sin fecha: se dice cuántas se incluyeron y cuántas no.
  const carried = result.carriedSessions ?? 0;
  const skipped = result.skippedSessions ?? 0;
  if (skipped === 0) return `Se creó una cita nueva para el ${when}`;
  const withWhat = carried > 0 ? ` con ${plural(carried, 'sesión', 'sesiones')}` : '';
  const left = skipped === 1 ? '1 sesión no se incluyó porque ya tenía otra cita' : `${skipped} sesiones no se incluyeron porque ya tenían otra cita`;
  return `Se creó una cita nueva para el ${when}${withWhat}. ${left}`;
}

/** Los avisos «Por resolver», en el orden en que se muestran. */
export const ATTENTION_ORDER: DebtAttention[] = ['comingSoon', 'unmarked', 'missed', 'attendedUnpaid', 'noNextAppointment'];

export const ATTENTION_LABELS: Record<DebtAttention, string> = {
  comingSoon: 'Vienen hoy o mañana',
  unmarked: 'Falta registrar si asistieron',
  missed: 'No asistieron y no tienen nueva fecha',
  attendedUnpaid: 'Sesiones hechas sin pagar',
  noNextAppointment: 'Sin próxima cita',
};

export interface AttentionChip { value: DebtAttention | ''; label: string; count: number }

/** Los avisos con su cuenta de toda la clínica; «Todos» al final. Los que están en cero también salen. */
export function attentionChips(summary: DebtSummary): AttentionChip[] {
  const chips: AttentionChip[] = ATTENTION_ORDER.map((value) => ({
    value,
    count: summary.attention[value].patients,
    label: value === 'attendedUnpaid' && summary.attention.attendedUnpaid.amount > 0
      ? `${ATTENTION_LABELS[value]} · ${money(summary.attention.attendedUnpaid.amount)}`
      : ATTENTION_LABELS[value],
  }));
  return [...chips, { value: '', label: 'Todos', count: summary.patients }];
}

/** ¿No queda nada por resolver en ningún aviso? */
export const nothingToResolve = (summary: DebtSummary) =>
  ATTENTION_ORDER.every((value) => summary.attention[value].patients === 0);

/** Qué se dice cuando la lista sale vacía, y qué se ofrece para seguir. */
export interface DebtEmptyState {
  message: string;
  action: null | { kind: 'clearSearch' | 'clearFilters'; label: string } | { kind: 'attention'; value: DebtAttention; label: string };
}

export function emptyState(
  filters: { search: string; attention: DebtAttention | ''; otherFilters: boolean },
  summary: DebtSummary,
): DebtEmptyState {
  if (summary.patients === 0) {
    return { message: 'Nadie debe: todos los tratamientos están pagados.', action: null };
  }
  if (filters.search) {
    return {
      message: `Ningún paciente coincide con “${filters.search}”.`,
      action: { kind: 'clearSearch', label: 'Quitar búsqueda' },
    };
  }
  if (filters.otherFilters || filters.attention === '') {
    return {
      message: 'Ningún paciente con deuda cumple esos filtros.',
      action: { kind: 'clearFilters', label: 'Quitar filtros' },
    };
  }
  switch (filters.attention) {
    case 'unmarked': {
      const missed = summary.attention.missed.patients;
      return {
        message: 'Todas las citas pasadas ya tienen registrado si asistieron. Todo al día.',
        action: missed > 0
          ? { kind: 'attention', value: 'missed', label: `Ver los que no asistieron y no tienen nueva fecha (${missed})` }
          : null,
      };
    }
    case 'comingSoon':
      return { message: 'Nadie que venga hoy o mañana tiene deuda.', action: null };
    case 'missed':
      return { message: 'Todos los que no asistieron ya tienen nueva fecha.', action: null };
    case 'attendedUnpaid':
      return { message: 'Nadie tiene sesiones hechas sin pagar.', action: null };
    default:
      return { message: 'Todos los que deben tienen una próxima cita.', action: null };
  }
}

/** «A la sesión 2 se le podrá dar nueva fecha.»: qué pasa con las sesiones de una cita en la que se registra que no asistió. */
export function freedSessionsText(lines: AppointmentTreatmentLine[]): string {
  if (lines.length > 1) return 'A las sesiones de esta cita se les podrá dar nueva fecha.';
  const number = lines[0]?.sessionNumber;
  return number ? `A la sesión ${number} se le podrá dar nueva fecha.` : 'A la sesión se le podrá dar nueva fecha.';
}

/**
 * De qué es la cita nueva al reagendar un «No asistió»: «para la sesión 2», «para la
 * misma sesión» o, si la cita tenía varias, sólo para las que siguen sin fecha
 * (las que ya tienen otra cita no se repiten).
 */
export function sessionsRef(lines: AppointmentTreatmentLine[]): string {
  if (lines.length > 1) return 'solo para las sesiones que todavía no tienen nueva fecha';
  const number = lines[0]?.sessionNumber;
  return number ? `para la sesión ${number}` : 'para la misma sesión';
}

export const debtorName = (debtor: PatientDebt) => `${debtor.patient.firstName} ${debtor.patient.lastName}`;

/** Qué parte de lo que debe ya está pagada, de 0 a 100, para la barra. */
export const percentPaid = (paid: number, total: number) =>
  (total > 0 ? Math.min(100, Math.max(0, Math.round((paid / total) * 100))) : 0);
