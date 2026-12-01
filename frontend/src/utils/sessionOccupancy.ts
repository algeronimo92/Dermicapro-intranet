/**
 * Sesión «ocupada» de un paquete: la de una cita reservada, en atención o
 * atendida. Las de citas «no asistió» y canceladas liberan su número: tras una
 * inasistencia el paciente tiene que poder reagendar esa misma sesión.
 *
 * Es la misma definición que aplica el servidor al guardar una cita
 * (backend `services/appointmentSessions.service.ts`).
 */
const OCCUPYING_STATUSES = ['reserved', 'in_progress', 'attended'];

export interface ScheduledSessionLike {
  sessionNumber?: number | null;
  appointment?: { status?: string } | null;
}

export function isOccupyingStatus(status: string | undefined | null): boolean {
  return !!status && OCCUPYING_STATUSES.includes(status);
}

/** Las sesiones del paquete que ocupan un número. */
export function occupiedSessions<T extends ScheduledSessionLike>(sessions: readonly T[] | undefined | null): T[] {
  return (sessions ?? []).filter((s) => isOccupyingStatus(s.appointment?.status));
}

/** Números de sesión ocupados del paquete. */
export function occupiedSessionNumbers(sessions: readonly ScheduledSessionLike[] | undefined | null): Set<number> {
  return new Set(
    occupiedSessions(sessions)
      .map((s) => s.sessionNumber)
      .filter((n): n is number => typeof n === 'number' && n > 0),
  );
}

/** El primer número de sesión libre. */
export function nextFreeSessionNumber(occupied: ReadonlySet<number>): number {
  let number = 1;
  while (occupied.has(number)) number++;
  return number;
}
