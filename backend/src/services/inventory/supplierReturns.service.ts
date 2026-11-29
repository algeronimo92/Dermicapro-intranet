import { Prisma, SupplierReturnOutcome, SupplierReturnReason } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import { clinicTodayKey } from '../../utils/dateUtils';
import { parsePurchaseItems, type PurchaseItemInput } from './purchases.service';

export const RETURN_REASONS = Object.values(SupplierReturnReason);
export const RETURN_OUTCOMES = Object.values(SupplierReturnOutcome);
export const MAX_FOLLOWUP_NOTE = 300;

export interface SupplierReturnItemInput extends PurchaseItemInput {
  /** Motivo de este producto; si no viene, el general de la devolución. */
  reason?: SupplierReturnReason;
}

export interface SupplierReturnInput {
  returnDate: Date;
  /** Motivo general: el de los productos que no indiquen otro. */
  reason: SupplierReturnReason;
  supplierName: string | null;
  note: string | null;
  items: SupplierReturnItemInput[];
  /** Identificador que manda la pantalla: un reintento no duplica la devolución. */
  clientRequestId?: string | null;
}

export function parseReturnReason(value: unknown): SupplierReturnReason {
  if (!RETURN_REASONS.includes(value as SupplierReturnReason)) {
    throw new AppError('Elige el motivo de la devolución', 400);
  }
  return value as SupplierReturnReason;
}

/**
 * Mismas reglas que las líneas de una compra (enteros >= 1, sin repetidos),
 * más el motivo propio de cada producto (opcional).
 */
export function parseReturnItems(value: unknown): SupplierReturnItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Agrega al menos un producto a devolver', 400);
  return parsePurchaseItems(value).map((item, i) => {
    const reason = (value[i] as { reason?: unknown } | null)?.reason;
    if (reason === undefined || reason === null || reason === '') return item;
    if (!RETURN_REASONS.includes(reason as SupplierReturnReason)) {
      throw new AppError(`Línea ${i + 1}: el motivo no es válido`, 400);
    }
    return { ...item, reason: reason as SupplierReturnReason };
  });
}

/**
 * Registra una devolución al proveedor dentro de una transacción: la
 * devolución, sus líneas, resta el stock de cada producto y deja una salida
 * "Devolución al proveedor" ligada a cada línea.
 *
 * El stock no puede quedar negativo: se resta sólo si alcanza (y la base lo
 * garantiza también con stock_after >= 0).
 */
export async function registerSupplierReturn(
  tx: Prisma.TransactionClient,
  input: SupplierReturnInput,
  userId: string,
) {
  const reasons = input.items.map(i => i.reason ?? input.reason);
  if ((input.reason === 'other' || reasons.includes('other')) && !input.note) {
    throw new AppError('Con el motivo «Otro», explica en la nota por qué se devuelve', 400);
  }

  const products = await tx.product.findMany({
    where: { id: { in: input.items.map(i => i.productId) } },
    select: { id: true, name: true },
  });
  if (products.length !== input.items.length) throw new AppError('Uno de los productos ya no existe', 404);
  const names = new Map(products.map(p => [p.id, p.name]));

  const supplierReturn = await tx.supplierReturn.create({
    data: {
      returnDate: input.returnDate,
      reason: input.reason,
      supplierName: input.supplierName,
      note: input.note,
      createdById: userId,
      clientRequestId: input.clientRequestId ?? null,
    },
  });

  for (const item of input.items) {
    // Resta sólo si hay stock suficiente; la fila queda bloqueada hasta el commit.
    const { count } = await tx.product.updateMany({
      where: { id: item.productId, stock: { gte: item.quantity } },
      data: { stock: { decrement: item.quantity } },
    });
    if (count === 0) {
      throw new AppError(`No hay stock suficiente de «${names.get(item.productId)}» para devolver ${item.quantity}`, 409);
    }
    const { stock } = await tx.product.findUniqueOrThrow({ where: { id: item.productId }, select: { stock: true } });
    const line = await tx.supplierReturnItem.create({
      data: { returnId: supplierReturn.id, productId: item.productId, quantity: item.quantity, reason: item.reason ?? input.reason },
      select: { id: true },
    });
    await tx.inventoryMovement.create({
      data: {
        productId: item.productId,
        type: 'out',
        reason: 'supplier_return',
        quantity: item.quantity,
        stockAfter: stock,
        note: input.note,
        createdById: userId,
        supplierReturnItemId: line.id,
      },
    });
  }

  return supplierReturn;
}

/**
 * Identificador del intento (opcional para pantallas antiguas). Si la
 * respuesta se pierde en el celular y la persona vuelve a pulsar, el mismo
 * identificador devuelve la devolución ya registrada en vez de restar el
 * stock otra vez.
 */
export function parseClientRequestId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length < 8 || value.length > 64 || !/^[\w-]+$/.test(value)) {
    throw new AppError('El identificador del registro no es válido: recarga la página e inténtalo de nuevo', 400);
  }
  return value;
}

/** La devolución que esta persona ya registró con ese identificador, si existe. */
export function findReturnByClientRequest(
  db: Pick<Prisma.TransactionClient, 'supplierReturn'>,
  userId: string,
  clientRequestId: string,
) {
  return db.supplierReturn.findUnique({
    where: { createdById_clientRequestId: { createdById: userId, clientRequestId } },
    include: { items: { select: { productId: true, quantity: true, reason: true } } },
  });
}

/** ¿Es el choque del índice único (persona, identificador)? Otro P2002 no lo es. */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Estado de una devolución: lo último que respondió el proveedor, o
 * 'pending' si todavía nada. Recibe los seguimientos con el más reciente
 * primero (la última anotación manda: puede corregir a la anterior).
 */
export function returnStatus(followups: readonly { outcome: SupplierReturnOutcome }[]): SupplierReturnOutcome | 'pending' {
  return followups[0]?.outcome ?? 'pending';
}

export interface FollowupInput {
  outcome: SupplierReturnOutcome;
  followupDate: Date;
  note: string | null;
}

/**
 * Respuesta del proveedor: qué hizo, cuándo (día de la clínica, no futuro) y
 * una nota corta. Sólo se inserta; no toca el stock (si repuso, lo que llega
 * entra por Compras).
 */
export function parseFollowupInput(body: unknown, now: Date = new Date()): FollowupInput {
  const raw = (body ?? {}) as Record<string, unknown>;
  if (!RETURN_OUTCOMES.includes(raw.outcome as SupplierReturnOutcome)) {
    throw new AppError('Elige qué respondió el proveedor', 400);
  }
  const date = raw.followupDate;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new AppError('Indica la fecha de la respuesta', 400);
  }
  const followupDate = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(followupDate.getTime()) || followupDate.toISOString().slice(0, 10) !== date) {
    throw new AppError('Indica una fecha de respuesta válida', 400);
  }
  // Se compara con el día de la clínica, no con el del servidor (UTC): a las
  // 8 p. m. en Trujillo el servidor ya está en el día siguiente.
  if (date > clinicTodayKey(now)) throw new AppError('La fecha de la respuesta no puede ser futura', 400);

  let note: string | null = null;
  if (raw.note !== undefined && raw.note !== null && raw.note !== '') {
    if (typeof raw.note !== 'string') throw new AppError('La nota debe ser texto', 400);
    const trimmed = raw.note.trim();
    if (trimmed.length > MAX_FOLLOWUP_NOTE) throw new AppError(`La nota no puede superar ${MAX_FOLLOWUP_NOTE} caracteres`, 400);
    note = trimmed || null;
  }
  return { outcome: raw.outcome as SupplierReturnOutcome, followupDate, note };
}

export interface ReturnListFilters {
  search: string;
  from: Date | null;
  to: Date | null;
  createdById: string | null;
  reason: SupplierReturnReason | null;
  status: 'pending' | 'closed' | null;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function queryDate(value: unknown, label: string): Date | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !DATE_KEY.test(value)) throw new AppError(`La fecha «${label}» no es válida`, 400);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError(`La fecha «${label}» no es válida`, 400);
  }
  return date;
}

/** Filtros de la lista de devoluciones (query string). Lo desconocido se rechaza con un mensaje claro. */
export function parseReturnListFilters(query: Record<string, unknown>): ReturnListFilters {
  const from = queryDate(query.from, 'desde');
  const to = queryDate(query.to, 'hasta');
  if (from && to && from > to) throw new AppError('La fecha «desde» no puede ser posterior a «hasta»', 400);
  const reason = query.reason === undefined || query.reason === '' ? null : query.reason;
  if (reason !== null && !RETURN_REASONS.includes(reason as SupplierReturnReason)) {
    throw new AppError('Motivo no válido', 400);
  }
  const status = query.status === undefined || query.status === '' ? null : query.status;
  if (status !== null && status !== 'pending' && status !== 'closed') throw new AppError('Estado no válido', 400);
  return {
    search: typeof query.search === 'string' ? query.search.trim() : '',
    from,
    to,
    createdById: typeof query.createdById === 'string' && query.createdById ? query.createdById : null,
    reason: reason as SupplierReturnReason | null,
    status: status as 'pending' | 'closed' | null,
  };
}

/**
 * El where de Prisma para esos filtros. El motivo mira cada producto y, en
 * las devoluciones antiguas (línea sin motivo propio), el motivo general: así
 * «vencidos» encuentra también una devolución mixta con un solo vencido.
 */
export function returnListWhere(filters: ReturnListFilters): Prisma.SupplierReturnWhereInput {
  const and: Prisma.SupplierReturnWhereInput[] = [];
  if (filters.search) {
    and.push({ OR: [
      { supplierName: { contains: filters.search, mode: 'insensitive' } },
      { note: { contains: filters.search, mode: 'insensitive' } },
      { items: { some: { product: { name: { contains: filters.search, mode: 'insensitive' } } } } },
    ] });
  }
  if (filters.from || filters.to) {
    and.push({ returnDate: { ...(filters.from && { gte: filters.from }), ...(filters.to && { lte: filters.to }) } });
  }
  if (filters.createdById) and.push({ createdById: filters.createdById });
  if (filters.reason) {
    and.push({ OR: [
      { items: { some: { reason: filters.reason } } },
      { reason: filters.reason, items: { some: { reason: null } } },
    ] });
  }
  if (filters.status === 'pending') and.push({ followups: { none: {} } });
  if (filters.status === 'closed') and.push({ followups: { some: {} } });
  return and.length ? { AND: and } : {};
}
