import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { AppError } from '../../middlewares/errorHandler';
import { clinicDay } from './stockFlow.service';

export const MAX_COUNT_ITEMS = 1000;
export const MAX_COUNTED = 1_000_000;

export interface StockCountItemInput {
  productId: string;
  /** El stock que la persona vio en pantalla al contar. */
  expectedStock: number;
  countedStock: number;
}

/** Producto cuyo stock cambió entre que se cargó la pantalla y se guardó el conteo. */
export interface StockCountConflict {
  productId: string;
  name: string;
  stock: number;
}

/** El stock cambió mientras se contaba: hay que revisar esas filas y volver a guardar. */
export class StockCountConflictError extends AppError {
  constructor(public readonly conflicts: StockCountConflict[]) {
    super(
      conflicts.length === 1
        ? `El stock de «${conflicts[0].name}» cambió mientras contabas. Revísalo y vuelve a guardar.`
        : `El stock de ${conflicts.length} productos cambió mientras contabas. Revísalos y vuelve a guardar.`,
      409,
    );
  }
}

/** Productos activos que el conteo dejó fuera: el conteo es siempre de todo el inventario. */
export class StockCountIncompleteError extends AppError {
  constructor(public readonly missing: { productId: string; name: string }[]) {
    super(
      missing.length === 1
        ? `Falta contar «${missing[0].name}»: el conteo debe incluir todos los productos activos.`
        : `Faltan ${missing.length} productos por contar: el conteo debe incluir todos los productos activos.`,
      400,
    );
  }
}

/** Avance de un conteo en curso: lo contado y el stock del sistema visto al contarlo. */
export type StockCountDraftItems = Record<string, { counted: number; expected: number }>;

function count(value: unknown, field: string): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_COUNTED) {
    throw new AppError(`${field} debe ser un entero mayor o igual a 0`, 400);
  }
  return n;
}

export function parseCountItems(value: unknown): StockCountItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Cuenta al menos un producto', 400);
  if (value.length > MAX_COUNT_ITEMS) throw new AppError(`Máximo ${MAX_COUNT_ITEMS} productos por conteo`, 400);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    const position = i + 1;
    const item = (raw ?? {}) as Record<string, unknown>;
    if (typeof item.productId !== 'string' || !item.productId) throw new AppError(`Fila ${position}: falta el producto`, 400);
    if (seen.has(item.productId)) throw new AppError(`Fila ${position}: el producto está repetido`, 400);
    seen.add(item.productId);
    const expectedStock = count(item.expectedStock, `Fila ${position}: el stock del sistema`);
    const countedStock = count(item.countedStock, `Fila ${position}: lo contado`);
    // Un conteo sólo confirma o baja el stock: lo que entra se registra en Compras.
    if (countedStock > expectedStock) {
      throw new AppError(
        `Fila ${position}: lo contado (${countedStock}) no puede ser mayor que el stock del sistema (${expectedStock}). Si llegó mercadería, regístrala en Compras.`,
        400,
      );
    }
    return { productId: item.productId, expectedStock, countedStock };
  });
}

/** Avance del borrador: { [productId]: { counted, expected } }. */
export function parseDraftItems(value: unknown): StockCountDraftItems {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('El avance del conteo no es válido', 400);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_COUNT_ITEMS) throw new AppError(`Máximo ${MAX_COUNT_ITEMS} productos por conteo`, 400);
  const items: StockCountDraftItems = {};
  for (const [productId, raw] of entries) {
    const row = (raw ?? {}) as Record<string, unknown>;
    if (!productId || productId.length > 64) throw new AppError('El avance del conteo no es válido', 400);
    items[productId] = {
      counted: count(row.counted, 'Lo contado'),
      expected: count(row.expected, 'El stock del sistema'),
    };
  }
  return items;
}

/**
 * Registra un conteo dentro de una transacción. Por cada producto guarda lo
 * esperado y lo contado; si se contó menos, fija el stock en lo contado y deja
 * un "Ajuste por conteo" (salida por la diferencia) ligado a la línea. Nunca
 * se cuenta de más: las entradas son de Compras.
 *
 * Si el stock de algún producto ya no es el que la persona vio (entró una
 * compra mientras contaba, por ejemplo), no guarda nada y devuelve los
 * productos en conflicto para revisarlos: ajustar sobre un número viejo
 * borraría ese movimiento.
 */
export async function registerStockCount(
  tx: Prisma.TransactionClient,
  input: { note: string | null; items: StockCountItemInput[] },
  userId: string,
) {
  // Un conteo sólo confirma o baja el stock: lo que entra se registra en Compras.
  if (input.items.some(i => i.countedStock > i.expectedStock)) {
    throw new AppError('Lo contado no puede ser mayor que el stock del sistema. Si llegó mercadería, regístrala en Compras.', 400);
  }

  const ids = input.items.map(i => i.productId);
  // Bloquea las filas hasta el commit: nadie mueve ese stock mientras se ajusta.
  const locked = await tx.$queryRaw<{ id: string; name: string; stock: number }[]>`
    SELECT id, name, stock FROM products WHERE id IN (${Prisma.join(ids)}) FOR UPDATE`;
  if (locked.length !== ids.length) throw new AppError('Uno de los productos ya no existe', 404);
  const current = new Map(locked.map(p => [p.id, p]));

  const conflicts = input.items
    .map(item => current.get(item.productId)!)
    .filter((p, i) => p.stock !== input.items[i].expectedStock)
    .map(p => ({ productId: p.id, name: p.name, stock: p.stock }));
  if (conflicts.length) throw new StockCountConflictError(conflicts);

  // El conteo es de todo el inventario: un conteo parcial dejaría productos
  // sin revisar sin que nadie lo note.
  const counted = new Set(ids);
  const active = await tx.product.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  const missing = active.filter(p => !counted.has(p.id)).map(p => ({ productId: p.id, name: p.name }));
  if (missing.length) throw new StockCountIncompleteError(missing);

  const stockCount = await tx.stockCount.create({ data: { note: input.note, createdById: userId } });

  for (const item of input.items) {
    const line = await tx.stockCountItem.create({
      data: {
        countId: stockCount.id,
        productId: item.productId,
        expectedStock: item.expectedStock,
        countedStock: item.countedStock,
      },
      select: { id: true },
    });
    const difference = item.countedStock - item.expectedStock;
    if (difference === 0) continue;
    await tx.product.update({ where: { id: item.productId }, data: { stock: item.countedStock } });
    await tx.inventoryMovement.create({
      data: {
        productId: item.productId,
        type: 'out',
        reason: 'adjustment',
        quantity: -difference,
        stockAfter: item.countedStock,
        note: input.note,
        createdById: userId,
        stockCountItemId: line.id,
      },
    });
  }

  // El avance guardado ya quedó registrado.
  await tx.stockCountDraft.deleteMany({ where: { userId } });

  return stockCount;
}

const userSummary = { select: { id: true, firstName: true, lastName: true } } as const;

/**
 * El conteo anterior: lo que se contó de cada producto la última vez, para
 * tenerlo de referencia mientras se llena el nuevo.
 */
export async function getPreviousCount() {
  const previous = await prisma.stockCount.findFirst({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      createdAt: true,
      createdBy: userSummary,
      items: { select: { productId: true, countedStock: true } },
    },
  });
  if (!previous) return null;
  const { items, ...summary } = previous;
  return { ...summary, items: Object.fromEntries(items.map(i => [i.productId, i.countedStock])) };
}

/** ¿Ya se hizo el conteo de hoy (día de la clínica)? Devuelve el último conteo. */
export async function getDailyCountStatus(now = new Date()) {
  const last = await prisma.stockCount.findFirst({
    orderBy: { createdAt: 'desc' },
    select: { id: true, createdAt: true, createdBy: userSummary },
  });
  return { doneToday: !!last && clinicDay(last.createdAt) === clinicDay(now), last };
}
