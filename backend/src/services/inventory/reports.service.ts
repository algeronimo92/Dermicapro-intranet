import { InventoryMovementReason, InventoryMovementType, Prisma, ProductCategory, ProductKind, StockLossReason } from '@prisma/client';
import prisma from '../../config/database';
import { dbRoleContext } from '../../config/dbRoleContext';
import { AppError } from '../../middlewares/errorHandler';
import { CLINIC_UTC_OFFSET_MINUTES } from '../../utils/dateUtils';
import { clinicDay, dayStart, parseFlowRange } from './stockFlow.service';

/**
 * Reportes de inventario de sólo lectura (pestaña Resumen y descargas a Excel).
 *
 * El inventario no registra ventas ni consumos: lo que salió se conoce por lo
 * que los conteos encontraron de menos ("Ajuste por conteo"). Por eso todo lo
 * que aquí se llama "usado" es "lo que faltó según los conteos", fechado el
 * día del conteo, y sin conteos en el periodo no se puede decir que un
 * producto no salió.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_MS = CLINIC_UTC_OFFSET_MINUTES * 60 * 1000;
export const COUNT_DAYS_MAX = 93;
export const MOVEMENT_PAGE_MAX = 100;
/** «Se agotan seguido»: se agotó al menos 2 veces o pasó al menos 3 días en 0. */
export const FREQUENT_STOCKOUT_EVENTS = 2;
export const FREQUENT_STOCKOUT_DAYS = 3;

export type DayRange = { from: string; to: string };

const userSummary = { select: { id: true, firstName: true, lastName: true } } as const;

/** Lee como dueño de la base (Prisma es perezoso: se espera DENTRO del contexto). */
export function asOwner<T>(query: () => Promise<T>): Promise<T> {
  return dbRoleContext.run({ dbRole: null }, async () => await query());
}

/** Instantes UTC [inicio, fin) que cubren los días del rango en hora de la clínica. */
export function rangeBounds(range: DayRange): { start: Date; end: Date } {
  return { start: dayStart(range.from), end: new Date(dayStart(range.to).getTime() + DAY_MS) };
}

/** Días 'YYYY-MM-DD' del rango, en orden. */
export function rangeDays(range: DayRange): string[] {
  const { start, end } = rangeBounds(range);
  const days: string[] = [];
  for (let t = start.getTime(); t < end.getTime(); t += DAY_MS) days.push(clinicDay(new Date(t)));
  return days;
}

export const parseReportRange = (from: unknown, to: unknown, now = new Date()) => parseFlowRange(from, to, now);
export const parseCountDaysRange = (from: unknown, to: unknown, now = new Date()) =>
  parseFlowRange(from, to, now, COUNT_DAYS_MAX);

export function parseKind(value: unknown): ProductKind | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'string' && (Object.values(ProductKind) as string[]).includes(value)) return value as ProductKind;
  throw new AppError('El tipo de producto no es válido', 400);
}

/** Instante -> fecha que Excel muestra en hora de la clínica (Excel no tiene zona horaria). */
export const excelClinicDate = (date: Date): Date => new Date(date.getTime() + OFFSET_MS);

// ============================================
// Rotación (más salida, parados, se agotan seguido, bajas)
// ============================================

export interface RotationProduct {
  id: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  kind: ProductKind;
  stock: number;
  minStock: number;
}

/** Totales del periodo por producto (una fila por producto con movimientos). */
export interface RotationAggregate {
  productId: string;
  adjOut: number;
  adjIn: number;
  /** Salidas antiguas (venta, uso interno, merma): también eran consumo. */
  legacyOut: number;
  purchased: number;
  returned: number;
  /** Salidas que dejaron el stock en 0. */
  stockouts: number;
}

/** Cambio neto de stock de un producto en un día de la clínica (desde el inicio del rango). */
export interface DailyNet {
  productId: string;
  day: string;
  net: number;
}

export interface MovementSpan {
  productId: string;
  first: Date;
  last: Date;
}

export interface LossAggregate {
  productId: string;
  reason: StockLossReason;
  units: number;
}

export interface RotationRow {
  productId: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  kind: ProductKind;
  stock: number;
  minStock: number;
  usedUnits: number;
  lossUnits: number;
  purchasedUnits: number;
  returnedUnits: number;
  stockoutEvents: number;
  stockoutDays: number;
  lastMovementAt: Date | null;
  // Campos adicionales al contrato (aditivos): los usa la pantalla para no
  // dar listas falsas, pero se puede vivir sin ellos.
  /** Stock al empezar el periodo (cierre del día anterior). */
  stockAtStart: number;
  /** Primer movimiento de su historia (antes no existía: no estaba "agotado"). */
  firstMovementAt: Date | null;
  /** Bajas con motivo por motivo (sólo con acceso a conteos). */
  lossByReason: Partial<Record<StockLossReason, number>>;
  /** Con stock y sin ninguna salida, habiendo un conteo que lo confirme. */
  idle: boolean;
  /** Se agotó seguido en el periodo. */
  frequentStockout: boolean;
}

export interface RotationReport {
  from: string;
  to: string;
  rows: RotationRow[];
  /** Conteos registrados en el periodo: sin conteos no se sabe qué salió. */
  countsInPeriod: number;
  /** Último conteo del periodo. */
  lastCountAt: Date | null;
}

export interface RotationInput {
  range: DayRange;
  products: RotationProduct[];
  aggregates: RotationAggregate[];
  dailyNets: DailyNet[];
  spans: MovementSpan[];
  losses: LossAggregate[];
  lastCountAt: Date | null;
}

export const isFrequentStockout = (row: Pick<RotationRow, 'stockoutEvents' | 'stockoutDays'>) =>
  row.stockoutEvents >= FREQUENT_STOCKOUT_EVENTS || row.stockoutDays >= FREQUENT_STOCKOUT_DAYS;

/**
 * Arma una fila por producto a partir de los totales agrupados en la base.
 *
 * - usado = salidas por conteo (y salidas antiguas) − bajas con motivo −
 *   entradas por conteo (correcciones), mínimo 0. Igual criterio que el
 *   ritmo de gasto de la Lista de compras.
 * - días en 0: el stock al cierre de cada día se reconstruye hacia atrás desde
 *   el actual (como el gráfico). Los días anteriores al primer movimiento del
 *   producto no cuentan: todavía no existía, no estaba agotado.
 * - parado: con stock, sin ninguna salida en el periodo, y con un conteo
 *   posterior a que tuviera stock (si no, "no salió" no está comprobado).
 */
export function buildRotationRows(input: RotationInput): RotationRow[] {
  const { range, products } = input;
  const days = rangeDays(range);
  const { start } = rangeBounds(range);
  const lastDay = days[days.length - 1];

  const aggregates = new Map(input.aggregates.map(a => [a.productId, a]));
  const spans = new Map(input.spans.map(s => [s.productId, s]));
  const nets = new Map<string, Map<string, number>>();
  for (const n of input.dailyNets) {
    const byDay = nets.get(n.productId) ?? new Map<string, number>();
    byDay.set(n.day, (byDay.get(n.day) ?? 0) + n.net);
    nets.set(n.productId, byDay);
  }
  const losses = new Map<string, Partial<Record<StockLossReason, number>>>();
  for (const l of input.losses) {
    const byReason = losses.get(l.productId) ?? {};
    byReason[l.reason] = (byReason[l.reason] ?? 0) + l.units;
    losses.set(l.productId, byReason);
  }

  return products.map(p => {
    const agg = aggregates.get(p.id);
    const span = spans.get(p.id) ?? null;
    const byReason = losses.get(p.id) ?? {};
    const lossUnits = Object.values(byReason).reduce((sum, n) => sum + (n ?? 0), 0);
    const adjOut = agg?.adjOut ?? 0;
    const legacyOut = agg?.legacyOut ?? 0;
    const usedUnits = Math.max(0, adjOut + legacyOut - lossUnits - (agg?.adjIn ?? 0));

    // Stock al cierre de cada día, de atrás hacia adelante.
    const byDay = nets.get(p.id);
    let netAfterRange = 0;
    for (const [day, net] of byDay ?? []) if (day > lastDay) netAfterRange += net;
    const firstDay = span ? clinicDay(span.first) : null;
    let stock = p.stock - netAfterRange;
    let stockoutDays = 0;
    let lastEmptyDay = -1; // último día del periodo que cerró sin stock
    for (let i = days.length - 1; i >= 0; i--) {
      if (stock <= 0) {
        if (lastEmptyDay < 0) lastEmptyDay = i;
        if (firstDay && days[i] >= firstDay) stockoutDays++;
      }
      stock -= byDay?.get(days[i]) ?? 0;
    }
    const stockAtStart = stock;

    const stockoutEvents = agg?.stockouts ?? 0;
    // Desde cuándo tiene stock sin interrupción: el inicio del periodo o el día
    // siguiente al último cierre en 0 (llegó durante el periodo). Sólo un conteo
    // posterior confirma que no salió nada.
    const stockedSince = lastEmptyDay < 0 ? start : lastEmptyDay + 1 < days.length ? dayStart(days[lastEmptyDay + 1]) : null;
    const confirmedByCount = Boolean(stockedSince && input.lastCountAt && input.lastCountAt > stockedSince);
    const idle = p.stock > 0 && adjOut === 0 && legacyOut === 0 && confirmedByCount;

    return {
      productId: p.id,
      name: p.name,
      brand: p.brand,
      presentation: p.presentation,
      kind: p.kind,
      stock: p.stock,
      minStock: p.minStock,
      usedUnits,
      lossUnits,
      purchasedUnits: agg?.purchased ?? 0,
      returnedUnits: agg?.returned ?? 0,
      stockoutEvents,
      stockoutDays,
      lastMovementAt: span?.last ?? null,
      stockAtStart,
      firstMovementAt: span?.first ?? null,
      lossByReason: byReason,
      idle,
      frequentStockout: isFrequentStockout({ stockoutEvents, stockoutDays }),
    };
  });
}

/**
 * Rotación de todos los productos activos en el periodo. Cinco consultas
 * agrupadas en la base (no una por producto).
 *
 * `withLoss`: sólo quien puede ver conteos lee stock_count_items (si no,
 * PostgreSQL rechazaría la consulta). Sin eso, las bajas con motivo quedan
 * dentro de "usado".
 */
export async function getRotationReport(
  range: DayRange,
  options: { kind?: ProductKind; withLoss: boolean },
): Promise<RotationReport> {
  const { start, end } = rangeBounds(range);
  // timestamp sin zona: las fechas se guardan en UTC, el texto ISO se interpreta tal cual.
  const startTs = start.toISOString();
  const endTs = end.toISOString();

  const [products, aggregates, dailyNets, spans, losses, counts] = await Promise.all([
    prisma.product.findMany({
      where: { isActive: true, ...(options.kind && { kind: options.kind }) },
      select: { id: true, name: true, brand: true, presentation: true, kind: true, stock: true, minStock: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.$queryRaw<RotationAggregate[]>`
      SELECT product_id AS "productId",
        COALESCE(SUM(quantity) FILTER (WHERE reason = 'adjustment' AND type = 'out'), 0)::int AS "adjOut",
        COALESCE(SUM(quantity) FILTER (WHERE reason = 'adjustment' AND type = 'in'), 0)::int AS "adjIn",
        -- Una venta anulada devuelve lo que su venta había sacado.
        (COALESCE(SUM(quantity) FILTER (WHERE reason IN ('sale', 'internal_use', 'loss') AND type = 'out'), 0)
          - COALESCE(SUM(quantity) FILTER (WHERE reason = 'sale_void' AND type = 'in'), 0))::int AS "legacyOut",
        COALESCE(SUM(quantity) FILTER (WHERE reason = 'purchase' AND type = 'in'), 0)::int AS "purchased",
        COALESCE(SUM(quantity) FILTER (WHERE reason = 'supplier_return' AND type = 'out'), 0)::int AS "returned",
        (COUNT(*) FILTER (WHERE type = 'out' AND stock_after = 0))::int AS "stockouts"
      FROM inventory_movements
      WHERE created_at >= ${startTs}::timestamp AND created_at < ${endTs}::timestamp
      GROUP BY product_id`,
    prisma.$queryRaw<DailyNet[]>`
      SELECT product_id AS "productId",
        to_char(created_at + make_interval(mins => ${CLINIC_UTC_OFFSET_MINUTES}::int), 'YYYY-MM-DD') AS "day",
        SUM(CASE WHEN type = 'in' THEN quantity ELSE -quantity END)::int AS "net"
      FROM inventory_movements
      WHERE created_at >= ${startTs}::timestamp
      GROUP BY 1, 2`,
    prisma.$queryRaw<MovementSpan[]>`
      SELECT product_id AS "productId", MIN(created_at) AS "first", MAX(created_at) AS "last"
      FROM inventory_movements
      GROUP BY product_id`,
    options.withLoss
      ? prisma.$queryRaw<LossAggregate[]>`
          SELECT m.product_id AS "productId", i.loss_reason::text AS "reason", SUM(i.loss_quantity)::int AS "units"
          FROM inventory_movements m
          JOIN stock_count_items i ON i.id = m.stock_count_item_id
          WHERE m.created_at >= ${startTs}::timestamp AND m.created_at < ${endTs}::timestamp
            AND i.loss_quantity IS NOT NULL AND i.loss_reason IS NOT NULL
          GROUP BY 1, 2`
      : Promise.resolve([] as LossAggregate[]),
    // Cuántos conteos hubo y cuándo fue el último: sólo un número y una fecha,
    // leídos como dueño para que también lo sepa quien no ve Conteos.
    asOwner(() => prisma.stockCount.aggregate({
      where: { createdAt: { gte: start, lt: end } },
      _count: { _all: true },
      _max: { createdAt: true },
    })),
  ]);

  const lastCountAt = counts._max.createdAt ?? null;
  const rows = buildRotationRows({ range, products, aggregates, dailyNets, spans, losses, lastCountAt });
  return { ...range, rows, countsInPeriod: counts._count._all, lastCountAt };
}

// ============================================
// Calendario de conteos
// ============================================

export interface CountDayRow {
  date: string;
  counts: { id: string; createdAt: Date; createdBy: { id: string; firstName: string; lastName: string } }[];
}

/** Agrupa conteos por día de la clínica: un elemento por día del rango (también los vacíos). */
export function groupCountsByDay(range: DayRange, counts: CountDayRow['counts']): CountDayRow[] {
  const byDay = new Map(rangeDays(range).map(day => [day, [] as CountDayRow['counts']]));
  for (const c of [...counts].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    byDay.get(clinicDay(c.createdAt))?.push(c);
  }
  return [...byDay].map(([date, list]) => ({ date, counts: list }));
}

export async function getCountDays(range: DayRange): Promise<CountDayRow[]> {
  const { start, end } = rangeBounds(range);
  const counts = await prisma.stockCount.findMany({
    where: { createdAt: { gte: start, lt: end } },
    select: { id: true, createdAt: true, createdBy: userSummary },
    orderBy: { createdAt: 'asc' },
  });
  return groupCountsByDay(range, counts);
}

// ============================================
// Personas (filtros)
// ============================================

/** Quiénes registraron algo en inventario. Sólo id y nombre, leídos como dueño. */
export function getInventoryPeople() {
  return asOwner(() => prisma.$queryRaw<{ id: string; firstName: string; lastName: string }[]>`
    SELECT u.id, u.first_name AS "firstName", u.last_name AS "lastName"
    FROM users u
    WHERE u.id IN (
      SELECT created_by_id FROM purchases
      UNION SELECT created_by_id FROM supplier_returns
      UNION SELECT created_by_id FROM stock_counts
      UNION SELECT created_by_id FROM inventory_movements
    )
    ORDER BY u.first_name, u.last_name, u.id`);
}

// ============================================
// Movimientos de todo el inventario
// ============================================

export interface MovementQuery {
  range: DayRange;
  productId?: string;
  reason?: InventoryMovementReason;
  createdById?: string;
  type?: InventoryMovementType;
}

export interface MovementAccess {
  purchases: boolean;
  returns: boolean;
  counts: boolean;
}

function optionalId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 64) throw new AppError(`${field} no es válido`, 400);
  return value;
}

function optionalEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  throw new AppError(`${field} no es válido`, 400);
}

export function parseMovementQuery(query: Record<string, unknown>, now = new Date()): MovementQuery {
  return {
    range: parseReportRange(query.from, query.to, now),
    productId: optionalId(query.productId, 'El producto'),
    createdById: optionalId(query.createdById, 'La persona'),
    reason: optionalEnum(query.reason, Object.values(InventoryMovementReason), 'El motivo'),
    type: optionalEnum(query.type, Object.values(InventoryMovementType), 'El tipo de movimiento'),
  };
}

export function movementWhere(q: MovementQuery): Prisma.InventoryMovementWhereInput {
  const { start, end } = rangeBounds(q.range);
  return {
    createdAt: { gte: start, lt: end },
    ...(q.productId && { productId: q.productId }),
    ...(q.createdById && { createdById: q.createdById }),
    ...(q.reason && { reason: q.reason }),
    ...(q.type && { type: q.type }),
  };
}

/** Qué se incluye de cada movimiento: los vínculos sólo si la persona puede ver esa pestaña. */
export function movementInclude(access: MovementAccess) {
  return {
    createdBy: userSummary,
    product: { select: { id: true, name: true, brand: true, presentation: true } },
    ...(access.purchases && { purchaseItem: { select: { purchaseId: true } } }),
    ...(access.returns && {
      supplierReturnItem: { select: { returnId: true, reason: true, supplierReturn: { select: { reason: true } } } },
    }),
    ...(access.counts && { stockCountItem: { select: { countId: true, lossQuantity: true, lossReason: true } } }),
  } satisfies Prisma.InventoryMovementInclude;
}

// Orden estable (createdAt y luego id) para que paginar no repita ni salte filas.
export const MOVEMENT_ORDER: Prisma.InventoryMovementOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

export async function listAllMovements(q: MovementQuery, access: MovementAccess, page: number, limit: number) {
  const where = movementWhere(q);
  const [data, total] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where,
      include: movementInclude(access),
      orderBy: MOVEMENT_ORDER,
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.inventoryMovement.count({ where }),
  ]);
  return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
}

// ============================================
// Textos de las descargas
// ============================================

export const REASON_LABELS: Record<InventoryMovementReason, string> = {
  initial: 'Inventario inicial',
  purchase: 'Compra',
  sale: 'Venta',
  internal_use: 'Uso interno (anterior)',
  loss: 'Merma (anterior)',
  adjustment: 'Ajuste por conteo',
  supplier_return: 'Devolución al proveedor',
  sale_void: 'Venta anulada',
};

export const LOSS_REASON_LABELS: Record<StockLossReason, string> = {
  damaged: 'Roto o dañado',
  expired: 'Vencido',
  gift: 'Regalo o muestra',
  purchase_error: 'Error al registrar una compra',
  other: 'Otro',
};

export const RETURN_REASON_LABELS: Record<string, string> = {
  expired: 'Vencido o por vencer',
  damaged: 'Dañado o en mal estado',
  wrong_item: 'Error en el pedido',
  defective: 'Defecto de calidad',
  other: 'Otro',
};

export const KIND_LABELS: Record<ProductKind, string> = {
  retail: 'Producto de venta',
  supply: 'Insumo de clínica',
};

export const CATEGORY_LABELS: Record<ProductCategory, string> = {
  sunscreen: 'Protector solar',
  serum: 'Sérum',
  cleanser: 'Limpieza',
  moisturizer: 'Hidratación / reparación',
  accessory: 'Accesorios',
  other: 'Otros',
  disposable: 'Descartables',
  injectable: 'Inyectables',
  disinfection: 'Limpieza y desinfección',
};

/** Fecha y hora de la clínica en texto, para títulos y nombres de archivo. */
export function clinicDateTimeText(date: Date): { day: string; time: string; display: string } {
  const local = new Date(date.getTime() + OFFSET_MS).toISOString();
  const day = local.slice(0, 10);
  const time = local.slice(11, 16);
  const [y, m, d] = day.split('-');
  return { day, time, display: `${d}/${m}/${y} ${time}` };
}

export function displayDay(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}
