import { AppError } from '../middlewares/errorHandler';
import { APPOINTMENT_CANCELLED_REASON } from './appointmentSessions.service';

/**
 * Lo que el listado de citas (calendario, lista y tablero) y el cambio de
 * horario desde el calendario necesitan revisar antes de tocar la base.
 */

/** Tope de citas por consulta: el calendario pide un rango entero de una vez. */
export const MAX_APPOINTMENTS_PER_PAGE = 1000;
export const MIN_APPOINTMENT_MINUTES = 15;
export const MAX_APPOINTMENT_MINUTES = 720;

const absent = (value: unknown): boolean => value === undefined || value === null || value === '';

/** `page` y `limit` de la consulta: enteros positivos, con tope. */
export function parseListPaging(query: { page?: unknown; limit?: unknown }): { page: number; take: number } {
  const read = (value: unknown, fallback: number, label: string): number => {
    if (absent(value)) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new AppError(`${label} no es válido`, 400);
    }
    return parsed;
  };
  const page = read(query.page, 1, 'El número de página');
  const take = Math.min(read(query.limit, 10, 'El tamaño de página'), MAX_APPOINTMENTS_PER_PAGE);
  return { page, take };
}

/**
 * Nueva fecha y duración de una cita en `PUT /appointments/:id`. Los dos son
 * opcionales; lo que llega tiene que poder guardarse: antes una fecha ilegible
 * terminaba en un error 500 y la duración se guardaba aunque fuera negativa.
 */
export function parseAppointmentSchedule(body: unknown): { scheduledDate?: Date; durationMinutes?: number } {
  const source = (body ?? {}) as { scheduledDate?: unknown; durationMinutes?: unknown };
  const result: { scheduledDate?: Date; durationMinutes?: number } = {};

  if (!absent(source.scheduledDate)) {
    const date = typeof source.scheduledDate === 'string' ? new Date(source.scheduledDate) : null;
    if (!date || Number.isNaN(date.getTime())) {
      throw new AppError('La fecha y hora de la cita no son válidas', 400);
    }
    result.scheduledDate = date;
  }

  if (!absent(source.durationMinutes)) {
    const minutes = Number(source.durationMinutes);
    if (!Number.isInteger(minutes) || minutes < MIN_APPOINTMENT_MINUTES || minutes > MAX_APPOINTMENT_MINUTES) {
      throw new AppError(
        `La duración de la cita debe estar entre ${MIN_APPOINTMENT_MINUTES} minutos y ${MAX_APPOINTMENT_MINUTES / 60} horas`,
        400,
      );
    }
    result.durationMinutes = minutes;
  }

  return result;
}

interface ListedSession {
  serviceInstanceId: string;
  sessionNumber: number | null;
  deletedAt: Date | null;
  deleteReason: string | null;
}

/**
 * Los tratamientos de una cita que el listado debe mostrar: los que siguen en
 * ella. Uno quitado (al editar la cita, concluir el tratamiento o cambiar de
 * paquete) ya no es de la cita y no se muestra.
 *
 * Una cita cancelada no conserva ninguno (cancelar los retira): de ella se
 * muestran los que su última cancelación retiró, para que siga diciendo de qué era.
 */
export function visibleSessions<T extends ListedSession>(status: string, sessions: T[]): T[] {
  const live = sessions.filter((session) => session.deletedAt === null);
  if (status !== 'cancelled' || live.length > 0) return live;

  const cancelled = sessions.filter(
    (session) => session.deletedAt !== null && session.deleteReason === APPOINTMENT_CANCELLED_REASON,
  );
  if (cancelled.length === 0) return [];
  const lastCancelledAt = Math.max(...cancelled.map((session) => session.deletedAt!.getTime()));
  const seen = new Set<string>();
  return cancelled.filter((session) => {
    if (session.deletedAt!.getTime() !== lastCancelledAt) return false;
    const key = `${session.serviceInstanceId}:${session.sessionNumber ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
