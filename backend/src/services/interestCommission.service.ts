import { Commission, Prisma } from '@prisma/client';
import {
  BINDING_COMMISSIONS,
  calculateCommissionAmount,
  commissionSchemeFor,
  commissionSettingsOf,
  resolveEffectiveCommission,
  sellerRoleName,
} from './commission.service';
import { SALE_ORIGIN } from './appointmentInterest.service';

type Tx = Prisma.TransactionClient;

/** Lo que hace falta de cada tratamiento de la cita que se atiende. */
export interface AttendedPackage {
  id: string;
  saleOrigin?: string | null;
  createdAt?: Date;
  service: { name: string };
}

const UNPERFORMED_INCLUDE = {
  service: { select: { name: true } },
  servicePackage: true,
  // ¿Esta fila ya tiene su comisión?
  commissions: { where: BINDING_COMMISSIONS, select: { id: true } },
} satisfies Prisma.AppointmentInterestInclude;

export type UnperformedInterest = Prisma.AppointmentInterestGetPayload<{ include: typeof UNPERFORMED_INCLUDE }>;

/**
 * Los servicios de interés de la cita que no se hicieron porque en cabina se
 * cambiaron por otra cosa. Vacío si en la cita no hay una venta en cabina: sin
 * ella no hubo cambio (el paciente simplemente no quiso el servicio).
 */
export async function findUnperformedInterests(
  tx: Tx,
  appointmentId: string,
  attendedPackages: readonly AttendedPackage[],
): Promise<UnperformedInterest[]> {
  if (!attendedPackages.some((pkg) => pkg.saleOrigin === SALE_ORIGIN.UPSELL)) return [];

  return tx.appointmentInterest.findMany({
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
    },
    include: UNPERFORMED_INCLUDE,
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * De lo vendido en cabina, qué ocupó el lugar de un servicio de interés que no
 * se hizo (un «cambio») y qué fue una venta más. Por cada servicio de interés
 * sin hacer, un paquete de cabina cuenta como cambio, en el orden en que se
 * agregaron; el resto son ventas. Al personal de cabina el cambio se le paga
 * con su cuadro «por cambio» (quien separó la cita también comisiona) y la
 * venta con el de «por venta».
 */
export function cabinChangePackageIds(
  attendedPackages: readonly AttendedPackage[],
  unperformedInterests: number,
): Set<string> {
  const soldInCabin = attendedPackages
    .filter((pkg) => pkg.saleOrigin === SALE_ORIGIN.UPSELL)
    .sort((a, b) =>
      (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) || a.id.localeCompare(b.id));
  return new Set(soldInCabin.slice(0, unperformedInterests).map((pkg) => pkg.id));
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
 *  - para quien lo vendió al separar, con el cuadro de ese paquete del catálogo
 *    que le toca por su rol (vendedores; personal de cabina, «por venta»),
 *    sobre el precio con que se separó.
 *
 * Lo vendido en cabina comisiona aparte, a quien lo vendió
 * (ensurePackageCommission con `replacedInterest`).
 *
 * El llamador tiene la cita bloqueada (lockAppointment): dos «Atender» a la
 * vez no crean dos. El índice único commissions_one_live_per_interest es la red.
 */
export async function ensureInterestCommissions(
  tx: Tx,
  appointmentId: string,
  attendedPackages: readonly AttendedPackage[],
  unperformedInterests?: readonly UnperformedInterest[],
): Promise<Commission[]> {
  const unperformed = (unperformedInterests ?? await findUnperformedInterests(tx, appointmentId, attendedPackages))
    // Y esta fila aún no tiene la suya.
    .filter((interest) => interest.commissions.length === 0);
  if (unperformed.length === 0) return [];

  const soldInCabin = attendedPackages.filter((pkg) => pkg.saleOrigin === SALE_ORIGIN.UPSELL);
  const done = [...new Set(soldInCabin.map((pkg) => pkg.service.name))].join(', ');
  const created: Commission[] = [];
  for (const interest of unperformed) {
    const scheme = commissionSchemeFor(await sellerRoleName(tx, interest.sellerId), false);
    const effective = resolveEffectiveCommission(commissionSettingsOf(interest.servicePackage, scheme));
    const { commissionRate, commissionAmount } = calculateCommissionAmount(interest.price, effective);
    // Igual que en ensurePackageCommission: un cuadro de cabina en 0 no deja fila.
    if (scheme !== 'sales' && !(commissionAmount > 0)) continue;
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
        scheme,
        status: 'pending',
        notes: `Vino por ${interest.service.name}; en cabina se cambió por ${done}`,
      },
    }));
  }
  return created;
}
