import { Prisma } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import { descriptionKey } from '../../utils/textKey';

export const MAX_PURCHASE_ITEMS = 200;
export const MAX_ITEM_QUANTITY = 100_000;

/**
 * Comprobantes que respaldan mercadería que entra. Una nota de crédito o de
 * débito corrige una factura anterior: si se ligara a una compra, sus líneas
 * (lo que salió o se descontó) se registrarían como stock que llegó.
 */
export const PURCHASE_DOCUMENT_TYPES = ['Factura', 'Boleta'] as const;
export const NOT_A_PURCHASE_DOCUMENT_MESSAGE =
  'Una nota de crédito o débito no suma stock. Si devolviste productos al proveedor, regístralo en Devoluciones.';

export const INVOICE_ALREADY_USED_MESSAGE = 'Esa factura ya está ligada a otra compra';
export const PURCHASE_HAS_INVOICE_MESSAGE = 'Esta compra ya tiene su factura: no se puede cambiar por otra.';

export interface PurchaseItemInput {
  productId: string;
  quantity: number;
}

/** Cómo escribió el proveedor una línea de la factura → el producto que la persona eligió. */
export interface PurchaseAliasInput {
  description: string;
  productId: string;
}

export interface PurchaseInput {
  purchaseDate: Date;
  invoiceId: string | null;
  note: string | null;
  items: PurchaseItemInput[];
  clientRequestId?: string | null;
  aliases?: PurchaseAliasInput[];
}

/** Fecha 'YYYY-MM-DD' (sin hora) y no futura. */
export function parsePurchaseDate(value: unknown, label = 'compra'): Date {
  if (value === undefined || value === null || value === '') {
    const today = new Date();
    return new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`Ingresa una fecha de ${label} válida`, 400);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError(`Ingresa una fecha de ${label} válida`, 400);
  }
  // Un día de margen por la zona horaria de la clínica.
  if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    throw new AppError(`La fecha de ${label} no puede ser futura`, 400);
  }
  return date;
}

export function parsePurchaseItems(value: unknown): PurchaseItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Agrega al menos un producto a la compra', 400);
  if (value.length > MAX_PURCHASE_ITEMS) throw new AppError(`Máximo ${MAX_PURCHASE_ITEMS} productos por compra`, 400);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    const position = i + 1;
    const item = (raw ?? {}) as Record<string, unknown>;
    if (typeof item.productId !== 'string' || !item.productId) throw new AppError(`Línea ${position}: falta el producto`, 400);
    if (seen.has(item.productId)) throw new AppError(`Línea ${position}: el producto está repetido`, 400);
    seen.add(item.productId);
    const quantity = typeof item.quantity === 'string' && item.quantity.trim() !== '' ? Number(item.quantity) : item.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
      throw new AppError(`Línea ${position}: la cantidad debe ser un entero entre 1 y ${MAX_ITEM_QUANTITY}`, 400);
    }
    return { productId: item.productId, quantity };
  });
}

/**
 * Identificador que la pantalla genera al abrir el formulario y repite en
 * cada intento. Opcional para no romper clientes viejos.
 */
export function parseClientRequestId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length < 8 || value.length > 64 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new AppError('Identificador de registro inválido: recarga la página e intenta de nuevo', 400);
  }
  return value;
}

/**
 * Las correspondencias «línea de la factura → producto» que se van a recordar.
 * Son sólo una ayuda para la próxima factura: nunca deben impedir registrar la
 * compra, así que lo que no sirve se descarta en silencio (sin factura, sin
 * texto comparable, un producto que no está en la compra) en vez de dar error.
 * Si la misma descripción viene dos veces, vale la última elección.
 */
export function parsePurchaseAliases(
  value: unknown,
  items: PurchaseItemInput[],
  hasInvoice: boolean,
): { descriptionKey: string; productId: string }[] {
  if (!hasInvoice || !Array.isArray(value)) return [];
  const inPurchase = new Set(items.map(item => item.productId));
  const byKey = new Map<string, string>();
  for (const raw of value.slice(0, MAX_PURCHASE_ITEMS)) {
    const alias = (raw ?? {}) as Record<string, unknown>;
    if (typeof alias.description !== 'string' || typeof alias.productId !== 'string') continue;
    if (!inPurchase.has(alias.productId)) continue;
    const key = descriptionKey(alias.description);
    if (!key) continue;
    byKey.delete(key);
    byKey.set(key, alias.productId);
  }
  return [...byKey].map(([key, productId]) => ({ descriptionKey: key, productId }));
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function parseFilterDate(value: unknown, label: string): Date | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const date = typeof value === 'string' && YMD.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError(`Fecha «${label}» inválida`, 400);
  }
  return date;
}

/**
 * Filtros de la lista de Compras. Las fechas son la fecha de compra (sin hora,
 * guardada como medianoche UTC), así que se comparan tal cual, sin zona horaria.
 * La búsqueda en el emisor de la factura sólo se añade si la persona ve
 * Facturas (si no, leer registered_invoices fallaría por privilegios).
 */
export function buildPurchaseListWhere(query: Record<string, unknown>, canSeeInvoices: boolean): Prisma.PurchaseWhereInput {
  const and: Prisma.PurchaseWhereInput[] = [];
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
  if (search) {
    and.push({
      OR: [
        { note: { contains: search, mode: 'insensitive' } },
        { items: { some: { product: { name: { contains: search, mode: 'insensitive' } } } } },
        { items: { some: { product: { brand: { contains: search, mode: 'insensitive' } } } } },
        ...(canSeeInvoices ? [{ invoice: { issuerName: { contains: search, mode: 'insensitive' as const } } }] : []),
      ],
    });
  }
  const from = parseFilterDate(query.from, 'desde');
  const to = parseFilterDate(query.to, 'hasta');
  if (from && to && from > to) throw new AppError('La fecha «desde» no puede ser posterior a «hasta»', 400);
  if (from || to) and.push({ purchaseDate: { ...(from && { gte: from }), ...(to && { lte: to }) } });

  if (typeof query.createdById === 'string' && query.createdById.trim()) {
    and.push({ createdById: query.createdById.trim() });
  }
  if (query.invoice === 'with') and.push({ invoiceId: { not: null } });
  else if (query.invoice === 'without') and.push({ invoiceId: null });
  else if (query.invoice !== undefined && query.invoice !== '') {
    throw new AppError('Filtro de factura inválido', 400);
  }
  return and.length ? { AND: and } : {};
}

interface InvoiceForPurchase {
  category: string;
  documentType: string;
  purchase: { id: string } | null;
}

/** La factura puede respaldar una compra: de Productos, Factura o Boleta, y sin otra compra. */
export function assertInvoiceUsableForPurchase(invoice: InvoiceForPurchase | null, purchaseId?: string): asserts invoice is InvoiceForPurchase {
  if (!invoice) throw new AppError('La factura no existe o no tienes acceso a ella', 404);
  if (invoice.category !== 'products') throw new AppError('La factura debe ser de tipo Productos', 400);
  if (!(PURCHASE_DOCUMENT_TYPES as readonly string[]).includes(invoice.documentType)) {
    throw new AppError(NOT_A_PURCHASE_DOCUMENT_MESSAGE, 400);
  }
  if (invoice.purchase && invoice.purchase.id !== purchaseId) throw new AppError(INVOICE_ALREADY_USED_MESSAGE, 409);
}

const invoiceCheckSelect = {
  category: true,
  documentType: true,
  issuerRuc: true,
  purchase: { select: { id: true } },
} as const;

/**
 * Registra una compra dentro de una transacción: la compra, sus líneas, suma
 * el stock de cada producto y deja una entrada "Compra" ligada a cada línea.
 *
 * La factura (si hay) debe ser de Productos, Factura o Boleta, y no estar
 * ligada a otra compra; la base garantiza categoría y unicidad (trigger y
 * unique), esto da un mensaje claro y cubre el tipo de comprobante.
 *
 * En la misma transacción recuerda cómo escribe el proveedor (RUC de la
 * factura) cada producto, para proponerlo solo en su próxima factura.
 */
export async function registerPurchase(
  tx: Prisma.TransactionClient,
  input: PurchaseInput,
  userId: string,
) {
  let issuerRuc: string | null = null;
  if (input.invoiceId) {
    const invoice = await tx.registeredInvoice.findUnique({ where: { id: input.invoiceId }, select: invoiceCheckSelect });
    assertInvoiceUsableForPurchase(invoice);
    issuerRuc = (invoice as { issuerRuc?: string }).issuerRuc ?? null;
  }

  const products = await tx.product.findMany({
    where: { id: { in: input.items.map(i => i.productId) } },
    select: { id: true },
  });
  if (products.length !== input.items.length) throw new AppError('Uno de los productos ya no existe', 404);

  // La compra se crea antes de tocar stock: si otro envío con la misma clave
  // (o la misma factura) gana la carrera, el unique falla aquí y no se movió nada.
  const purchase = await tx.purchase.create({
    data: {
      purchaseDate: input.purchaseDate,
      invoiceId: input.invoiceId,
      note: input.note,
      createdById: userId,
      clientRequestId: input.clientRequestId ?? null,
    },
  });

  for (const item of input.items) {
    const line = await tx.purchaseItem.create({
      data: { purchaseId: purchase.id, productId: item.productId, quantity: item.quantity },
      select: { id: true },
    });
    // update devuelve el stock ya sumado; la fila queda bloqueada hasta el
    // commit, así que stockAfter es exacto aunque haya otra compra en paralelo.
    const { stock } = await tx.product.update({
      where: { id: item.productId },
      data: { stock: { increment: item.quantity } },
      select: { stock: true },
    });
    await tx.inventoryMovement.create({
      data: {
        productId: item.productId,
        type: 'in',
        reason: 'purchase',
        quantity: item.quantity,
        stockAfter: stock,
        note: input.note,
        createdById: userId,
        purchaseItemId: line.id,
      },
    });
  }

  if (issuerRuc) {
    const aliases = parsePurchaseAliases(input.aliases, input.items, true);
    for (const alias of aliases) {
      // Si la persona eligió otro producto para la misma descripción, la
      // última elección reemplaza a la anterior.
      await tx.productInvoiceAlias.upsert({
        where: { issuerRuc_descriptionKey: { issuerRuc, descriptionKey: alias.descriptionKey } },
        create: { issuerRuc, descriptionKey: alias.descriptionKey, productId: alias.productId, updatedById: userId },
        update: { productId: alias.productId, updatedById: userId },
      });
    }
  }

  return purchase;
}

/**
 * Liga a una compra ya registrada la factura que llegó después. Sólo llena
 * invoice_id cuando está vacío: no toca líneas, stock ni movimientos (el
 * trigger purchases_only_link_invoice lo garantiza también en la base).
 */
export async function attachInvoiceToPurchase(tx: Prisma.TransactionClient, purchaseId: string, invoiceId: string) {
  const purchase = await tx.purchase.findUnique({ where: { id: purchaseId }, select: { id: true, invoiceId: true } });
  if (!purchase) throw new AppError('Compra no encontrada', 404);
  if (purchase.invoiceId) throw new AppError(PURCHASE_HAS_INVOICE_MESSAGE, 409);

  const invoice = await tx.registeredInvoice.findUnique({ where: { id: invoiceId }, select: invoiceCheckSelect });
  assertInvoiceUsableForPurchase(invoice, purchaseId);

  // Condicional: si otra persona ligó una factura entre la lectura y esta
  // escritura, la fila ya no cumple el where y no se pisa.
  const { count } = await tx.purchase.updateMany({ where: { id: purchaseId, invoiceId: null }, data: { invoiceId } });
  if (count === 0) throw new AppError(PURCHASE_HAS_INVOICE_MESSAGE, 409);
}

const errorText = (error: unknown): string => {
  if (!(error instanceof Error)) return '';
  const meta = (error as { meta?: unknown }).meta;
  return `${error.message} ${meta ? JSON.stringify(meta) : ''}`;
};

/** ¿El error es el unique de (persona, clientRequestId)? Un reintento que llegó a la vez. */
export function isClientRequestConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const text = errorText(error);
  return text.includes('client_request') || text.includes('clientRequestId');
}

/**
 * Traduce los errores de la base propios de compras a mensajes para la persona.
 * Se reconocen por el texto (nombre de columna o del RAISE del trigger) y no
 * por la forma de `meta`, que cambia según el adaptador de Prisma.
 */
export function purchaseDbError(error: unknown): AppError | null {
  const text = errorText(error);
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    if (text.includes('invoice')) return new AppError(INVOICE_ALREADY_USED_MESSAGE, 409);
  }
  if (text.includes('INVOICE_NOT_PRODUCTS')) return new AppError('La factura debe ser de tipo Productos', 400);
  if (text.includes('PURCHASE_INVOICE_ALREADY_LINKED')) return new AppError(PURCHASE_HAS_INVOICE_MESSAGE, 409);
  if (text.includes('PURCHASE_IMMUTABLE')) {
    return new AppError('Una compra registrada no se modifica: sólo se le puede adjuntar la factura que le falta.', 409);
  }
  return null;
}
