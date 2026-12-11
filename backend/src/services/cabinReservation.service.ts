import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Separación (adelanto) mínima, en soles, por cada paquete que el personal de
 * cabina agenda. Sin ella ese paquete no le genera comisión (regla del dueño,
 * 2026-12-02). Es por paquete: un x3 paga una sola separación.
 */
export const CABIN_MIN_RESERVATION = 30;

/** Vendido al separar la cita (no agregado después en cabina). */
const BOOKING = 'booking';

/**
 * ¿El paquete que agendó el personal de cabina tiene su separación pagada?
 *
 * La separación se registra en la cita (pago de tipo `reservation`), no en el
 * paquete, así que se mira en las citas en que se agendó el paquete: las de su
 * primera sesión. Si el paciente faltó y se reagendó hay dos (la sesión de la
 * cita vieja sigue ahí o quedó eliminada: cuentan las dos). Los pagos anulados
 * no cuentan. Las sesiones siguientes de un x3 no piden otra separación.
 *
 * Lo pagado debe alcanzar para todos los paquetes que cabina agendó en esas
 * mismas citas y que también le comisionan: dos paquetes nuevos en una cita
 * necesitan dos separaciones.
 *
 * No aplica a lo que cabina vende el mismo día de la atención (`upsell`) ni a
 * los vendedores: quien llama decide cuándo preguntar.
 */
export async function hasCabinReservation(tx: Tx, serviceInstanceId: string): Promise<boolean> {
  // Las citas en que se agendó el paquete: las de su primera sesión.
  const ownSessions = await tx.session.findMany({
    where: { serviceInstanceId, sessionNumber: 1 },
    select: { appointmentId: true },
  });
  const appointmentIds = [...new Set(ownSessions.map((session) => session.appointmentId))];
  if (appointmentIds.length === 0) return false;

  const paid = await tx.payment.aggregate({
    where: { appointmentId: { in: appointmentIds }, paymentType: 'reservation', voidedAt: null },
    _sum: { amountPaid: true },
  });
  // Los demás paquetes que comparten esa separación: los que cabina agendó en
  // esas mismas citas y también le comisionarían.
  //  - Sólo sesiones vivas: un tratamiento quitado de la cita ya no cuenta.
  //  - Sólo paquetes cuyo cuadro «por venta» paga algo: uno gratuito o sin
  //    comisión (un «Control») no pide separación.
  //  - Sólo los que se agendaron por primera vez aquí: uno que viene
  //    reagendado de otra cita trae su separación de allá.
  const candidates = await tx.serviceInstance.findMany({
    where: {
      id: { not: serviceInstanceId },
      saleOrigin: BOOKING,
      goldenOfferSaleId: null,
      appointmentServices: { some: { appointmentId: { in: appointmentIds }, sessionNumber: 1, deletedAt: null } },
      createdBy: { NOT: { role: { name: 'sales' } } },
      servicePackage: {
        OR: [{ cabinSaleCommissionFixedAmount: { gt: 0 } }, { cabinSaleCommissionRate: { gt: 0 } }],
      },
    },
    select: {
      id: true,
      appointmentServices: {
        where: { sessionNumber: 1 },
        select: { appointmentId: true, appointment: { select: { createdAt: true } } },
      },
    },
  });
  const bookedHere = new Set(appointmentIds);
  const sharing = candidates.filter((pkg) => {
    const [first] = [...pkg.appointmentServices].sort(
      (a, b) => a.appointment.createdAt.getTime() - b.appointment.createdAt.getTime() || a.appointmentId.localeCompare(b.appointmentId),
    );
    return first !== undefined && bookedHere.has(first.appointmentId);
  });

  return Number(paid._sum.amountPaid ?? 0) >= CABIN_MIN_RESERVATION * (sharing.length + 1);
}

/**
 * ¿La cita se separó con el adelanto mínimo? Para el servicio de interés de
 * alguien de cabina cuyo paquete ya no existe (se cambió en cabina): no hay
 * paquete que mirar, así que se mira la cita en que se separó.
 */
export async function appointmentHasCabinReservation(tx: Tx, appointmentId: string): Promise<boolean> {
  const paid = await tx.payment.aggregate({
    where: { appointmentId, paymentType: 'reservation', voidedAt: null },
    _sum: { amountPaid: true },
  });
  return Number(paid._sum.amountPaid ?? 0) >= CABIN_MIN_RESERVATION;
}
