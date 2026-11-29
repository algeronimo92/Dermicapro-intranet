import { Prisma, StockLossReason } from '@prisma/client';
import prisma from '../../config/database';
import { dbRoleContext } from '../../config/dbRoleContext';
import { AppError } from '../../middlewares/errorHandler';
import { clinicDayStartUtc } from '../../utils/dateUtils';
import { clinicDay } from './stockFlow.service';
import { weeklyAveragesBefore } from './stockUsage.service';

export const MAX_COUNT_ITEMS = 1000;
// Igual que la casilla «Contado» (6 dígitos): si la pantalla aceptara más de lo
// que el servidor admite, el guardado automático fallaría sin que se note.
export const MAX_COUNTED = 999_999;
export const MAX_LOSS_NOTE = 200;
export const LOSS_REASONS: readonly StockLossReason[] = ['damaged', 'expired', 'gift', 'purchase_error', 'other'];

/** Una baja es inusual sólo desde estas unidades: que 2 pasen a 1 no es para alarmarse. */
export const UNUSUAL_MIN_UNITS = 3;

export interface StockCountItemInput {
  productId: string;
  /** El stock que la persona vio en pantalla al contar. */
  expectedStock: number;
  countedStock: number;
  /**
   * Parte del faltante que fue una baja con motivo (roto, vencido, regalo...).
   * Opcional: sin ella todo el faltante es uso normal. No mueve stock aparte.
   */
  lossQuantity?: number | null;
  lossReason?: StockLossReason | null;
  lossNote?: string | null;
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

/**
 * El mismo producto viene dos veces: la lista que tenía la pantalla quedó
 * desordenada (un producto cambió mientras se cargaba). La pantalla recarga la
 * lista al recibirlo, en vez de mostrar un «Fila N» que nadie entiende.
 */
export class DuplicateCountItemError extends AppError {
  constructor(public readonly position: number) {
    super('La lista de productos cambió mientras contabas: un producto aparecía dos veces. Actualizamos la lista; revisa los pendientes y vuelve a guardar.', 400);
  }
}

/** Avance de un conteo en curso: lo contado y el stock del sistema visto al contarlo. */
export type StockCountDraftItems = Record<string, {
  counted: number;
  expected: number;
  // Baja anotada a medias (en «Revisar y guardar»): se guarda tal cual para no
  // perderla al recargar; se valida de verdad al registrar el conteo.
  loss?: { quantity: string; reason: string; note: string };
}>;

function count(value: unknown, field: string): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_COUNTED) {
    throw new AppError(`${field} debe ser un entero entre 0 y ${MAX_COUNTED.toLocaleString('es-PE')}`, 400);
  }
  return n;
}

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

/**
 * La baja con motivo de una línea, con las mismas reglas que los CHECK de
 * stock_count_items (si una llegara a la base, el error sería un 500 sin
 * explicación): cantidad y motivo van juntos, la cantidad va de 1 al faltante
 * y «Otro» exige nota.
 */
function parseLoss(item: Record<string, unknown>, shortage: number, position: number) {
  if (isBlank(item.lossQuantity) && isBlank(item.lossReason)) return { lossQuantity: null, lossReason: null, lossNote: null };
  if (isBlank(item.lossQuantity) || isBlank(item.lossReason)) {
    throw new AppError(`Fila ${position}: para anotar una baja indica cuántas unidades y el motivo`, 400);
  }
  if (!LOSS_REASONS.includes(item.lossReason as StockLossReason)) {
    throw new AppError(`Fila ${position}: el motivo de la baja no es válido`, 400);
  }
  const raw = typeof item.lossQuantity === 'string' && item.lossQuantity.trim() !== '' ? Number(item.lossQuantity) : item.lossQuantity;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new AppError(`Fila ${position}: las unidades de la baja deben ser un entero mayor que 0`, 400);
  }
  if (raw > shortage) {
    throw new AppError(
      shortage === 0
        ? `Fila ${position}: no hay faltante, así que no hay baja que anotar`
        : `Fila ${position}: la baja (${raw}) no puede ser más que el faltante (${shortage})`,
      400,
    );
  }
  if (!isBlank(item.lossNote) && typeof item.lossNote !== 'string') {
    throw new AppError(`Fila ${position}: la nota de la baja debe ser texto`, 400);
  }
  const note = typeof item.lossNote === 'string' ? item.lossNote.trim() : '';
  if (note.length > MAX_LOSS_NOTE) {
    throw new AppError(`Fila ${position}: la nota de la baja admite hasta ${MAX_LOSS_NOTE} caracteres`, 400);
  }
  const reason = item.lossReason as StockLossReason;
  if (reason === 'other' && !note) throw new AppError(`Fila ${position}: con el motivo «Otro», escribe qué pasó`, 400);
  return { lossQuantity: raw, lossReason: reason, lossNote: note || null };
}

export function parseCountItems(value: unknown): StockCountItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Cuenta al menos un producto', 400);
  if (value.length > MAX_COUNT_ITEMS) throw new AppError(`Máximo ${MAX_COUNT_ITEMS} productos por conteo`, 400);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    const position = i + 1;
    const item = (raw ?? {}) as Record<string, unknown>;
    if (typeof item.productId !== 'string' || !item.productId) throw new AppError(`Fila ${position}: falta el producto`, 400);
    if (seen.has(item.productId)) throw new DuplicateCountItemError(position);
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
    return { productId: item.productId, expectedStock, countedStock, ...parseLoss(item, expectedStock - countedStock, position) };
  });
}

/**
 * Identificador del envío (idempotencia): el formulario lo genera al abrirse y
 * lo repite en cada intento. Opcional para no romper clientes viejos. Fuera de
 * 8..64 se rechaza aquí: el CHECK de la base lo convertiría en un 500.
 */
export function parseClientRequestId(value: unknown): string | null {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || value.length < 8 || value.length > 64) {
    throw new AppError('El identificador del envío no es válido', 400);
  }
  return value;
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
    const loss = row.loss as Record<string, unknown> | undefined;
    if (loss && typeof loss === 'object' && !Array.isArray(loss)) {
      const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');
      items[productId].loss = { quantity: text(loss.quantity, 7), reason: text(loss.reason, 20), note: text(loss.note, 200) };
    }
  }
  return items;
}

/**
 * Registra un conteo dentro de una transacción. Por cada producto guarda lo
 * esperado y lo contado; si se contó menos, fija el stock en lo contado y deja
 * un "Ajuste por conteo" (salida por la diferencia) ligado a la línea. Nunca
 * se cuenta de más: las entradas son de Compras. La baja con motivo de una
 * línea queda en la propia línea: el ajuste ya bajó todo el faltante.
 *
 * Si el stock de algún producto ya no es el que la persona vio (entró una
 * compra mientras contaba, por ejemplo), no guarda nada y devuelve los
 * productos en conflicto para revisarlos: ajustar sobre un número viejo
 * borraría ese movimiento.
 */
export async function registerStockCount(
  tx: Prisma.TransactionClient,
  input: { note: string | null; items: StockCountItemInput[]; clientRequestId?: string | null },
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

  const stockCount = await tx.stockCount.create({
    data: { note: input.note, createdById: userId, clientRequestId: input.clientRequestId ?? null },
  });

  for (const item of input.items) {
    const line = await tx.stockCountItem.create({
      data: {
        countId: stockCount.id,
        productId: item.productId,
        expectedStock: item.expectedStock,
        countedStock: item.countedStock,
        lossQuantity: item.lossQuantity ?? null,
        lossReason: item.lossReason ?? null,
        lossNote: item.lossNote ?? null,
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

// ============================================
// Bajas fuera de lo normal
// ============================================

/**
 * ¿La baja de una línea es fuera de lo normal? El faltante, sin contar lo
 * anotado como baja con motivo (eso ya está explicado), debe ser de al menos
 * 3 unidades y además la mitad o más de lo que había, o más del doble de lo
 * que el producto se gasta por semana (si hay ese dato).
 *
 * Todo conteo tiene faltantes (es la única forma de conocer el consumo): avisar
 * de cualquiera sería ruido diario. Esto marca sólo lo que merece una segunda
 * mirada, como un error de tipeo hacia abajo, que después no se puede corregir.
 */
export function isUnusualDrop(line: {
  expected: number;
  counted: number;
  lossQuantity?: number | null;
  weeklyAverage?: number | null;
}): boolean {
  const drop = line.expected - line.counted - (line.lossQuantity ?? 0);
  if (drop < UNUSUAL_MIN_UNITS) return false;
  if (drop * 2 >= line.expected) return true;
  const average = line.weeklyAverage ?? 0;
  return average > 0 && drop > 2 * average;
}

/** Lo que basta de una línea para juzgar su baja. */
export interface CountLineForReview {
  productId: string;
  expectedStock: number;
  countedStock: number;
  lossQuantity: number | null;
}

/**
 * Líneas con baja inusual de cada conteo: { countId: Set<productId> }.
 *
 * La lista, el detalle y la campana usan esta misma función para no decir
 * cosas distintas. El promedio semanal es el de cada producto en las 4 semanas
 * anteriores al conteo, sin el propio conteo (`weeklyAveragesBefore`): así la
 * baja no infla el promedio con el que se la juzga y la marca de un conteo no
 * cambia con el tiempo. Sólo se consulta el promedio de las líneas que la regla
 * de la mitad no resuelve, que son pocas.
 */
export async function findUnusualLines(
  counts: { id: string; createdAt: Date; items: CountLineForReview[] }[],
): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  const undecided: { key: string; at: Date; productIds: string[] }[] = [];
  for (const c of counts) {
    const unusual = new Set<string>();
    const needAverage: string[] = [];
    for (const item of c.items) {
      const drop = item.expectedStock - item.countedStock - (item.lossQuantity ?? 0);
      if (drop < UNUSUAL_MIN_UNITS) continue;
      if (isUnusualDrop({ expected: item.expectedStock, counted: item.countedStock, lossQuantity: item.lossQuantity })) unusual.add(item.productId);
      else needAverage.push(item.productId); // menos de la mitad: depende de su ritmo
    }
    result.set(c.id, unusual);
    if (needAverage.length) undecided.push({ key: c.id, at: c.createdAt, productIds: needAverage });
  }
  if (!undecided.length) return result;

  const averages = await weeklyAveragesBefore(undecided);
  for (const c of counts) {
    const byProduct = averages.get(c.id);
    if (!byProduct) continue;
    for (const item of c.items) {
      if (!(item.productId in byProduct)) continue;
      if (isUnusualDrop({
        expected: item.expectedStock,
        counted: item.countedStock,
        lossQuantity: item.lossQuantity,
        weeklyAverage: byProduct[item.productId],
      })) result.get(c.id)!.add(item.productId);
    }
  }
  return result;
}

// ============================================
// Conteos en curso de otras personas
// ============================================

// Los borradores tienen seguridad por filas (cada quien ve sólo el suyo): el
// resumen de los de otras personas se lee como dueño de la base y sólo sale
// nombre, cuántos lleva y la hora, nunca lo contado. Las consultas de Prisma
// son perezosas: hay que esperarlas dentro del contexto.
const asOwner = <T>(query: () => PromiseLike<T>): Promise<T> =>
  dbRoleContext.run({ dbRole: null }, async () => await query());

/** Personas (distintas de `userId`) con un conteo en curso que avanzó hoy (día de la clínica). */
export async function getOthersInProgress(userId: string, now = new Date()) {
  const drafts = await asOwner(() => prisma.stockCountDraft.findMany({
    where: { userId: { not: userId }, updatedAt: { gte: clinicDayStartUtc(clinicDay(now)) } },
    select: { items: true, updatedAt: true, user: { select: { firstName: true, lastName: true } } },
    orderBy: { updatedAt: 'desc' },
  }));
  return drafts
    .map(d => ({
      name: `${d.user.firstName} ${d.user.lastName}`.trim(),
      countedCount: d.items && typeof d.items === 'object' && !Array.isArray(d.items) ? Object.keys(d.items).length : 0,
      updatedAt: d.updatedAt,
    }))
    // Un borrador vacío (se abrió la pantalla y no se contó nada) no es alguien contando.
    .filter(d => d.countedCount > 0);
}
