import { Commission, Prisma } from '@prisma/client';
import { ensurePackageCommission, lockPackageCommissions, SYSTEM_CANCEL_REASON } from './commission.service';
import { appointmentHasCabinReservation, hasCabinReservation } from './cabinReservation.service';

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
    // Sólo lo que esperaba una separación: lo que cabina agendó al separar la
    // cita. Lo vendido el mismo día (upsell) y la golden offer no dependen del
    // adelanto de la cita: lo suyo se decidió al atender (un cambio no paga, y
    // volver a preguntarlo aquí, sin el servicio de interés, lo haría pasar por venta).
    if (serviceInstance.saleOrigin !== 'booking' || serviceInstance.goldenOfferSaleId) continue;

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

const CABIN_SCHEMES = ['cabin_change', 'cabin_sale'];

/**
 * Se anuló una separación: las comisiones de cabina que dependían de ella y
 * siguen pendientes se cancelan («un adelanto anulado no cuenta»).
 *
 *  - Separación de una golden offer: la comisión de quien la vendió.
 *  - Reserva de una cita: la de cada paquete que cabina agendó ahí y la del
 *    servicio de interés de alguien de cabina, si con lo que queda pagado ya no
 *    alcanza el mínimo.
 *
 * Una comisión ya aprobada o pagada no se toca (administración la revisó); se
 * deja constancia en el registro. La cancelada puede volver a nacer si después
 * se registra un adelanto válido (ensureCommissionsAfterReservation).
 *
 * Se llama dentro de la transacción que anula el pago, después de anularlo.
 */
export async function cancelCommissionsOfVoidedReservation(
  tx: Tx,
  payment: { id: string; appointmentId: string | null; paymentType: string },
): Promise<number> {
  const toCancel: string[] = [];
  const kept: string[] = [];
  const sort = (commission: { id: string; status: string }) =>
    (commission.status === 'pending' ? toCancel : kept).push(commission.id);

  const sale = await tx.goldenOfferSale.findUnique({
    where: { reservationPaymentId: payment.id },
    select: { serviceInstances: { select: { id: true } } },
  });
  if (sale) {
    const packageIds = sale.serviceInstances.map((pkg) => pkg.id).sort();
    await lockPackageCommissions(tx, packageIds);
    const commissions = await tx.commission.findMany({
      where: { serviceInstanceId: { in: packageIds }, origin: 'automatic', status: { in: ['pending', 'approved', 'paid'] } },
      select: { id: true, status: true },
    });
    commissions.forEach(sort);
  }

  if (payment.paymentType === 'reservation' && payment.appointmentId) {
    const booked = await tx.session.findMany({
      where: { appointmentId: payment.appointmentId, sessionNumber: 1 },
      select: { serviceInstanceId: true },
    });
    const packageIds = [...new Set(booked.map((session) => session.serviceInstanceId))].sort();
    await lockPackageCommissions(tx, packageIds);
    const commissions = await tx.commission.findMany({
      where: {
        origin: 'automatic', scheme: { in: CABIN_SCHEMES }, status: { in: ['pending', 'approved', 'paid'] },
        serviceInstanceId: { in: packageIds },
        serviceInstance: { saleOrigin: 'booking', goldenOfferSaleId: null },
      },
      select: { id: true, status: true, serviceInstanceId: true },
    });
    for (const commission of commissions) {
      if (!(await hasCabinReservation(tx, commission.serviceInstanceId!))) sort(commission);
    }
    // El servicio de interés de alguien de cabina que se cambió en esta cita.
    if (!(await appointmentHasCabinReservation(tx, payment.appointmentId))) {
      const interest = await tx.commission.findMany({
        where: {
          origin: 'automatic', scheme: { in: CABIN_SCHEMES }, status: { in: ['pending', 'approved', 'paid'] },
          appointmentInterest: { appointmentId: payment.appointmentId },
        },
        select: { id: true, status: true },
      });
      interest.forEach(sort);
    }
  }

  if (toCancel.length > 0) {
    await tx.commission.updateMany({
      where: { id: { in: toCancel }, status: 'pending' },
      data: { status: 'cancelled', systemCancelReason: SYSTEM_CANCEL_REASON.RESERVATION_VOIDED },
    });
  }
  if (toCancel.length > 0 || kept.length > 0) {
    console.log(JSON.stringify({
      event: 'commissions_after_reservation_voided',
      payment_id: payment.id,
      cancelled: toCancel,
      // Ya aprobadas o pagadas: administración debe revisarlas a mano.
      kept_approved_or_paid: kept,
    }));
  }
  return toCancel.length;
}
