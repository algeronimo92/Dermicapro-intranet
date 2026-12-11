import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { BINDING_COMMISSIONS, lockPackageCommissions } from './commission.service';
import { lockPaymentOrder } from './paymentOrderBalance.service';

/**
 * Las reglas de las sesiones de una cita: qué números se pueden agendar, qué
 * tratamientos se pueden quitar y qué cambios de estado se permiten.
 *
 * «Editar cita» aceptaba cualquier cosa: una sesión 4 en un paquete de 3, la
 * misma sesión dos veces, un paquete de otro paciente o ya concluido, y quitar
 * un tratamiento con pagos para vender otro más chico por fuera (que dejaba el
 * primero cobrado y sin sesiones, y generaba una segunda comisión). La pantalla
 * evita casi todo eso; esta es la comprobación que no depende de la pantalla.
 *
 * Sólo se comprueba lo que la petición cambia: una cita vieja con datos raros
 * se puede seguir editando mientras no se agregue nada inválido.
 */

/**
 * Sesión «ocupada»: la que no está dada de baja y cuya cita está reservada, en
 * atención o atendida. Las de citas «no asistió» y canceladas liberan su
 * número: tras una inasistencia el paciente tiene que poder reagendar esa misma
 * sesión.
 */
export const OCCUPYING_STATUSES = ['reserved', 'in_progress', 'attended'] as const;

export function isOccupyingStatus(status: string): boolean {
  return (OCCUPYING_STATUSES as readonly string[]).includes(status);
}

export const OCCUPIED_SESSIONS = {
  deletedAt: null,
  appointment: { status: { in: [...OCCUPYING_STATUSES] } },
} satisfies Prisma.SessionWhereInput;

export const CONCLUDED_MESSAGE =
  'ya fue concluido: no recibe más sesiones. Si fue un error, administración puede deshacer la conclusión';

/** `deleteReason` de las sesiones que se dan de baja al cancelar su cita. */
export const APPOINTMENT_CANCELLED_REASON = 'Cita cancelada';
/** `deleteReason` de las sesiones que se dan de baja al concluir su tratamiento. */
export const TREATMENT_CONCLUDED_REASON = 'Tratamiento concluido';
/** `deleteReason` de las sesiones que se dan de baja al cambiar de paquete. */
export const PACKAGE_CHANGED_REASON = 'Cambio de paquete';

/**
 * Bloquea la cita (FOR UPDATE) y devuelve su estado actual, su paciente y su
 * fecha, leídos de la base. Atender, deshacer la atención, editar, reagendar,
 * cancelar y concluir un tratamiento pasan así de a uno por cita.
 */
export async function lockAppointment(
  tx: Prisma.TransactionClient,
  appointmentId: string,
): Promise<{ status: string; patientId: string; scheduledDate: Date }> {
  const rows = await tx.$queryRaw<{ status: string; patient_id: string; scheduled_date: Date }[]>`
    SELECT status::text AS status, patient_id, scheduled_date FROM appointments WHERE id = ${appointmentId} FOR UPDATE`;
  if (rows.length === 0) {
    throw new AppError('Cita no encontrada', 404);
  }
  return { status: rows[0].status, patientId: rows[0].patient_id, scheduledDate: new Date(rows[0].scheduled_date) };
}

/** `sessionNumber` tal como llega en la petición: entero de 1 en adelante. */
export function parseSessionNumber(value: unknown): number {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) {
    throw new AppError('Número de sesión inválido', 400);
  }
  return number;
}

export interface SessionSlots {
  /** Nombre del tratamiento, para los mensajes. */
  label: string;
  totalSessions: number;
  /** Números ya ocupados en otras citas (o en esta, si no se están quitando). */
  occupied: readonly (number | null)[];
}

/**
 * Las sesiones nuevas caben en el paquete: cada número existe en él y no está
 * ocupado ni repetido en la misma petición.
 */
export function assertSessionNumbersFit(slots: SessionSlots, requested: readonly number[]): void {
  const taken = new Set(slots.occupied.filter((n): n is number => n !== null));
  const inRequest = new Set<number>();
  for (const number of requested) {
    if (number > slots.totalSessions) {
      const size = slots.totalSessions === 1 ? '1 sesión' : `${slots.totalSessions} sesiones`;
      throw new AppError(`«${slots.label}» es de ${size}: no se puede agendar la sesión ${number}`, 400);
    }
    if (inRequest.has(number)) {
      throw new AppError(`La sesión ${number} de «${slots.label}» está repetida en esta cita`, 400);
    }
    if (taken.has(number)) {
      throw new AppError(`La sesión ${number} de «${slots.label}» ya está agendada o realizada en otra cita`, 409);
    }
    inRequest.add(number);
  }
}

export interface PackageSchedule {
  id: string;
  patientId: string;
  serviceId: string;
  label: string;
  totalSessions: number;
  concludedAt: Date | null;
  paymentOrderId: string | null;
  /** Tiene una comisión que depende de él (ver BINDING_COMMISSIONS). */
  hasCommission: boolean;
  occupied: { id: string; appointmentId: string; sessionNumber: number | null; attended: boolean }[];
}

function packageLabel(serviceName: string, packageLabelText: string | null): string {
  return packageLabelText ? `${serviceName} ${packageLabelText}` : serviceName;
}

/** Cómo está cada paquete vendido: de quién es, si sigue abierto y qué sesiones tiene ocupadas. */
export async function loadPackageSchedules(
  tx: Prisma.TransactionClient,
  serviceInstanceIds: readonly string[],
): Promise<Map<string, PackageSchedule>> {
  const result = new Map<string, PackageSchedule>();
  if (serviceInstanceIds.length === 0) return result;
  const rows = await tx.serviceInstance.findMany({
    where: { id: { in: [...new Set(serviceInstanceIds)] } },
    select: {
      id: true,
      patientId: true,
      serviceId: true,
      totalSessions: true,
      concludedAt: true,
      paymentOrderId: true,
      service: { select: { name: true } },
      servicePackage: { select: { label: true } },
      commissions: { where: BINDING_COMMISSIONS, select: { id: true }, take: 1 },
      appointmentServices: {
        where: OCCUPIED_SESSIONS,
        select: { id: true, appointmentId: true, sessionNumber: true, appointment: { select: { status: true } } },
      },
    },
  });
  for (const row of rows) {
    result.set(row.id, {
      id: row.id,
      patientId: row.patientId,
      serviceId: row.serviceId,
      label: packageLabel(row.service.name, row.servicePackage.label),
      totalSessions: row.totalSessions,
      concludedAt: row.concludedAt,
      paymentOrderId: row.paymentOrderId,
      hasCommission: row.commissions.length > 0,
      occupied: row.appointmentServices.map((s) => ({
        id: s.id,
        appointmentId: s.appointmentId,
        sessionNumber: s.sessionNumber,
        attended: s.appointment.status === 'attended',
      })),
    });
  }
  return result;
}

/**
 * Pone en fila a quien agende o quite sesiones de estos paquetes, hasta el
 * final de la transacción: dos citas que piden la misma sesión pasan de a una.
 *
 * `withPaymentOrders`: cuando la misma transacción vaya a tocar después la
 * orden de pago de alguno (precio pactado, liberar deuda), se bloquean primero
 * las órdenes, que es el orden de todo el sistema (orden de pago -> paquete).
 * Si no, sólo los paquetes: agendar no debe depender del privilegio UPDATE
 * sobre las órdenes de pago.
 */
export async function lockPackagesForScheduling(
  tx: Prisma.TransactionClient,
  serviceInstanceIds: readonly string[],
  options: { withPaymentOrders?: boolean } = {},
): Promise<void> {
  const ids = [...new Set(serviceInstanceIds)];
  if (ids.length === 0) return;
  if (options.withPaymentOrders) {
    const linked = await tx.serviceInstance.findMany({
      where: { id: { in: ids }, paymentOrderId: { not: null } },
      select: { paymentOrderId: true },
    });
    const orderIds = [...new Set(linked.map((row) => row.paymentOrderId!))].sort();
    for (const orderId of orderIds) {
      await lockPaymentOrder(tx, orderId);
    }
  }
  await lockPackageCommissions(tx, ids);
}

export interface NewSessionRequest {
  serviceInstanceId: string;
  sessionNumber: number;
}

/**
 * Sesiones nuevas sobre paquetes que el paciente ya tiene: el paquete es suyo,
 * sigue abierto y el número cabe. `removedSessionIds` son las sesiones que la
 * misma petición da de baja (su número queda libre).
 */
export function assertCanSchedule(
  schedules: ReadonlyMap<string, PackageSchedule>,
  patientId: string,
  requests: readonly NewSessionRequest[],
  removedSessionIds: ReadonlySet<string> = new Set(),
): void {
  const byPackage = new Map<string, number[]>();
  for (const request of requests) {
    byPackage.set(request.serviceInstanceId, [...(byPackage.get(request.serviceInstanceId) ?? []), request.sessionNumber]);
  }
  for (const [serviceInstanceId, numbers] of byPackage) {
    const schedule = schedules.get(serviceInstanceId);
    if (!schedule) throw new AppError('Tratamiento no encontrado', 404);
    if (schedule.patientId !== patientId) throw new AppError('El tratamiento no es de este paciente', 400);
    if (schedule.concludedAt) throw new AppError(`«${schedule.label}» ${CONCLUDED_MESSAGE}`, 409);
    assertSessionNumbersFit(
      {
        label: schedule.label,
        totalSessions: schedule.totalSessions,
        occupied: schedule.occupied.filter((s) => !removedSessionIds.has(s.id)).map((s) => s.sessionNumber),
      },
      numbers,
    );
  }
}

export interface SessionRemoval {
  /** Sesiones que la petición da de baja, con su paquete. */
  removed: readonly { id: string; serviceInstanceId: string }[];
  /** Sesiones nuevas de la misma petición sobre paquetes existentes. */
  added: readonly NewSessionRequest[];
  /** Servicio de cada paquete nuevo que la misma petición vende. */
  newPackageServiceIds: readonly string[];
}

/**
 * Quitar tratamientos de una cita no puede dejar un paquete cobrado sin
 * sesiones, ni servir para cambiarlo por otro una vez empezado.
 */
export function assertCanRemove(schedules: ReadonlyMap<string, PackageSchedule>, change: SessionRemoval): void {
  const removedIds = new Set(change.removed.map((s) => s.id));
  for (const serviceInstanceId of new Set(change.removed.map((s) => s.serviceInstanceId))) {
    const schedule = schedules.get(serviceInstanceId);
    if (!schedule) continue;

    const attended = schedule.occupied.filter((s) => s.attended).length;
    const started = attended > 0 || schedule.hasCommission;

    // Después de la primera sesión no existe «pasar a otro paquete»: el
    // paciente sigue con el suyo y, si decide parar, se concluye.
    if (started && change.newPackageServiceIds.includes(schedule.serviceId)) {
      throw new AppError(
        `«${schedule.label}» ya tiene sesiones realizadas o comisión: no se puede cambiar por otro paquete desde «Editar cita». ` +
          'El paciente sigue con su paquete; si decide parar, se concluye el tratamiento',
        409,
      );
    }

    const before = schedule.occupied.length;
    const after =
      schedule.occupied.filter((s) => !removedIds.has(s.id)).length +
      change.added.filter((s) => s.serviceInstanceId === serviceInstanceId).length;
    if (before > 0 && after === 0 && (started || schedule.paymentOrderId)) {
      throw new AppError(
        `No se puede quitar «${schedule.label}» de la cita: ya tiene orden de pago, comisión o sesiones realizadas. ` +
          'Para mover la sesión de día cambie la fecha de la cita; para pasar a otro paquete use «Cambiar paquete» en la cita; ' +
          'si el paciente ya no la hará, cancele la cita',
        409,
      );
    }
  }
}

/** Tratamientos de la cita (no dados de baja) con lo necesario para decidir un cambio de estado. */
async function loadAppointmentSessions(tx: Prisma.TransactionClient, appointmentId: string) {
  return tx.session.findMany({
    where: { appointmentId, deletedAt: null },
    select: {
      id: true,
      sessionNumber: true,
      serviceInstanceId: true,
      serviceInstance: {
        select: {
          concludedAt: true,
          service: { select: { name: true } },
          servicePackage: { select: { label: true } },
        },
      },
    },
  });
}

/** Atender una cita con un tratamiento ya concluido: se rechaza. */
export async function assertNoConcludedPackages(tx: Prisma.TransactionClient, appointmentId: string): Promise<void> {
  const sessions = await loadAppointmentSessions(tx, appointmentId);
  const concluded = sessions.find((s) => s.serviceInstance.concludedAt);
  if (concluded) {
    const { service, servicePackage } = concluded.serviceInstance;
    throw new AppError(`«${packageLabel(service.name, servicePackage.label)}» ${CONCLUDED_MESSAGE}`, 409);
  }
}

/**
 * Cambio de estado de una cita, visto desde sus tratamientos.
 *
 * - A «reservada» o «en atención» no pasa una cita con un tratamiento
 *   concluido; si venía de «atendida», primero se deshace la conclusión.
 * - Una cita «no asistió» sin tratamientos no se reactiva.
 * - Reactivar una cita «no asistió» o cancelada vuelve a ocupar sus números de
 *   sesión: si el paciente ya reagendó esa sesión en otra cita, se rechaza.
 */
export async function assertStatusChangeAllowed(
  tx: Prisma.TransactionClient,
  appointmentId: string,
  from: string,
  to: string,
): Promise<void> {
  if (from === to || (to !== 'reserved' && to !== 'in_progress')) return;

  const sessions = await loadAppointmentSessions(tx, appointmentId);

  const concluded = sessions.find((s) => s.serviceInstance.concludedAt);
  if (concluded) {
    const { service, servicePackage } = concluded.serviceInstance;
    const label = packageLabel(service.name, servicePackage.label);
    throw new AppError(
      from === 'attended'
        ? `«${label}» ya fue concluido. Deshaga primero la conclusión del tratamiento`
        : `«${label}» ${CONCLUDED_MESSAGE}`,
      409,
    );
  }

  if (isOccupyingStatus(from)) return;

  if (from === 'no_show' && sessions.length === 0) {
    throw new AppError('Esta cita ya no tiene tratamientos; cree una nueva', 409);
  }
  if (sessions.length === 0) return;

  const serviceInstanceIds = sessions.map((s) => s.serviceInstanceId);
  await lockPackagesForScheduling(tx, serviceInstanceIds);
  const schedules = await loadPackageSchedules(tx, serviceInstanceIds);
  for (const session of sessions) {
    const schedule = schedules.get(session.serviceInstanceId);
    if (!schedule || session.sessionNumber === null) continue;
    const taken = schedule.occupied.some(
      (s) => s.appointmentId !== appointmentId && s.sessionNumber === session.sessionNumber,
    );
    if (taken) {
      throw new AppError(
        `La sesión ${session.sessionNumber} de «${schedule.label}» ya se agendó en otra cita. Cree una cita nueva en lugar de reactivar esta`,
        409,
      );
    }
  }
}

/**
 * Reactivar una cita cancelada le devuelve los tratamientos que le quitó la
 * cancelación (sesiones dadas de baja con «Cita cancelada»). Sin esto la cita
 * volvía «reservada» y vacía: el tratamiento seguía saliendo como pendiente y
 * al cancelarla otra vez no había nada por qué preguntar.
 *
 * Sólo vuelven esas: lo que se quitó editando la cita, concluyendo el
 * tratamiento o cambiando de paquete sigue fuera. Si una no puede volver (el
 * paquete se cambió después de cancelar o ya no tiene ese número), no se
 * reactiva nada: hay que crear una cita nueva. Lo demás (tratamiento concluido,
 * número agendado en otra cita) lo comprueba después assertStatusChangeAllowed
 * sobre las sesiones ya devueltas, dentro de la misma transacción.
 *
 * Llamar con la cita ya bloqueada (lockAppointment).
 */
export async function restoreCancelledSessions(tx: Prisma.TransactionClient, appointmentId: string): Promise<number> {
  const removed = await tx.session.findMany({
    where: { appointmentId, deleteReason: APPOINTMENT_CANCELLED_REASON, deletedAt: { not: null } },
    select: { id: true, serviceInstanceId: true, sessionNumber: true, deletedAt: true },
    orderBy: [{ deletedAt: 'desc' }, { id: 'asc' }],
  });
  if (removed.length === 0) return 0;
  // Sólo las de la última cancelación (todas llevan la misma hora de baja). Una
  // cita reactivada vacía antes de este arreglo, editada y cancelada otra vez,
  // tiene bajas viejas de tratamientos que ya no eran suyos al cancelarse.
  const lastCancelledAt = removed[0].deletedAt!.getTime();
  const lastBatch = removed.filter((s) => s.deletedAt!.getTime() === lastCancelledAt);

  const live = await tx.session.findMany({
    where: { appointmentId, deletedAt: null },
    select: { serviceInstanceId: true, sessionNumber: true },
  });
  const key = (s: { serviceInstanceId: string; sessionNumber: number | null }) => `${s.serviceInstanceId}:${s.sessionNumber}`;
  const taken = new Set(live.map(key));
  const toRestore = lastBatch.filter((session) => {
    if (taken.has(key(session))) return false;
    taken.add(key(session));
    return true;
  });
  if (toRestore.length === 0) return 0;

  const serviceInstanceIds = [...new Set(toRestore.map((s) => s.serviceInstanceId))];
  // Reactivar no toca órdenes de pago: basta el bloqueo del paquete (bloquear la
  // orden exigiría UPDATE sobre ella a roles que sólo reactivan citas).
  await lockPackagesForScheduling(tx, serviceInstanceIds);
  const schedules = await loadPackageSchedules(tx, serviceInstanceIds);
  const changes = await tx.serviceInstanceAdjustment.groupBy({
    by: ['serviceInstanceId'],
    where: { serviceInstanceId: { in: serviceInstanceIds }, kind: 'package_change' },
    _max: { createdAt: true },
  });
  const lastChange = new Map(changes.map((row) => [row.serviceInstanceId, row._max.createdAt]));

  for (const session of toRestore) {
    const schedule = schedules.get(session.serviceInstanceId);
    const label = schedule?.label ?? 'el tratamiento';
    const changedAt = lastChange.get(session.serviceInstanceId);
    if (changedAt && session.deletedAt && changedAt.getTime() > session.deletedAt.getTime()) {
      throw new AppError(
        `«${label}» cambió de paquete después de cancelar esta cita. Cree una cita nueva en lugar de reactivar esta`,
        409,
      );
    }
    // Sesiones viejas sin número vuelven igual (tampoco se comprueban al reactivar).
    const n = session.sessionNumber;
    if (!schedule || (n !== null && (n < 1 || n > schedule.totalSessions))) {
      throw new AppError(
        `La sesión ${n} de «${label}» ya no existe en su paquete. Cree una cita nueva en lugar de reactivar esta`,
        409,
      );
    }
  }

  await tx.session.updateMany({
    where: { id: { in: toRestore.map((s) => s.id) } },
    data: { deletedAt: null, deletedById: null, deleteReason: null },
  });
  return toRestore.length;
}

/** Sesiones realizadas (de citas atendidas) de cada paquete vendido. Los que no tienen no aparecen. */
export async function countAttendedSessions(
  db: Pick<Prisma.TransactionClient, 'session'>,
  serviceInstanceIds: readonly string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (serviceInstanceIds.length === 0) return result;
  const rows = await db.session.groupBy({
    by: ['serviceInstanceId'],
    where: {
      serviceInstanceId: { in: [...new Set(serviceInstanceIds)] },
      deletedAt: null,
      appointment: { status: 'attended' },
    },
    _count: { _all: true },
  });
  for (const row of rows) {
    result.set(row.serviceInstanceId, row._count._all);
  }
  return result;
}

/** Añade `attendedSessions` (calculado) a una lista de paquetes vendidos. */
export async function withAttendedSessions<T extends { id: string }>(
  db: Pick<Prisma.TransactionClient, 'session'>,
  serviceInstances: readonly T[],
): Promise<(T & { attendedSessions: number })[]> {
  const attended = await countAttendedSessions(db, serviceInstances.map((si) => si.id));
  return serviceInstances.map((si) => ({ ...si, attendedSessions: attended.get(si.id) ?? 0 }));
}
