import prisma from '../../config/database';

const DAY_MS = 24 * 60 * 60 * 1000;
export const USAGE_DAYS = 7;
export const USAGE_AVERAGE_WEEKS = 4;

export interface ProductUsage {
  /** Unidades que salieron en los últimos 7 días. */
  last7Days: number;
  /** Promedio semanal de las últimas 4 semanas (un decimal). */
  weeklyAverage: number;
}

export interface UsageReport {
  /** Sólo productos con consumo; el resto es 0. */
  byProduct: Record<string, ProductUsage>;
  /** Conteos registrados en los últimos 7 días: sin conteos no hay dato de consumo. */
  countsLast7Days: number;
}

/**
 * Qué tan rápido se gasta cada producto.
 *
 * El inventario no registra ventas ni consumos: lo que se gastó se conoce por
 * la diferencia entre conteos (el "Ajuste por conteo"). El consumo de un
 * periodo es lo que los conteos encontraron de menos, descontando lo que
 * encontraron de más (correcciones). Compras y devoluciones al proveedor no
 * son consumo. Las salidas antiguas (venta, uso interno, merma) también cuentan.
 */
export async function getUsageReport(now = new Date()): Promise<UsageReport> {
  const weekStart = new Date(now.getTime() - USAGE_DAYS * DAY_MS);
  const averageStart = new Date(now.getTime() - USAGE_AVERAGE_WEEKS * 7 * DAY_MS);

  const [movements, countsLast7Days] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where: {
        createdAt: { gte: averageStart },
        reason: { in: ['adjustment', 'sale', 'internal_use', 'loss'] },
      },
      select: { productId: true, type: true, quantity: true, createdAt: true },
    }),
    prisma.stockCount.count({ where: { createdAt: { gte: weekStart } } }),
  ]);

  const net = new Map<string, { week: number; month: number }>();
  for (const m of movements) {
    const delta = m.type === 'out' ? m.quantity : -m.quantity;
    const row = net.get(m.productId) ?? { week: 0, month: 0 };
    row.month += delta;
    if (m.createdAt >= weekStart) row.week += delta;
    net.set(m.productId, row);
  }

  const byProduct: Record<string, ProductUsage> = {};
  for (const [productId, row] of net) {
    const last7Days = Math.max(0, row.week);
    const weeklyAverage = Math.round((Math.max(0, row.month) / USAGE_AVERAGE_WEEKS) * 10) / 10;
    if (last7Days > 0 || weeklyAverage > 0) byProduct[productId] = { last7Days, weeklyAverage };
  }
  return { byProduct, countsLast7Days };
}

/** Días que alcanza el stock al ritmo dado (unidades por semana); null si no hay consumo. */
export function daysOfStock(stock: number, unitsPerWeek: number): number | null {
  if (unitsPerWeek <= 0) return null;
  return Math.floor((stock * 7) / unitsPerWeek);
}
