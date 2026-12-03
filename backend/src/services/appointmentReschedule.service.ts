import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { recordReschedule } from './appointmentChanges.service';
import { assertAppointmentAsExpected, type ExpectedAppointment } from './appointmentExpectation';
import { carryAppointmentInterests } from './appointmentInterest.service';
import {
  assertCanSchedule,
  loadPackageSchedules,
  lockAppointment,
  lockPackagesForScheduling,
} from './appointmentSessions.service';

/**
 * Reagendar una cita (`POST /appointments/:id/reschedule`).
 *
 * - Cita reservada: se le cambia la fecha. Es la misma cita.
 * - Cita «no asistió»: se crea una cita nueva, reservada, con los tratamientos
 *   de esa cita que todavía se pueden agendar (mismo número de sesión). Los que
 *   ya tienen otra cita o ya se concluyeron no pasan: no les falta fecha. Si no
 *   queda ninguno, se rechaza. La anterior se queda como «no asistió»: la falta
 *   sigue contando.
 * - Cualquier otro estado: no se reagenda desde aquí.
 *
 * No se vende ningún paquete ni se toca dinero: ni orden de pago ni comisión.
 * En los dos casos queda una fila en el historial de la cita.
 */

/** La fecha nueva tal como llega: texto ISO 8601, y tiene que ser futura. */
export function parseRescheduleDate(value: unknown, now: Date = new Date()): Date {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError('Indique la nueva fecha y hora de la cita', 400);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AppError('La nueva fecha no es válida', 400);
  }
  if (date.getTime() <= now.getTime()) {
    throw new AppError('La nueva fecha debe ser posterior a este momento', 400);
  }
  return date;
}

export interface RescheduleInput {
  appointmentId: string;
  scheduledDate: Date;
  reason: string | null;
  userId: string;
  /** Cómo veía la cita quien la reagenda; si ya no está así, 409. */
  expected?: ExpectedAppointment | null;
}

export interface RescheduleResult {
  /** La cita que quedó con la fecha nueva (la misma, o la que se creó). */
  appointment: { id: string; scheduledDate: Date; status: string };
  /** `true` si se creó una cita nueva (la original era «no asistió»). */
  created: boolean;
  /** Tratamientos que quedaron en la cita con la fecha nueva. */
  carriedSessions: number;
  /**
   * Tratamientos de la cita «no asistió» que no pasaron a la nueva porque ya
   * tienen otra cita o su tratamiento se concluyó. En una reservada, 0.
   */
  skippedSessions: number;
}

const STATUS_MESSAGES: Record<string, string> = {
  in_progress: 'La cita está en atención: no se puede reagendar',
  attended: 'La cita ya fue atendida: no se puede reagendar',
  cancelled: 'La cita está cancelada: cree una cita nueva',
};

/** Dentro de una transacción. Bloquea la cita y, si crea otra, los paquetes. */
export async function rescheduleAppointment(
  tx: Prisma.TransactionClient,
  input: RescheduleInput,
): Promise<RescheduleResult> {
  const current = await lockAppointment(tx, input.appointmentId);
  assertAppointmentAsExpected(current, input.expected);

  if (current.status === 'reserved') {
    if (current.scheduledDate.getTime() === input.scheduledDate.getTime()) {
      throw new AppError('La cita ya tiene esa fecha y hora', 400);
    }
    const updated = await tx.appointment.update({
      where: { id: input.appointmentId },
      data: { scheduledDate: input.scheduledDate },
      select: { id: true, scheduledDate: true, status: true },
    });
    await recordReschedule(tx, {
      appointmentId: input.appointmentId,
      fromDate: current.scheduledDate,
      toDate: input.scheduledDate,
      reason: input.reason,
      userId: input.userId,
    });
    const carriedSessions = await tx.session.count({
      where: { appointmentId: input.appointmentId, deletedAt: null },
    });
    return { appointment: updated, created: false, carriedSessions, skippedSessions: 0 };
  }

  if (current.status !== 'no_show') {
    throw new AppError(
      STATUS_MESSAGES[current.status] ?? 'Sólo se reagenda una cita reservada o una a la que el paciente no asistió',
      409,
    );
  }

  // Los tratamientos de la cita a la que faltó.
  const sessions = await tx.session.findMany({
    where: { appointmentId: input.appointmentId, deletedAt: null },
    select: { serviceInstanceId: true, sessionNumber: true },
    orderBy: { createdAt: 'asc' },
  });
  if (sessions.length === 0) {
    throw new AppError('Esta cita ya no tiene tratamientos; cree una nueva', 409);
  }
  const missed = sessions.map((session) => {
    if (session.sessionNumber === null) {
      // Datos antiguos: sin número no se puede comprobar si la sesión está libre.
      throw new AppError('Un tratamiento de esta cita no tiene número de sesión; cree una cita nueva', 409);
    }
    return { serviceInstanceId: session.serviceInstanceId, sessionNumber: session.sessionNumber };
  });

  // Con los paquetes bloqueados, dos personas no reagendan la misma sesión a la vez.
  const packageIds = missed.map((request) => request.serviceInstanceId);
  await lockPackagesForScheduling(tx, packageIds);
  const schedules = await loadPackageSchedules(tx, packageIds);

  // A la cita nueva pasan sólo las sesiones que todavía necesitan fecha. La que
  // ya está en otra cita, o la de un tratamiento concluido, se deja fuera: una
  // cita con dos tratamientos se puede reagendar aunque uno ya tenga su fecha.
  const requests = missed.filter((request) => {
    const schedule = schedules.get(request.serviceInstanceId);
    if (!schedule) return true; // que lo rechace la comprobación de abajo
    if (schedule.concludedAt) return false;
    return !schedule.occupied.some((session) => session.sessionNumber === request.sessionNumber);
  });

  // Las mismas comprobaciones que al crear una cita: paquete del paciente, no
  // concluido y número libre. Si no queda ninguna sesión por reagendar, se
  // comprueban todas: así el rechazo dice por qué (ya agendada o concluido).
  assertCanSchedule(schedules, current.patientId, requests.length > 0 ? requests : missed);
  if (requests.length === 0) {
    // No debería llegar aquí: la comprobación de arriba ya rechazó.
    throw new AppError('Las sesiones de esta cita ya tienen otra fecha: no hace falta reagendar', 409);
  }

  const original = await tx.appointment.findUniqueOrThrow({
    where: { id: input.appointmentId },
    select: { durationMinutes: true, createdById: true },
  });
  const created = await tx.appointment.create({
    data: {
      patientId: current.patientId,
      scheduledDate: input.scheduledDate,
      durationMinutes: original.durationMinutes,
      // Sigue siendo la cita de quien la agendó: ventas sólo ve las suyas. Quién
      // la reagendó queda en el historial.
      createdById: original.createdById,
      status: 'reserved',
    },
    select: { id: true, scheduledDate: true, status: true },
  });
  for (const request of requests) {
    await tx.session.create({
      data: {
        appointmentId: created.id,
        serviceInstanceId: request.serviceInstanceId,
        sessionNumber: request.sessionNumber,
      },
    });
  }
  // La cita nueva nace con el mismo motivo que la original (lo que separó quien
  // la agendó), no con lo que en cabina se haya cambiado antes de que faltara.
  await carryAppointmentInterests(
    tx, input.appointmentId, created.id, requests.map((request) => request.serviceInstanceId),
  );
  await recordReschedule(tx, {
    appointmentId: created.id,
    fromDate: current.scheduledDate,
    toDate: input.scheduledDate,
    fromStatus: 'no_show',
    toStatus: 'reserved',
    replacedAppointmentId: input.appointmentId,
    reason: input.reason,
    userId: input.userId,
  });
  return {
    appointment: created,
    created: true,
    carriedSessions: requests.length,
    skippedSessions: missed.length - requests.length,
  };
}
