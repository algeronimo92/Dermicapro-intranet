import { PaymentMethod, Prisma } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import { ROLES } from '../../constants/roles';
import { clinicDayStartUtc, shiftDateKey } from '../../utils/dateUtils';

/**
 * Venta de productos, separada de los servicios: no toca payments, órdenes de
 * pago, saldo a favor ni la tabla commissions.
 *
 * Reglas de la dueña (2026-12-03):
 * - se cobra completa en el momento (sin fiado), con uno o varios métodos;
 * - siempre al precio del catálogo (sin descuentos): el servidor lee el precio
 *   de la base e ignora cualquier precio que mande la pantalla;
 * - sin boleta ni comprobante;
 * - el vendedor gana S/ X por unidad vendida (system_settings
 *   product_sale_commission_per_unit, 5 por defecto);
 * - vende el personal de cabina (admin, médico, asistente); ventas no.
 */

export const MAX_SALE_ITEMS = 50;
export const MAX_SALE_QUANTITY = 999;
export const MAX_SALE_PAYMENTS = 5;
export const MAX_NOTE = 300;
export const MAX_CUSTOMER_NAME = 100;
export const MAX_VOID_REASON = 500;

export const COMMISSION_PER_UNIT_SETTING = 'product_sale_commission_per_unit';
export const DEFAULT_COMMISSION_PER_UNIT = 5;

/** Quién puede ser el vendedor de una venta (gana la comisión). */
export const SELLER_ROLES: readonly string[] = [ROLES.ADMIN, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT];

/** Métodos de pago de una venta: nunca saldo a favor (eso es de los tratamientos). */
export const SALE_PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'card', 'transfer', 'yape', 'plin'];

export const SALE_VOIDED_REASON = 'sale_voided';

export interface SaleItemInput {
  productId: string;
  quantity: number;
}

export interface SalePaymentInput {
  method: PaymentMethod;
  /** En céntimos, para sumar sin errores de coma flotante. */
  cents: number;
}

export interface SaleInput {
  items: SaleItemInput[];
  payments: SalePaymentInput[];
  patientId: string | null;
  customerName: string | null;
  note: string | null;
  sellerId: string | null;
  clientRequestId: string | null;
}

/** Producto que no alcanza: la pantalla lo marca para corregir la cantidad. */
export interface StockShortage {
  productId: string;
  name: string;
  requested: number;
  stock: number;
}

export class StockShortageError extends AppError {
  constructor(public readonly shortages: StockShortage[]) {
    super(
      shortages.length === 1
        ? `No hay stock suficiente de «${shortages[0].name}»: quedan ${shortages[0].stock}.`
        : `No hay stock suficiente de ${shortages.length} productos. Revisa las cantidades.`,
      409,
    );
  }
}

// ============================================
// Lectura de la petición
// ============================================

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

function optionalText(value: unknown, max: number, label: string): string | null {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') throw new AppError(`${label} debe ser texto`, 400);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw new AppError(`${label} admite hasta ${max} caracteres`, 400);
  return text;
}

function optionalId(value: unknown, label: string): string | null {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || value.length > 64) throw new AppError(`${label} no es válido`, 400);
  return value;
}

/** Monto en soles (número o texto, hasta 2 decimales) → céntimos. */
export function toCents(value: unknown, label: string): number {
  const raw = typeof value === 'string' && value.trim() !== '' ? value.trim() : value;
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new AppError(`${label}: el monto debe ser mayor que 0`, 400);
  const cents = Math.round(n * 100);
  if (Math.abs(cents - n * 100) > 1e-6) throw new AppError(`${label}: el monto admite hasta 2 decimales`, 400);
  if (cents > 99_999_999) throw new AppError(`${label}: el monto es demasiado grande`, 400);
  return cents;
}

export const centsToSoles = (cents: number) => (cents / 100).toFixed(2);
const decimalToCents = (value: Prisma.Decimal | string | number) => Math.round(Number(value.toString()) * 100);

export function parseSaleItems(value: unknown): SaleItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Agrega al menos un producto a la venta', 400);
  if (value.length > MAX_SALE_ITEMS) throw new AppError(`Máximo ${MAX_SALE_ITEMS} productos por venta`, 400);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    const position = i + 1;
    const item = (raw ?? {}) as Record<string, unknown>;
    if (typeof item.productId !== 'string' || !item.productId) throw new AppError(`Línea ${position}: falta el producto`, 400);
    if (seen.has(item.productId)) throw new AppError(`Línea ${position}: el producto está repetido`, 400);
    seen.add(item.productId);
    const quantity = typeof item.quantity === 'string' && item.quantity.trim() !== '' ? Number(item.quantity) : item.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_SALE_QUANTITY) {
      throw new AppError(`Línea ${position}: la cantidad debe ser un entero entre 1 y ${MAX_SALE_QUANTITY}`, 400);
    }
    return { productId: item.productId, quantity };
  });
}

export function parseSalePayments(value: unknown): SalePaymentInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Indica cómo se pagó la venta', 400);
  if (value.length > MAX_SALE_PAYMENTS) throw new AppError(`Máximo ${MAX_SALE_PAYMENTS} pagos por venta`, 400);
  return value.map((raw, i) => {
    const position = i + 1;
    const payment = (raw ?? {}) as Record<string, unknown>;
    if (payment.method === 'account_credit') {
      throw new AppError('Los productos no se pagan con saldo a favor', 400);
    }
    if (!SALE_PAYMENT_METHODS.includes(payment.method as PaymentMethod)) {
      throw new AppError(`Pago ${position}: el método de pago no es válido`, 400);
    }
    return { method: payment.method as PaymentMethod, cents: toCents(payment.amount, `Pago ${position}`) };
  });
}

export function parseClientRequestId(value: unknown): string | null {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || value.length < 8 || value.length > 64 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new AppError('Identificador de registro inválido: recarga la página e intenta de nuevo', 400);
  }
  return value;
}

export function parseSaleInput(body: Record<string, unknown>): SaleInput {
  // Sin descuentos: un precio o descuento enviado por la pantalla se rechaza
  // en vez de ignorarse en silencio (el cliente creería que se aplicó).
  if (!isBlank(body.discount)) throw new AppError('Las ventas de productos no tienen descuentos', 400);
  const items = parseSaleItems(body.items);
  const rawItems = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
  if (rawItems.some(item => item && (!isBlank(item.discount) || !isBlank(item.unitPrice)))) {
    throw new AppError('El precio es siempre el del catálogo: las ventas de productos no tienen descuentos', 400);
  }
  return {
    items,
    payments: parseSalePayments(body.payments),
    patientId: optionalId(body.patientId, 'El paciente'),
    customerName: optionalText(body.customerName, MAX_CUSTOMER_NAME, 'El nombre del cliente'),
    note: optionalText(body.note, MAX_NOTE, 'La nota'),
    sellerId: optionalId(body.sellerId, 'El vendedor'),
    clientRequestId: parseClientRequestId(body.clientRequestId),
  };
}

export function parseVoidReason(value: unknown): string {
  const reason = optionalText(value, MAX_VOID_REASON, 'El motivo');
  if (!reason) throw new AppError('Indica por qué se anula la venta', 400);
  return reason;
}

// ============================================
// Configuración: comisión por unidad
// ============================================

/** S/ por unidad vendida. Un valor guardado inválido cae al de defecto. */
export async function getCommissionPerUnit(db: Prisma.TransactionClient): Promise<number> {
  const row = await db.systemSetting.findUnique({ where: { key: COMMISSION_PER_UNIT_SETTING }, select: { value: true } });
  if (!row) return DEFAULT_COMMISSION_PER_UNIT;
  const value = Number(row.value);
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : DEFAULT_COMMISSION_PER_UNIT;
}

// ============================================
// Vender
// ============================================

interface LockedProduct {
  id: string;
  name: string;
  kind: string;
  is_active: boolean;
  sale_price: Prisma.Decimal | null;
  stock: number;
}

export interface PricedLine {
  productId: string;
  quantity: number;
  unitCents: number;
  lineCents: number;
}

/**
 * Precio y stock de cada línea a partir de las filas bloqueadas. Sólo se vende
 * un producto activo, de venta (no insumo) y con precio; si falta stock en
 * alguno, se devuelven todos los que no alcanzan juntos.
 */
export function priceLines(items: SaleItemInput[], locked: LockedProduct[]): PricedLine[] {
  const byId = new Map(locked.map(p => [p.id, p]));
  const shortages: StockShortage[] = [];
  const lines = items.map(item => {
    const product = byId.get(item.productId);
    if (!product) throw new AppError('Uno de los productos ya no existe', 404);
    if (product.kind !== 'retail') throw new AppError(`«${product.name}» es un insumo de la clínica: no se vende`, 400);
    if (!product.is_active) throw new AppError(`«${product.name}» está desactivado: no se puede vender`, 400);
    const unitCents = product.sale_price === null ? 0 : decimalToCents(product.sale_price);
    if (unitCents <= 0) throw new AppError(`«${product.name}» no tiene precio de venta. Pide que lo pongan en Inventario.`, 400);
    if (product.stock < item.quantity) {
      shortages.push({ productId: product.id, name: product.name, requested: item.quantity, stock: product.stock });
    }
    return { productId: item.productId, quantity: item.quantity, unitCents, lineCents: unitCents * item.quantity };
  });
  if (shortages.length) throw new StockShortageError(shortages);
  return lines;
}

/** Sin fiado: lo pagado debe ser exactamente el total. */
export function assertPaymentsCoverTotal(payments: SalePaymentInput[], totalCents: number) {
  const paidCents = payments.reduce((sum, p) => sum + p.cents, 0);
  if (paidCents !== totalCents) {
    throw new AppError(
      paidCents < totalCents
        ? `Falta cobrar S/ ${centsToSoles(totalCents - paidCents)}: la venta se paga completa (total S/ ${centsToSoles(totalCents)}).`
        : `Los pagos (S/ ${centsToSoles(paidCents)}) superan el total de la venta (S/ ${centsToSoles(totalCents)}).`,
      400,
    );
  }
}

/** Quién gana la comisión: quien registra, o a quien elija el admin (personal de cabina activo). */
async function resolveSeller(tx: Prisma.TransactionClient, sellerId: string | null, user: { id: string; roleName?: string }) {
  if (!sellerId || sellerId === user.id) return user.id;
  if (user.roleName !== ROLES.ADMIN) throw new AppError('Sólo administración puede registrar una venta a nombre de otra persona', 403);
  const seller = await tx.user.findUnique({ where: { id: sellerId }, select: { isActive: true, role: { select: { name: true } } } });
  if (!seller || !seller.isActive) throw new AppError('El vendedor no existe o está inactivo', 400);
  if (!seller.role || !SELLER_ROLES.includes(seller.role.name)) {
    throw new AppError('El vendedor debe ser personal de cabina (médico, asistente o administración)', 400);
  }
  return sellerId;
}

/**
 * Registra una venta dentro de una transacción: bloquea los productos (en
 * orden de id, para que dos ventas a la vez no se crucen), comprueba precio y
 * stock, guarda la venta, baja el stock con una salida «Venta» por línea,
 * guarda los pagos y la comisión de cada línea.
 */
export async function sellProducts(
  tx: Prisma.TransactionClient,
  input: SaleInput,
  user: { id: string; roleName?: string },
) {
  const ids = [...input.items.map(i => i.productId)].sort();
  const locked = await tx.$queryRaw<LockedProduct[]>`
    SELECT id, name, kind::text AS kind, is_active, sale_price, stock
    FROM products WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const lines = priceLines(input.items, locked);
  const totalCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
  assertPaymentsCoverTotal(input.payments, totalCents);

  if (input.patientId) {
    const patient = await tx.patient.findUnique({ where: { id: input.patientId }, select: { id: true } });
    if (!patient) throw new AppError('El paciente no existe', 404);
  }
  const sellerId = await resolveSeller(tx, input.sellerId, user);
  const perUnit = await getCommissionPerUnit(tx);

  // La venta se crea antes de tocar stock: si otro envío con la misma clave
  // gana la carrera, el unique falla aquí y no se movió nada.
  const sale = await tx.productSale.create({
    data: {
      patientId: input.patientId,
      customerName: input.customerName,
      sellerId,
      createdById: user.id,
      total: centsToSoles(totalCents),
      note: input.note,
      clientRequestId: input.clientRequestId,
    },
  });

  for (const line of lines) {
    const item = await tx.productSaleItem.create({
      data: {
        saleId: sale.id,
        productId: line.productId,
        quantity: line.quantity,
        unitPrice: centsToSoles(line.unitCents),
        lineTotal: centsToSoles(line.lineCents),
      },
      select: { id: true },
    });
    const { stock } = await tx.product.update({
      where: { id: line.productId },
      data: { stock: { decrement: line.quantity } },
      select: { stock: true },
    });
    await tx.inventoryMovement.create({
      data: {
        productId: line.productId,
        type: 'out',
        reason: 'sale',
        quantity: line.quantity,
        stockAfter: stock,
        note: `Venta ${formatSaleNumber(sale.saleNumber)}`,
        createdById: user.id,
        productSaleItemId: item.id,
      },
    });
    if (perUnit > 0) {
      await tx.productSaleCommission.create({
        data: {
          saleItemId: item.id,
          sellerId,
          quantity: line.quantity,
          amountPerUnit: perUnit.toFixed(2),
          amount: (Math.round(perUnit * 100) * line.quantity / 100).toFixed(2),
        },
      });
    }
  }

  for (const payment of input.payments) {
    await tx.productSalePayment.create({
      data: { saleId: sale.id, method: payment.method, amount: centsToSoles(payment.cents) },
    });
  }

  return sale;
}

export const formatSaleNumber = (n: number) => `V-${String(n).padStart(6, '0')}`;

// ============================================
// Anular
// ============================================

/**
 * Anula una venta: vuelve el stock de cada línea (entrada «Venta anulada»
 * ligada a la misma línea) y cancela sus comisiones pendientes. Si una
 * comisión ya se aprobó o se pagó, no se anula: primero hay que resolverla.
 */
export async function voidProductSale(tx: Prisma.TransactionClient, saleId: string, reason: string, userId: string) {
  const [locked] = await tx.$queryRaw<{ id: string; sale_number: number; voided_at: Date | null }[]>`
    SELECT id, sale_number, voided_at FROM product_sales WHERE id = ${saleId} FOR UPDATE`;
  if (!locked) throw new AppError('Venta no encontrada', 404);
  if (locked.voided_at) throw new AppError('Esta venta ya estaba anulada', 409);

  const items = await tx.productSaleItem.findMany({
    where: { saleId },
    select: { id: true, productId: true, quantity: true, commission: { select: { id: true, status: true } } },
    orderBy: { productId: 'asc' },
  });
  const settled = items.filter(i => i.commission && (i.commission.status === 'approved' || i.commission.status === 'paid'));
  if (settled.length) {
    throw new AppError(
      'La comisión de esta venta ya fue aprobada o pagada: no se puede anular. Rechaza o resuelve la comisión primero.',
      409,
    );
  }

  await tx.$queryRaw`
    SELECT id FROM products WHERE id IN (${Prisma.join(items.map(i => i.productId))}) ORDER BY id FOR UPDATE`;

  const note = `Venta ${formatSaleNumber(locked.sale_number)} anulada`;
  for (const item of items) {
    const { stock } = await tx.product.update({
      where: { id: item.productId },
      data: { stock: { increment: item.quantity } },
      select: { stock: true },
    });
    await tx.inventoryMovement.create({
      data: {
        productId: item.productId,
        type: 'in',
        reason: 'sale_void',
        quantity: item.quantity,
        stockAfter: stock,
        note,
        createdById: userId,
        productSaleItemId: item.id,
      },
    });
  }

  await tx.productSaleCommission.updateMany({
    where: { saleItem: { saleId }, status: 'pending' },
    data: { status: 'cancelled', systemCancelReason: SALE_VOIDED_REASON },
  });

  return tx.productSale.update({
    where: { id: saleId },
    data: { voidedAt: new Date(), voidedById: userId, voidReason: reason },
  });
}

// ============================================
// Listas
// ============================================

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function parseDayKey(value: unknown, label: string): string | undefined {
  if (isBlank(value)) return undefined;
  if (typeof value !== 'string' || !YMD.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())) {
    throw new AppError(`Fecha «${label}» inválida`, 400);
  }
  return value;
}

/** Rango de días de la clínica [desde, hasta] → instantes. */
export function clinicRange(fromKey?: string, toKey?: string): { gte?: Date; lt?: Date } | undefined {
  if (fromKey && toKey && fromKey > toKey) throw new AppError('La fecha «desde» no puede ser posterior a «hasta»', 400);
  if (!fromKey && !toKey) return undefined;
  return {
    ...(fromKey && { gte: clinicDayStartUtc(fromKey) }),
    ...(toKey && { lt: clinicDayStartUtc(shiftDateKey(toKey, 1)) }),
  };
}

/** Filtros de la lista de ventas. Las anuladas se muestran salvo que se pida lo contrario. */
export function buildSaleListWhere(query: Record<string, unknown>): Prisma.ProductSaleWhereInput {
  const and: Prisma.ProductSaleWhereInput[] = [];
  const range = clinicRange(parseDayKey(query.from, 'desde'), parseDayKey(query.to, 'hasta'));
  if (range) and.push({ createdAt: range });

  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
  if (search) {
    const number = Number(search.replace(/^v-?/i, ''));
    and.push({
      OR: [
        ...(Number.isInteger(number) && number > 0 ? [{ saleNumber: number }] : []),
        { customerName: { contains: search, mode: 'insensitive' } },
        { patient: { firstName: { contains: search, mode: 'insensitive' } } },
        { patient: { lastName: { contains: search, mode: 'insensitive' } } },
        { patient: { dni: { contains: search } } },
        { items: { some: { product: { name: { contains: search, mode: 'insensitive' } } } } },
      ],
    });
  }
  if (typeof query.sellerId === 'string' && query.sellerId.trim()) and.push({ sellerId: query.sellerId.trim() });
  if (typeof query.patientId === 'string' && query.patientId.trim()) and.push({ patientId: query.patientId.trim() });
  if (typeof query.productId === 'string' && query.productId.trim()) {
    and.push({ items: { some: { productId: query.productId.trim() } } });
  }
  if (!isBlank(query.method)) {
    if (!SALE_PAYMENT_METHODS.includes(query.method as PaymentMethod)) throw new AppError('Método de pago inválido', 400);
    and.push({ payments: { some: { method: query.method as PaymentMethod } } });
  }
  if (query.status === 'voided') and.push({ voidedAt: { not: null } });
  else if (query.status === 'active') and.push({ voidedAt: null });
  else if (!isBlank(query.status)) throw new AppError('Filtro de estado inválido', 400);
  return and.length ? { AND: and } : {};
}

export const COMMISSION_STATUSES = ['pending', 'approved', 'paid', 'cancelled', 'rejected'] as const;

/** Filtros de las comisiones por productos. Quien no es admin sólo ve las suyas. */
export function buildCommissionListWhere(
  query: Record<string, unknown>,
  user: { id: string; roleName?: string },
): Prisma.ProductSaleCommissionWhereInput {
  const and: Prisma.ProductSaleCommissionWhereInput[] = [];
  if (user.roleName !== ROLES.ADMIN) and.push({ sellerId: user.id });
  else if (typeof query.sellerId === 'string' && query.sellerId.trim()) and.push({ sellerId: query.sellerId.trim() });
  if (!isBlank(query.status)) {
    if (!(COMMISSION_STATUSES as readonly string[]).includes(query.status as string)) throw new AppError('Estado inválido', 400);
    and.push({ status: query.status as (typeof COMMISSION_STATUSES)[number] });
  }
  const range = clinicRange(parseDayKey(query.from, 'desde'), parseDayKey(query.to, 'hasta'));
  if (range) and.push({ createdAt: range });
  return and.length ? { AND: and } : {};
}

// ============================================
// Comisiones: aprobar, pagar, rechazar (admin)
// ============================================

export function parseIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new AppError('Elige al menos una comisión', 400);
  if (value.length > 500) throw new AppError('Máximo 500 comisiones a la vez', 400);
  if (value.some(id => typeof id !== 'string' || !id || id.length > 64)) throw new AppError('Comisión inválida', 400);
  return [...new Set(value as string[])];
}

/**
 * Cambia el estado de varias comisiones a la vez, sólo desde el estado previo
 * esperado (pendiente → aprobada, aprobada → pagada). Si alguna ya no está en
 * ese estado, no se cambia ninguna: la lista de la pantalla quedó vieja.
 */
export async function advanceCommissions(
  tx: Prisma.TransactionClient,
  ids: string[],
  to: 'approved' | 'paid',
  userId: string,
) {
  const from = to === 'approved' ? 'pending' : 'approved';
  const now = new Date();
  const { count } = await tx.productSaleCommission.updateMany({
    where: { id: { in: ids }, status: from, saleItem: { sale: { voidedAt: null } } },
    data: to === 'approved'
      ? { status: 'approved', approvedAt: now, approvedById: userId }
      : { status: 'paid', paidAt: now, paidById: userId },
  });
  if (count !== ids.length) {
    throw new AppError(
      to === 'approved'
        ? 'Alguna comisión ya no está pendiente. Actualiza la lista y vuelve a intentarlo.'
        : 'Sólo se pagan comisiones aprobadas. Actualiza la lista y vuelve a intentarlo.',
      409,
    );
  }
  return count;
}

export async function rejectCommission(tx: Prisma.TransactionClient, id: string, reason: string) {
  const { count } = await tx.productSaleCommission.updateMany({
    where: { id, status: { in: ['pending', 'approved'] } },
    data: { status: 'rejected', rejectionReason: reason },
  });
  if (count === 0) throw new AppError('Sólo se rechaza una comisión pendiente o aprobada', 409);
}

// ============================================
// Errores de la base
// ============================================

const errorText = (error: unknown): string => {
  if (!(error instanceof Error)) return '';
  const meta = (error as { meta?: unknown }).meta;
  return `${error.message} ${meta ? JSON.stringify(meta) : ''}`;
};

export function isClientRequestConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const text = errorText(error);
  return text.includes('client_request') || text.includes('clientRequestId');
}

export function productSaleDbError(error: unknown): AppError | null {
  const text = errorText(error);
  if (text.includes('PRODUCT_SALE_ALREADY_VOIDED')) return new AppError('Esta venta ya estaba anulada', 409);
  if (text.includes('PRODUCT_SALE_IMMUTABLE')) return new AppError('Una venta registrada no se modifica, sólo se anula', 409);
  return null;
}
