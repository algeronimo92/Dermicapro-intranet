import { orderFigures } from './paymentOrderBalance';

/**
 * Cuánto de lo pagado le toca a cada tratamiento.
 *
 * Los pagos son de la orden de pago, no de un tratamiento: una orden puede
 * cubrir varios. Para mostrar «pagado» y «pendiente» de un tratamiento (por
 * ejemplo, en el detalle de la cita) lo pagado neto de su orden se reparte
 * entre sus tratamientos en el orden en que se vendieron, sin pasar del precio
 * de cada uno. Así la suma de lo repartido nunca supera lo pagado de la orden
 * ni lo pendiente sale negativo. Es sólo para mostrar: la deuda real es la de
 * la orden.
 */

interface PaymentOrderLike {
  id?: string;
  totalAmount?: number | string | null;
  payments?: Array<{ amountPaid: number | string; paymentType?: string | null; voidedAt?: string | null }> | null;
  totalPaid?: number;
  balance?: number;
  refundedNet?: number;
}

export interface PackageWithOrder {
  id: string;
  finalPrice?: number | string | null;
  createdAt?: string | null;
  paymentOrder?: PaymentOrderLike | null;
}

const cents = (value: number | string | null | undefined): number => Math.round((Number(value) || 0) * 100);

export function allocatePaidByPackage(packages: readonly PackageWithOrder[]): Map<string, number> {
  const paid = new Map<string, number>();
  const byOrder = new Map<string, PackageWithOrder[]>();
  for (const pkg of packages) {
    paid.set(pkg.id, 0);
    const orderId = pkg.paymentOrder?.id;
    if (!orderId) continue; // sin orden de pago no hay nada pagado
    const group = byOrder.get(orderId);
    if (group) group.push(pkg);
    else byOrder.set(orderId, [pkg]);
  }
  for (const group of byOrder.values()) {
    let remaining = Math.max(0, cents(orderFigures(group[0].paymentOrder).totalPaid));
    const bySaleDate = [...group].sort(
      (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id),
    );
    for (const pkg of bySaleDate) {
      const share = Math.min(Math.max(0, cents(pkg.finalPrice)), remaining);
      paid.set(pkg.id, share / 100);
      remaining -= share;
    }
  }
  return paid;
}
