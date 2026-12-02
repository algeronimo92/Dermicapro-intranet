import { Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { getRefundedNetByOrder, ORDER_PAYMENTS } from './paymentOrderBalance.service';

type Db = Pick<
  Prisma.TransactionClient,
  'payment' | 'serviceInstanceAdjustment' | 'serviceInstance' | 'session'
>;

/**
 * Cuándo se libera una comisión: el paciente vino a su cita (atendida) y pagó
 * al menos una parte del tratamiento. Hasta entonces existe, pero
 * administración no la puede aprobar ni, por tanto, pagar.
 *
 * "Pagó una parte" se mide como en toda la aplicación: lo pagado neto de la
 * orden de pago (pagos de orden no anulados menos lo devuelto a saldo),
 * repartido entre sus tratamientos en el orden en que se vendieron y sin pasar
 * del precio de cada uno (mismo reparto que utils/packagePayments.ts en el
 * frontend). Un abono de saldo o una reserva todavía no es pago del tratamiento.
 */
export interface CommissionRelease {
  /** Se puede aprobar. */
  releasable: boolean;
  /** Lo que falta para liberarla; null si ya se puede. */
  waitingFor: 'attendance' | 'payment' | null;
  /** Lo pagado del tratamiento (o de lo hecho en la cita, si la comisión no es de un tratamiento). */
  paid: number;
}

export interface ReleasableCommission {
  id: string;
  appointmentId: string;
  serviceInstanceId: string | null;
  appointment: { status: string } | null;
}

const cents = (value: Prisma.Decimal | number) => Math.round(Number(value) * 100);

interface PackageRow {
  id: string;
  finalPrice: Prisma.Decimal;
  createdAt: Date;
  paymentOrderId: string | null;
}

/** Lo pagado de cada tratamiento, en céntimos (reparto por orden de venta). */
async function paidCentsByPackage(db: Db, packages: readonly PackageRow[]): Promise<Map<string, number>> {
  const paid = new Map<string, number>(packages.map((pkg) => [pkg.id, 0]));
  const orderIds = [...new Set(packages.map((pkg) => pkg.paymentOrderId).filter((id): id is string => id !== null))];
  if (orderIds.length === 0) return paid;

  // Todos los tratamientos de esas órdenes, no sólo los consultados: el reparto
  // depende de los que se vendieron antes.
  const [siblings, sums, refunded] = await Promise.all([
    db.serviceInstance.findMany({
      where: { paymentOrderId: { in: orderIds } },
      select: { id: true, finalPrice: true, createdAt: true, paymentOrderId: true },
    }),
    db.payment.groupBy({
      by: ['paymentOrderId'],
      where: { paymentOrderId: { in: orderIds }, ...ORDER_PAYMENTS },
      _sum: { amountPaid: true },
    }),
    getRefundedNetByOrder(db, orderIds),
  ]);

  const paidNetByOrder = new Map<string, number>();
  for (const row of sums) {
    if (!row.paymentOrderId) continue;
    const net = cents(row._sum.amountPaid ?? 0) - cents(refunded.get(row.paymentOrderId) ?? 0);
    paidNetByOrder.set(row.paymentOrderId, Math.max(0, net));
  }

  const byOrder = new Map<string, PackageRow[]>();
  for (const pkg of siblings) {
    const group = byOrder.get(pkg.paymentOrderId!) ?? [];
    group.push(pkg);
    byOrder.set(pkg.paymentOrderId!, group);
  }
  for (const [orderId, group] of byOrder) {
    let remaining = paidNetByOrder.get(orderId) ?? 0;
    group.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    for (const pkg of group) {
      const share = Math.min(Math.max(0, cents(pkg.finalPrice)), remaining);
      remaining -= share;
      if (paid.has(pkg.id)) paid.set(pkg.id, share);
    }
  }
  return paid;
}

/**
 * Estado de liberación de cada comisión. La que es de un tratamiento mira ese
 * tratamiento; la del servicio de interés que no se hizo (sin tratamiento)
 * mira lo que se vendió en cabina en su cita (lo que lo reemplazó). Un tratamiento gratuito no tiene nada que
 * pagar: basta la asistencia.
 */
export async function getCommissionReleases(
  db: Db,
  commissions: readonly ReleasableCommission[],
): Promise<Map<string, CommissionRelease>> {
  const withoutPackage = commissions.filter((c) => c.serviceInstanceId === null);
  const sessions = withoutPackage.length > 0
    ? await db.session.findMany({
        where: { appointmentId: { in: [...new Set(withoutPackage.map((c) => c.appointmentId))] }, deletedAt: null },
        select: { appointmentId: true, serviceInstanceId: true, serviceInstance: { select: { saleOrigin: true } } },
      })
    : [];
  const packagesOfAppointment = new Map<string, string[]>();
  for (const session of sessions) {
    // Lo que reemplazó al servicio de interés es lo vendido en cabina.
    if (session.serviceInstance.saleOrigin !== 'upsell') continue;
    const list = packagesOfAppointment.get(session.appointmentId) ?? [];
    list.push(session.serviceInstanceId);
    packagesOfAppointment.set(session.appointmentId, list);
  }

  const packageIds = [...new Set([
    ...commissions.map((c) => c.serviceInstanceId).filter((id): id is string => id !== null),
    ...sessions.map((s) => s.serviceInstanceId),
  ])];
  const packages = packageIds.length > 0
    ? await db.serviceInstance.findMany({
        where: { id: { in: packageIds } },
        select: { id: true, finalPrice: true, createdAt: true, paymentOrderId: true },
      })
    : [];
  const priceCents = new Map(packages.map((pkg) => [pkg.id, cents(pkg.finalPrice)]));
  const paid = await paidCentsByPackage(db, packages);

  const releases = new Map<string, CommissionRelease>();
  for (const commission of commissions) {
    const ids = commission.serviceInstanceId !== null
      ? [commission.serviceInstanceId]
      : packagesOfAppointment.get(commission.appointmentId) ?? [];
    const paidCents = ids.reduce((sum, id) => sum + (paid.get(id) ?? 0), 0);
    const nothingToPay = ids.length > 0 && ids.every((id) => (priceCents.get(id) ?? 0) === 0);
    const attended = commission.appointment?.status === 'attended';
    const paidSomething = paidCents > 0 || nothingToPay;
    releases.set(commission.id, {
      releasable: attended && paidSomething,
      waitingFor: !attended ? 'attendance' : !paidSomething ? 'payment' : null,
      paid: paidCents / 100,
    });
  }
  return releases;
}

/** Rechaza la aprobación de una comisión que todavía no se libera. */
export function assertReleasable(release: CommissionRelease | undefined): void {
  if (!release || release.waitingFor === 'attendance') {
    throw new AppError('No se puede aprobar la comisión: la cita no ha sido atendida', 400);
  }
  if (release.waitingFor === 'payment') {
    throw new AppError(
      'No se puede aprobar la comisión todavía: el paciente aún no ha pagado nada de este tratamiento',
      409,
    );
  }
}
