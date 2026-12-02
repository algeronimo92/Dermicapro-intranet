import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Servicio de interés de una cita: los tratamientos con los que se separó.
 *
 * La cita se separa por un servicio (HIFU) y en cabina puede terminar
 * haciéndose otro (un bioestimulador). Sin esta tabla, al editar la cita el
 * paquete de HIFU se elimina y no queda rastro de por qué vino el paciente ni
 * de quién lo trajo. De ese rastro salen dos cosas:
 *  - la cita y la comisión muestran «vino por» y «se hizo»;
 *  - quien separó la cita cobra su comisión por el servicio de interés aunque
 *    se haya cambiado por otro (services/interestCommission.service.ts).
 */

/** De dónde salió un paquete vendido (service_instances.sale_origin). */
export const SALE_ORIGIN = {
  /** Lo vendió quien separó la cita: comisión automática al atender la primera sesión. */
  BOOKING: 'booking',
  /** Lo agregó el personal de cabina a una cita ajena: comisión manual, con aprobación. */
  UPSELL: 'upsell',
} as const;

export type SaleOrigin = (typeof SALE_ORIGIN)[keyof typeof SALE_ORIGIN];

/**
 * ¿Quien edita la cita está corrigiendo lo que se separó, o es un cambio en cabina?
 *
 * Es una corrección de la separación si la hace quien separó la cita, o
 * administración mientras la cita sigue agendada. Cualquier otro cambio (el
 * personal de cabina, o administración con el paciente ya en atención) es un
 * cambio en cabina: el servicio de interés no se toca y lo que se agregue es
 * una venta en cabina.
 */
export function isBookingEdit(input: {
  editorId: string;
  editorIsAdmin: boolean;
  appointmentCreatedById: string;
  appointmentStatus: string;
}): boolean {
  if (input.editorId === input.appointmentCreatedById) return true;
  return input.editorIsAdmin && input.appointmentStatus === 'reserved';
}

/**
 * Anota como servicio de interés de la cita los paquetes dados (los que tiene
 * al separarse, o los que agrega una corrección). El que ya estaba anotado no
 * se repite. Precio y vendedor se copian del paquete en este momento.
 */
export async function addAppointmentInterests(
  tx: Tx,
  appointmentId: string,
  serviceInstanceIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(serviceInstanceIds)];
  if (ids.length === 0) return;

  const already = await tx.appointmentInterest.findMany({
    where: { appointmentId, serviceInstanceId: { in: ids } },
    select: { serviceInstanceId: true },
  });
  const known = new Set(already.map((row) => row.serviceInstanceId));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length === 0) return;

  const packages = await tx.serviceInstance.findMany({
    where: { id: { in: missing } },
    select: { id: true, serviceId: true, servicePackageId: true, finalPrice: true, createdById: true },
  });
  if (packages.length === 0) return;

  await tx.appointmentInterest.createMany({
    data: packages.map((pkg) => ({
      appointmentId,
      serviceId: pkg.serviceId,
      servicePackageId: pkg.servicePackageId,
      serviceInstanceId: pkg.id,
      price: pkg.finalPrice,
      sellerId: pkg.createdById,
    })),
  });
}

/**
 * Quien separó la cita corrige lo que separó: esos tratamientos dejan de ser el
 * servicio de interés. Hay que llamarlo ANTES de eliminar el paquete: después
 * la fila ya no apunta a él.
 */
export async function removeAppointmentInterests(
  tx: Tx,
  appointmentId: string,
  serviceInstanceIds: readonly string[],
): Promise<void> {
  if (serviceInstanceIds.length === 0) return;
  await tx.appointmentInterest.deleteMany({
    where: { appointmentId, serviceInstanceId: { in: [...serviceInstanceIds] } },
  });
}

/** Lo que las pantallas necesitan del servicio de interés de una cita. */
export const APPOINTMENT_INTERESTS_INCLUDE = {
  orderBy: { createdAt: 'asc' as const },
  select: {
    id: true,
    serviceInstanceId: true,
    price: true,
    source: true,
    service: { select: { id: true, name: true } },
    servicePackage: { select: { id: true, label: true, sessions: true } },
    seller: { select: { id: true, firstName: true, lastName: true } },
  },
} satisfies Prisma.Appointment$interestsArgs;
