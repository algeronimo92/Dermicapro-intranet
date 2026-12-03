import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { dbRoleContext } from '../../config/dbRoleContext';
import { CLINIC_UTC_OFFSET_MINUTES } from '../../utils/dateUtils';

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_MS = CLINIC_UTC_OFFSET_MINUTES * 60 * 1000;
export const USAGE_DAYS = 7;
export const USAGE_AVERAGE_WEEKS = 4;
const AVERAGE_DAYS = USAGE_AVERAGE_WEEKS * 7;

/** Motivos de salida que son consumo. Compras y devoluciones al proveedor no lo son. */
// Una venta anulada devuelve unidades: resta lo que su venta había sumado.
const LEGACY_USAGE_REASONS = ['adjustment', 'sale', 'sale_void', 'internal_use', 'loss'] as const;

export interface ProductUsage {
  /**
   * Ritmo semanal de los últimos 7 días: lo gastado en los días de esa semana
   * que cubren los conteos, llevado a 7 días (un decimal).
   */
  last7Days: number;
  /** Lo mismo para las últimas 4 semanas (un decimal). */
  weeklyAverage: number;
}

export interface UsageReport {
  /** Sólo productos con consumo; el resto es 0. */
  byProduct: Record<string, ProductUsage>;
  /** Conteos registrados en los últimos 7 días: sin conteos no hay dato de consumo. */
  countsLast7Days: number;
}

/** Una línea de conteo vista como consumo del producto. */
export interface UsageLine {
  productId: string;
  countedAt: Date;
  /** Fecha de la línea anterior de ese producto; null si es la primera. */
  prevAt: Date | null;
  /** Faltante de la línea menos la parte anotada como baja con motivo. */
  shortage: number;
}

/** Salida antigua sin línea de conteo (venta, uso interno, merma, ajuste suelto). */
export interface LegacyUsage {
  productId: string;
  at: Date;
  /** Positivo si salió, negativo si entró (corrección hacia arriba). */
  units: number;
}

export interface UsageData {
  lines: UsageLine[];
  legacy: LegacyUsage[];
  /** Desde cuándo tiene stock un producto (primera entrada o su creación), para su primera línea. */
  starts: Map<string, Date>;
}

/** Instante -> número de día de la clínica (UTC-5), para contar días sin desfases. */
const dayIndex = (date: Date) => Math.floor((date.getTime() + OFFSET_MS) / DAY_MS);
/** Número de día de la clínica -> instante en que empieza. */
const dayStartOf = (index: number) => new Date(index * DAY_MS - OFFSET_MS);

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Qué tan rápido se gasta cada producto, a una fecha dada.
 *
 * El inventario no registra ventas ni consumos: lo que se gastó se conoce por
 * el faltante de cada conteo. Ese faltante no ocurrió el día en que se contó,
 * sino a lo largo de los días transcurridos desde que ese producto se contó la
 * vez anterior; por eso se reparte en partes iguales entre esos días y sólo
 * cuenta la parte que cae en la ventana. Sin esto, un conteo tras tres semanas
 * sin contar ponía 30 unidades en «los últimos 7 días» y el producto parecía
 * gastarse tres veces más rápido.
 *
 * El ritmo se calcula sobre los días de la ventana que los conteos cubren y se
 * lleva a una semana: con conteos semanales, el último conteo sólo cubre un día
 * de la semana en curso, y sumar sin escalar daba un ritmo siete veces menor
 * (y un «alcanza para» siete veces más largo).
 *
 * Las bajas con motivo (roto, vencido, regalo...) no son uso normal: se restan
 * del faltante antes de repartirlo. Las salidas y ajustes antiguos sin línea de
 * conteo cuentan el día en que ocurrieron.
 */
export function computeUsage(data: UsageData, now: Date): Record<string, ProductUsage> {
  const today = dayIndex(now);
  const weekFrom = today - USAGE_DAYS + 1;
  const monthFrom = today - AVERAGE_DAYS + 1;

  const perProduct = new Map<string, Map<number, number>>(); // día -> unidades (días cubiertos)
  const dayMap = (productId: string) => {
    let days = perProduct.get(productId);
    if (!days) perProduct.set(productId, (days = new Map()));
    return days;
  };

  for (const line of data.lines) {
    if (line.countedAt > now) continue;
    const last = dayIndex(line.countedAt);
    if (last < monthFrom) continue;
    const startAt = line.prevAt ?? data.starts.get(line.productId) ?? null;
    // Días cubiertos: del siguiente al conteo anterior hasta el de esta línea.
    // Dos conteos el mismo día (o una entrada ese mismo día) caen en ese día.
    const first = startAt ? Math.min(last, dayIndex(startAt) + 1) : last;
    const span = last - first + 1;
    const perDay = line.shortage / span;
    const days = dayMap(line.productId);
    for (let d = Math.max(first, monthFrom); d <= last; d++) days.set(d, (days.get(d) ?? 0) + perDay);
  }

  // Salidas registradas una a una (las ventas del módulo Ventas, menos las
  // anuladas, y las salidas antiguas sin conteo): cada una cuenta el día en
  // que ocurrió. El faltante de un conteo no las incluye (el stock ya había
  // bajado al vender), así que no se cuentan dos veces. Los días sin salida de ese tiempo
  // también cuentan como cubiertos (en cero). Si no, un día con salida se
  // llevaba a una semana entera y el ritmo salía inflado.
  let legacyEnd = -Infinity;
  for (const m of data.legacy) if (m.at <= now) legacyEnd = Math.max(legacyEnd, dayIndex(m.at));
  const legacyProducts = new Set<string>();
  for (const m of data.legacy) {
    const d = dayIndex(m.at);
    if (d < monthFrom || m.at > now) continue;
    legacyProducts.add(m.productId);
    const days = dayMap(m.productId);
    days.set(d, (days.get(d) ?? 0) + m.units);
  }
  for (const productId of legacyProducts) {
    const days = dayMap(productId);
    for (let d = monthFrom; d <= Math.min(legacyEnd, today); d++) if (!days.has(d)) days.set(d, 0);
  }

  const byProduct: Record<string, ProductUsage> = {};
  for (const [productId, days] of perProduct) {
    let week = 0, weekDays = 0, month = 0;
    for (const [d, units] of days) {
      month += units;
      if (d >= weekFrom) { week += units; weekDays++; }
    }
    const monthDays = days.size;
    const last7Days = weekDays ? round1(Math.max(0, (week * 7) / weekDays)) : 0;
    const weeklyAverage = monthDays ? round1(Math.max(0, (month * 7) / monthDays)) : 0;
    if (last7Days > 0 || weeklyAverage > 0) byProduct[productId] = { last7Days, weeklyAverage };
  }
  return byProduct;
}

// El consumo es un resumen (unidades por producto) que ven también quienes sólo
// consultan el stock (Lista de compras exige sólo «ver»), y esos roles no tienen
// SELECT sobre las líneas de conteo. Se lee como dueño de la base. Las consultas
// de Prisma son perezosas: hay que esperarlas dentro del contexto.
const asOwner = <T>(query: () => PromiseLike<T>): Promise<T> =>
  dbRoleContext.run({ dbRole: null }, async () => await query());

/**
 * Carga lo necesario para el ritmo de consumo entre `from` y `to`: las líneas
 * de conteo de ese periodo (con la fecha de la línea anterior de cada
 * producto, aunque sea más vieja), las salidas antiguas y, para los productos
 * que se cuentan por primera vez, desde cuándo tienen stock.
 */
export async function loadUsageData(from: Date, to: Date, productIds?: string[]): Promise<UsageData> {
  if (productIds && productIds.length === 0) return { lines: [], legacy: [], starts: new Map() };
  return asOwner(async () => {
    const onlyProducts = productIds ? Prisma.sql`WHERE i.product_id IN (${Prisma.join(productIds)})` : Prisma.empty;
    const [lines, legacy] = await Promise.all([
      prisma.$queryRaw<UsageLine[]>`
        SELECT t.product_id AS "productId", t.counted_at AS "countedAt", t.prev_at AS "prevAt", t.shortage::int AS shortage
        FROM (
          SELECT i.product_id, c.created_at AS counted_at,
                 LAG(c.created_at) OVER (PARTITION BY i.product_id ORDER BY c.created_at, c.id) AS prev_at,
                 i.expected_stock - i.counted_stock - COALESCE(i.loss_quantity, 0) AS shortage
          FROM stock_count_items i
          JOIN stock_counts c ON c.id = i.count_id
          ${onlyProducts}
        ) t
        WHERE t.counted_at >= ${from} AND t.counted_at <= ${to}`,
      prisma.inventoryMovement.findMany({
        where: {
          createdAt: { gte: from, lte: to },
          reason: { in: [...LEGACY_USAGE_REASONS] },
          stockCountItemId: null,
          ...(productIds ? { productId: { in: productIds } } : {}),
        },
        select: { productId: true, type: true, quantity: true, createdAt: true },
      }),
    ]);

    const firstTime = [...new Set(lines.filter(l => !l.prevAt).map(l => l.productId))];
    const starts = new Map<string, Date>();
    if (firstTime.length) {
      const [firstIn, created] = await Promise.all([
        prisma.inventoryMovement.groupBy({
          by: ['productId'],
          where: { productId: { in: firstTime }, type: 'in', reason: { in: ['purchase', 'initial'] } },
          _min: { createdAt: true },
        }),
        prisma.product.findMany({ where: { id: { in: firstTime } }, select: { id: true, createdAt: true } }),
      ]);
      for (const p of created) starts.set(p.id, p.createdAt);
      // Un producto se crea sin stock: lo que se gasta empieza con la primera entrada.
      for (const row of firstIn) if (row._min.createdAt) starts.set(row.productId, row._min.createdAt);
    }

    return {
      lines,
      legacy: legacy.map(m => ({ productId: m.productId, at: m.createdAt, units: m.type === 'out' ? m.quantity : -m.quantity })),
      starts,
    };
  });
}

/** Ritmo de consumo de todos los productos hoy (Lista de compras). */
export async function getUsageReport(now = new Date()): Promise<UsageReport> {
  const today = dayIndex(now);
  const monthStart = dayStartOf(today - AVERAGE_DAYS + 1);
  const weekStart = dayStartOf(today - USAGE_DAYS + 1);
  const [data, countsLast7Days] = await Promise.all([
    loadUsageData(monthStart, now),
    asOwner(() => prisma.stockCount.count({ where: { createdAt: { gte: weekStart } } })),
  ]);
  return { byProduct: computeUsage(data, now), countsLast7Days };
}

/**
 * Promedio semanal de consumo de unos productos justo antes de cada fecha
 * (sin contar lo que pasó en esa fecha). Sirve para juzgar si la baja de un
 * conteo fue fuera de lo normal sin que esa misma baja infle el promedio, y
 * para que la marca de un conteo no cambie con el paso del tiempo.
 */
export async function weeklyAveragesBefore(
  requests: { key: string; at: Date; productIds: string[] }[],
): Promise<Map<string, Record<string, number>>> {
  const result = new Map<string, Record<string, number>>();
  const wanted = requests.filter(r => r.productIds.length > 0);
  if (!wanted.length) return result;

  const earliest = Math.min(...wanted.map(r => r.at.getTime()));
  const latest = Math.max(...wanted.map(r => r.at.getTime()));
  const productIds = [...new Set(wanted.flatMap(r => r.productIds))];
  const data = await loadUsageData(dayStartOf(dayIndex(new Date(earliest)) - AVERAGE_DAYS), new Date(latest), productIds);

  for (const request of wanted) {
    const before = new Date(request.at.getTime() - 1);
    const ids = new Set(request.productIds);
    const usage = computeUsage({
      lines: data.lines.filter(l => ids.has(l.productId) && l.countedAt < request.at),
      legacy: data.legacy.filter(m => ids.has(m.productId) && m.at < request.at),
      starts: data.starts,
    }, before);
    result.set(request.key, Object.fromEntries(request.productIds.map(id => [id, usage[id]?.weeklyAverage ?? 0])));
  }
  return result;
}

/** Días que alcanza el stock al ritmo dado (unidades por semana); null si no hay consumo. */
export function daysOfStock(stock: number, unitsPerWeek: number): number | null {
  if (unitsPerWeek <= 0) return null;
  return Math.floor((stock * 7) / unitsPerWeek);
}
