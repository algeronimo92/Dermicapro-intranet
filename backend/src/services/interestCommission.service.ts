import { Commission, Prisma } from '@prisma/client';
import {
  BINDING_COMMISSIONS,
  calculateCommissionAmount,
  resolveEffectiveCommission,
} from './commission.service';
import { SALE_ORIGIN } from './appointmentInterest.service';

type Tx = Prisma.TransactionClient;

/** Lo que hace falta de cada tratamiento de la cita que se atiende. */
export interface AttendedPackage {
  id: string;
  saleOrigin?: string | null;
  service: { name: string };
}

/**
 * Comisión de quien separó la cita por un servicio de interés que no se hizo.
 *
 * La vendedora separa la cita por HIFU; en cabina el paciente termina con un
 * bioestimulador. El paquete de HIFU se eliminó al cambiarlo, así que su
 * comisión ya no puede nacer por el camino de siempre (primera sesión
 * atendida). Nace aquí, al atender la cita:
 *  - una por cada servicio de interés cuyo paquete ya no existe,
 *  - sólo si en la cita hay una venta en cabina (hubo un cambio; si el paciente
 *    simplemente no quiso el servicio, no hay nada que comisionar),
 *  - para quien lo vendió al separar, con la comisión de ese paquete del
 *    catálogo sobre el precio con que se separó.
 *
 * La venta en cabina no genera comisión sola: se registra a mano
 * (services/manualCommission.service.ts).
 *
 * El llamador tiene la cita bloqueada (lockAppointment): dos «Atender» a la
 * vez no crean dos. El índice único commissions_one_live_per_interest es la red.
 */
export async function ensureInterestCommissions(
  tx: Tx,
  appointmentId: string,
  attendedPackages: readonly AttendedPackage[],
): Promise<Commission[]> {
  const soldInCabin = attendedPackages.filter((pkg) => pkg.saleOrigin === SALE_ORIGIN.UPSELL);
  if (soldInCabin.length === 0) return [];

  const unperformed = await tx.appointmentInterest.findMany({
    where: {
      appointmentId,
      // El servicio de interés no se hizo: su paquete se eliminó al cambiarlo,
      // o sigue existiendo pero quedó fuera de esta cita sin nada en marcha
      // (ni comisión ni sesión agendada o hecha en otra cita; la sesión de una
      // cita a la que no asistió no cuenta). Si conserva una sesión agendada,
      // cobrará por su camino normal cuando se atienda.
      OR: [
        { serviceInstanceId: null },
        {
          serviceInstanceId: { notIn: attendedPackages.map((pkg) => pkg.id) },
          serviceInstance: {
            commissions: { none: BINDING_COMMISSIONS },
            appointmentServices: {
              none: {
                deletedAt: null,
                appointment: { status: { in: ['reserved', 'in_progress', 'attended'] } },
              },
            },
          },
        },
      ],
      // Y esta fila aún no tiene la suya.
      AND: [{
      commissions: { none: BINDING_COMMISSIONS },
      }],
    },
    include: {
      service: {
        select: { name: true, commissionType: true, commissionRate: true, commissionFixedAmount: true },
      },
      servicePackage: {
        select: { commissionType: true, commissionRate: true, commissionFixedAmount: true },
      },
    },
    orderBy: { createdAt: 'asc' },
  });
  if (unperformed.length === 0) return [];

  const done = [...new Set(soldInCabin.map((pkg) => pkg.service.name))].join(', ');
  const created: Commission[] = [];
  for (const interest of unperformed) {
    const effective = resolveEffectiveCommission(interest.service, interest.servicePackage);
    const { commissionRate, commissionAmount } = calculateCommissionAmount(interest.price, effective);
    created.push(await tx.commission.create({
      data: {
        salesPersonId: interest.sellerId,
        appointmentId,
        appointmentInterestId: interest.id,
        serviceId: interest.serviceId,
        servicePackageId: interest.servicePackageId,
        commissionRate,
        baseAmount: interest.price,
        commissionAmount,
        status: 'pending',
        notes: `Vino por ${interest.service.name}; en cabina se cambió por ${done}`,
      },
    }));
  }
  return created;
}
