import { AppointmentStatus, Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

/**
 * Historial de una cita (`appointment_changes`): cada cambio de fecha y cada
 * cambio de estado, con quién lo hizo y cuándo. Sólo se inserta.
 *
 * La cita guarda sólo su fecha y su estado de hoy; sin esto, al moverla de día
 * no quedaba rastro de la fecha anterior. Se escribe siempre dentro de la misma
 * transacción que cambia la cita, con la cita ya bloqueada.
 */

type Tx = Pick<Prisma.TransactionClient, 'appointmentChange'>;

export const APPOINTMENT_CHANGE_KINDS = ['rescheduled', 'status_changed'] as const;
export type AppointmentChangeKind = (typeof APPOINTMENT_CHANGE_KINDS)[number];

export const CHANGE_REASON_MAX = 500;

const STATUSES: readonly string[] = Object.values(AppointmentStatus);

/**
 * El motivo tal como llega en la petición (`changeReason` o `reason`). Es
 * opcional: vacío o ausente es «sin motivo». Texto de hasta 500 caracteres.
 */
export function parseChangeReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('El motivo debe ser un texto', 400);
  }
  const reason = value.trim();
  if (reason === '') return null;
  if (reason.length > CHANGE_REASON_MAX) {
    throw new AppError(`El motivo no puede tener más de ${CHANGE_REASON_MAX} caracteres`, 400);
  }
  return reason;
}

export interface StatusChange {
  appointmentId: string;
  fromStatus: string;
  toStatus: string;
  reason?: string | null;
  userId: string;
}

/**
 * Deja constancia de un cambio de estado. Si el estado no cambió (o no es un
 * estado conocido) no escribe nada: devuelve `false`.
 */
export async function recordStatusChange(tx: Tx, change: StatusChange): Promise<boolean> {
  if (change.fromStatus === change.toStatus) return false;
  if (!STATUSES.includes(change.fromStatus) || !STATUSES.includes(change.toStatus)) return false;
  await tx.appointmentChange.create({
    data: {
      appointmentId: change.appointmentId,
      kind: 'status_changed',
      fromStatus: change.fromStatus as AppointmentStatus,
      toStatus: change.toStatus as AppointmentStatus,
      reason: change.reason ?? null,
      createdById: change.userId,
    },
  });
  return true;
}

export interface Reschedule {
  /** La cita que queda con la fecha nueva. */
  appointmentId: string;
  fromDate: Date;
  toDate: Date;
  /** Estado antes y después, cuando la fecha nueva va en otra cita. */
  fromStatus?: string;
  toStatus?: string;
  /** La cita «no asistió» que esta reemplaza, si se creó una cita nueva. */
  replacedAppointmentId?: string | null;
  reason?: string | null;
  userId: string;
}

/**
 * Deja constancia de un cambio de fecha. Si la fecha es la misma y no se creó
 * una cita nueva, no escribe nada: devuelve `false`.
 */
export async function recordReschedule(tx: Tx, change: Reschedule): Promise<boolean> {
  const replaced = change.replacedAppointmentId ?? null;
  if (replaced === null && change.fromDate.getTime() === change.toDate.getTime()) return false;
  const status = (value: string | undefined) =>
    value !== undefined && STATUSES.includes(value) ? (value as AppointmentStatus) : null;
  await tx.appointmentChange.create({
    data: {
      appointmentId: change.appointmentId,
      kind: 'rescheduled',
      fromDate: change.fromDate,
      toDate: change.toDate,
      fromStatus: status(change.fromStatus),
      toStatus: status(change.toStatus),
      replacedAppointmentId: replaced,
      reason: change.reason ?? null,
      createdById: change.userId,
    },
  });
  return true;
}
