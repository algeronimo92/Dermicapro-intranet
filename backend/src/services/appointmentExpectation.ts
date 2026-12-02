import { AppError } from '../middlewares/errorHandler';

/**
 * «La cita que yo veía»: quien cambia una cita desde una lista puede mandar el
 * estado y la fecha que tenía en pantalla (`expectedStatus`,
 * `expectedScheduledDate`). Si la cita ya no está así, otra persona la cambió
 * mientras tanto: se responde 409 y no se toca nada.
 *
 * Los dos campos son opcionales: quien no los manda no pasa por esta comprobación.
 */

export const APPOINTMENT_CHANGED_MESSAGE =
  'La cita ya fue cambiada por otra persona. Actualice la lista y revise cómo quedó.';

export interface ExpectedAppointment {
  status: string | null;
  scheduledDate: Date | null;
}

const absent = (value: unknown): boolean => value === undefined || value === null || value === '';

/** Lee `expectedStatus` y `expectedScheduledDate` del cuerpo de la petición. */
export function parseExpectedAppointment(body: unknown): ExpectedAppointment {
  const source = (body ?? {}) as { expectedStatus?: unknown; expectedScheduledDate?: unknown };

  let status: string | null = null;
  if (!absent(source.expectedStatus)) {
    if (typeof source.expectedStatus !== 'string') {
      throw new AppError('El estado esperado de la cita no es válido', 400);
    }
    status = source.expectedStatus;
  }

  let scheduledDate: Date | null = null;
  if (!absent(source.expectedScheduledDate)) {
    const date = typeof source.expectedScheduledDate === 'string' ? new Date(source.expectedScheduledDate) : null;
    if (!date || Number.isNaN(date.getTime())) {
      throw new AppError('La fecha esperada de la cita no es válida', 400);
    }
    scheduledDate = date;
  }

  return { status, scheduledDate };
}

/**
 * Con la cita ya bloqueada: si no está como la veía quien hace el cambio,
 * responde 409. Sin `expected` (o con sus dos campos vacíos) no comprueba nada.
 */
export function assertAppointmentAsExpected(
  current: { status: string; scheduledDate: Date },
  expected: ExpectedAppointment | null | undefined,
): void {
  if (!expected) return;
  const statusChanged = expected.status !== null && expected.status !== current.status;
  const dateChanged =
    expected.scheduledDate !== null && expected.scheduledDate.getTime() !== current.scheduledDate.getTime();
  if (statusChanged || dateChanged) {
    throw new AppError(APPOINTMENT_CHANGED_MESSAGE, 409);
  }
}
