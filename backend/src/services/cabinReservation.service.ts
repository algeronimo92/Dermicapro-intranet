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
 * mismas citas: dos paquetes nuevos en una cita necesitan dos separaciones.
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

  const [paid, sharing] = await Promise.all([
    tx.payment.aggregate({
      where: { appointmentId: { in: appointmentIds }, paymentType: 'reservation', voidedAt: null },
      _sum: { amountPaid: true },
    }),
    // Los demás paquetes de esas citas que también necesitan su separación:
    // agendados al separar por alguien que no es vendedor.
    tx.serviceInstance.findMany({
      where: {
        saleOrigin: BOOKING,
        appointmentServices: { some: { appointmentId: { in: appointmentIds }, sessionNumber: 1 } },
        createdBy: { NOT: { role: { name: 'sales' } } },
      },
      select: { id: true },
    }),
  ]);

  const packages = new Set(sharing.map((pkg) => pkg.id)).add(serviceInstanceId).size;
  return Number(paid._sum.amountPaid ?? 0) >= CABIN_MIN_RESERVATION * packages;
}
