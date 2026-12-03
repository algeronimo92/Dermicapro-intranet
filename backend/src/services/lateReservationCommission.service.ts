import { Commission, Prisma } from '@prisma/client';
import { ensurePackageCommission, lockPackageCommissions } from './commission.service';

type Tx = Prisma.TransactionClient;

/**
 * La separación llegó tarde: se registró cuando el paciente ya se había hecho
 * la primera sesión.
 *
 * Al personal de cabina, lo que agenda sólo le comisiona con la separación
 * pagada (cabinReservation.service.ts), y la comisión nace al atender. Si en ese
 * momento el adelanto todavía no estaba registrado, no nació nada; al
 * registrarlo después, nace aquí, con la cita en que el paciente se atendió.
 *
 * Mira los paquetes que se agendaron en `appointmentId` (su primera sesión está
 * en esa cita, o lo estuvo y se reagendó) y, para los que ya tienen una sesión
 * atendida, pide su comisión por el camino de siempre: no duplica (una por
 * paquete) y vuelve a comprobar el cuadro, el mínimo y todo lo demás. A los
 * vendedores no les cambia nada: la suya ya nació al atender.
 *
 * Se llama dentro de la transacción que registra el adelanto, después de crear
 * el pago.
 */
export async function ensureCommissionsAfterReservation(tx: Tx, appointmentId: string): Promise<Commission[]> {
  const booked = await tx.session.findMany({
    where: { appointmentId, sessionNumber: 1 },
    select: { serviceInstanceId: true },
  });
  const packageIds = [...new Set(booked.map((session) => session.serviceInstanceId))].sort();
  if (packageIds.length === 0) return [];

  await lockPackageCommissions(tx, packageIds);

  const created: Commission[] = [];
  for (const packageId of packageIds) {
    const firstAttended = await tx.session.findFirst({
      where: { serviceInstanceId: packageId, deletedAt: null, appointment: { status: 'attended' } },
      orderBy: [{ appointment: { attendedAt: 'asc' } }, { appointment: { scheduledDate: 'asc' } }],
      select: { appointmentId: true },
    });
    // Todavía no vino: la comisión nacerá cuando se atienda.
    if (!firstAttended) continue;

    const serviceInstance = await tx.serviceInstance.findUnique({
      where: { id: packageId },
      include: { service: true, servicePackage: true },
    });
    if (!serviceInstance) continue;

    const commission = await ensurePackageCommission(tx, serviceInstance, firstAttended.appointmentId);
    if (commission) created.push(commission);
  }

  if (created.length > 0) {
    console.log(JSON.stringify({
      event: 'commission_created_after_reservation',
      appointment_id: appointmentId,
      commission_ids: created.map((commission) => commission.id),
    }));
  }
  return created;
}
