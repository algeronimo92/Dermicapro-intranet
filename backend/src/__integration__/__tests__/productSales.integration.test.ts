import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppError } from '../../middlewares/errorHandler';
import {
  COMMISSION_PER_UNIT_SETTING,
  SaleInput,
  StockShortageError,
  advanceCommissions,
  sellProducts,
  voidProductSale,
} from '../../services/productSales/productSales.service';

/**
 * Venta de productos contra PostgreSQL real: el stock baja con su movimiento,
 * dos ventas a la vez no venden la última unidad dos veces, anular devuelve el
 * stock una sola vez, la venta no se edita y sólo el personal de cabina
 * recibe los privilegios.
 *
 * Necesitan DATABASE_URL de una base migrada. Los datos de apoyo se crean con
 * ids al azar y se borran al final. Sin conexión se saltan y lo dicen; en CI
 * (variable CI) fallan.
 */

let prisma: PrismaClient | null = null;
let skipReason: string | null = null;

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_target, property) => (prisma as unknown as Record<string | symbol, unknown>)[property] }),
}));

async function connect(): Promise<PrismaClient | null> {
  const url = process.env.DATABASE_URL;
  const fail = (reason: string) => {
    if (process.env.CI) throw new Error(`Prueba de integración sin base en CI: ${reason}`);
    skipReason = reason;
    return null;
  };
  if (!url) return fail('no hay DATABASE_URL');
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, connectionTimeoutMillis: 3000 }) });
  try {
    await client.$queryRaw`SELECT 1`;
  } catch (error) {
    await client.$disconnect().catch(() => undefined);
    return fail(`no se pudo conectar (${(error as Error).message})`);
  }
  return client;
}

const dbIt = (name: string, fn: (db: PrismaClient) => Promise<void>, timeout = 20_000) =>
  it(name, async () => {
    if (!prisma) {
      console.warn(`[integración] SALTADA «${name}»: ${skipReason}`);
      return;
    }
    await fn(prisma);
  }, timeout);

const assistantId = randomUUID();
const adminId = randomUUID();
const productIds: string[] = [];
const assistant = { id: assistantId, roleName: 'assistant' };
const admin = { id: adminId, roleName: 'admin' };
let previousSetting: string | null = null;

async function product(db: PrismaClient, data: { stock: number; price?: number | null; kind?: 'retail' | 'supply'; active?: boolean }) {
  const id = randomUUID();
  await db.product.create({
    data: {
      id,
      name: `Producto ${id.slice(0, 6)}`,
      kind: data.kind ?? 'retail',
      salePrice: data.price === undefined ? 45 : data.price,
      stock: data.stock,
      isActive: data.active ?? true,
      createdById: adminId,
    },
  });
  productIds.push(id);
  return id;
}

const sale = (items: { productId: string; quantity: number }[], payments: { method: 'cash' | 'yape'; cents: number }[], extra: Partial<SaleInput> = {}): SaleInput => ({
  items,
  payments,
  patientId: null,
  customerName: null,
  note: null,
  sellerId: null,
  clientRequestId: null,
  ...extra,
});

async function rejection(run: () => Promise<unknown>): Promise<{ status: number; message: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { status: error.statusCode, message: error.message };
  }
}

const stockOf = async (db: PrismaClient, id: string) => (await db.product.findUniqueOrThrow({ where: { id } })).stock;

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  const role = await prisma.role.upsert({
    where: { name: 'assistant' },
    update: {},
    create: { name: 'assistant', displayName: 'Asistente' },
  });
  await prisma.user.createMany({
    data: [
      { id: assistantId, email: `${assistantId}@integracion.test`, passwordHash: 'x', firstName: 'Estefany', lastName: 'Asistente', roleId: role.id },
      { id: adminId, email: `${adminId}@integracion.test`, passwordHash: 'x', firstName: 'Ana', lastName: 'Admin' },
    ],
  });
  const setting = await prisma.systemSetting.findUnique({ where: { key: COMMISSION_PER_UNIT_SETTING } });
  previousSetting = setting?.value ?? null;
  await prisma.systemSetting.deleteMany({ where: { key: COMMISSION_PER_UNIT_SETTING } });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const sales = { items: { some: { productId: { in: productIds } } } };
  await prisma.productSaleCommission.deleteMany({ where: { saleItem: { productId: { in: productIds } } } });
  await prisma.inventoryMovement.deleteMany({ where: { productId: { in: productIds } } });
  await prisma.productSalePayment.deleteMany({ where: { sale: sales } });
  const saleIds = (await prisma.productSale.findMany({ where: sales, select: { id: true } })).map(s => s.id);
  await prisma.productSaleItem.deleteMany({ where: { saleId: { in: saleIds } } });
  await prisma.productSale.deleteMany({ where: { id: { in: saleIds } } });
  await prisma.product.deleteMany({ where: { id: { in: productIds } } });
  await prisma.systemSetting.deleteMany({ where: { key: COMMISSION_PER_UNIT_SETTING } });
  if (previousSetting !== null) {
    await prisma.systemSetting.create({ data: { key: COMMISSION_PER_UNIT_SETTING, value: previousSetting } });
  }
  await prisma.user.deleteMany({ where: { id: { in: [assistantId, adminId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('vender', () => {
  dbIt('baja el stock con su salida, guarda los pagos y la comisión de S/ 5 por unidad', async (db) => {
    const cream = await product(db, { stock: 10, price: 45 });
    const sunscreen = await product(db, { stock: 4, price: 80.5 });

    const created = await db.$transaction(tx => sellProducts(tx, sale(
      [{ productId: cream, quantity: 2 }, { productId: sunscreen, quantity: 1 }],
      [{ method: 'cash', cents: 10_000 }, { method: 'yape', cents: 7_050 }],
    ), assistant));

    expect(created.total.toNumber()).toBe(170.5);
    expect(created.sellerId).toBe(assistantId);
    expect(await stockOf(db, cream)).toBe(8);
    expect(await stockOf(db, sunscreen)).toBe(3);

    const items = await db.productSaleItem.findMany({
      where: { saleId: created.id },
      include: { movements: true, commission: true },
    });
    const creamLine = items.find(i => i.productId === cream)!;
    expect(creamLine.unitPrice.toNumber()).toBe(45);
    expect(creamLine.movements).toEqual([expect.objectContaining({ type: 'out', reason: 'sale', quantity: 2, stockAfter: 8 })]);
    expect(creamLine.commission).toEqual(expect.objectContaining({ sellerId: assistantId, quantity: 2, status: 'pending' }));
    expect(creamLine.commission!.amount.toNumber()).toBe(10);
    expect(items.find(i => i.productId === sunscreen)!.commission!.amount.toNumber()).toBe(5);

    const payments = await db.productSalePayment.findMany({ where: { saleId: created.id } });
    expect(payments.map(p => [p.method, p.amount.toNumber()]).sort()).toEqual([['cash', 100], ['yape', 70.5]]);
  });

  dbIt('sin stock suficiente no vende nada y dice qué falta', async (db) => {
    const a = await product(db, { stock: 1 });
    const b = await product(db, { stock: 5 });
    const error = await db.$transaction(tx => sellProducts(tx, sale(
      [{ productId: a, quantity: 2 }, { productId: b, quantity: 1 }],
      [{ method: 'cash', cents: 13_500 }],
    ), assistant)).catch(e => e);
    expect(error).toBeInstanceOf(StockShortageError);
    expect((error as StockShortageError).shortages).toEqual([expect.objectContaining({ productId: a, requested: 2, stock: 1 })]);
    expect(await stockOf(db, a)).toBe(1);
    expect(await stockOf(db, b)).toBe(5);
  });

  dbIt('sin fiado: lo pagado debe ser exactamente el total', async (db) => {
    const p = await product(db, { stock: 5, price: 45 });
    const short = await rejection(() => db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_000 }]), assistant)));
    expect(short).toEqual({ status: 400, message: expect.stringContaining('Falta cobrar S/ 5.00') });
    const over = await rejection(() => db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 5_000 }]), assistant)));
    expect(over).toEqual({ status: 400, message: expect.stringContaining('superan el total') });
    expect(await stockOf(db, p)).toBe(5);
  });

  dbIt('no vende insumos, productos desactivados ni sin precio', async (db) => {
    const supply = await product(db, { stock: 5, kind: 'supply' });
    const inactive = await product(db, { stock: 5, active: false });
    const noPrice = await product(db, { stock: 5, price: null });
    for (const id of [supply, inactive, noPrice]) {
      const result = await rejection(() => db.$transaction(tx => sellProducts(tx, sale([{ productId: id, quantity: 1 }], [{ method: 'cash', cents: 4_500 }]), assistant)));
      expect(result?.status).toBe(400);
    }
  });

  dbIt('dos ventas a la vez de la última unidad: sólo una pasa', async (db) => {
    const last = await product(db, { stock: 1, price: 45 });
    const attempt = () => db.$transaction(tx => sellProducts(tx, sale([{ productId: last, quantity: 1 }], [{ method: 'cash', cents: 4_500 }]), assistant));
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(StockShortageError);
    expect(await stockOf(db, last)).toBe(0);
  });

  dbIt('sólo administración vende a nombre de otra persona', async (db) => {
    const p = await product(db, { stock: 5 });
    const forOther = await rejection(() => db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_500 }], { sellerId: adminId }), assistant)));
    expect(forOther?.status).toBe(403);
    const created = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_500 }], { sellerId: assistantId }), admin));
    expect(created.sellerId).toBe(assistantId);
    expect(created.createdById).toBe(adminId);
  });

  dbIt('la comisión usa el monto configurado de ese día', async (db) => {
    const p = await product(db, { stock: 5 });
    await db.systemSetting.create({ data: { key: COMMISSION_PER_UNIT_SETTING, value: '3.5' } });
    try {
      const created = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 2 }], [{ method: 'cash', cents: 9_000 }]), assistant));
      const commission = await db.productSaleCommission.findFirstOrThrow({ where: { saleItem: { saleId: created.id } } });
      expect(commission.amountPerUnit.toNumber()).toBe(3.5);
      expect(commission.amount.toNumber()).toBe(7);
      // En 0 no se paga comisión: no se crea la fila.
      await db.systemSetting.update({ where: { key: COMMISSION_PER_UNIT_SETTING }, data: { value: '0' } });
      const free = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_500 }]), assistant));
      expect(await db.productSaleCommission.count({ where: { saleItem: { saleId: free.id } } })).toBe(0);
    } finally {
      await db.systemSetting.deleteMany({ where: { key: COMMISSION_PER_UNIT_SETTING } });
    }
  });
});

describe('anular', () => {
  dbIt('devuelve el stock una sola vez y cancela la comisión pendiente', async (db) => {
    const p = await product(db, { stock: 6 });
    const created = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 3 }], [{ method: 'cash', cents: 13_500 }]), assistant));
    expect(await stockOf(db, p)).toBe(3);

    await db.$transaction(tx => voidProductSale(tx, created.id, 'Se registró por error', adminId));
    expect(await stockOf(db, p)).toBe(6);
    const back = await db.inventoryMovement.findFirstOrThrow({ where: { productId: p, reason: 'sale_void' } });
    expect(back).toEqual(expect.objectContaining({ type: 'in', quantity: 3, stockAfter: 6 }));
    const commission = await db.productSaleCommission.findFirstOrThrow({ where: { saleItem: { saleId: created.id } } });
    expect(commission).toEqual(expect.objectContaining({ status: 'cancelled', systemCancelReason: 'sale_voided' }));

    const again = await rejection(() => db.$transaction(tx => voidProductSale(tx, created.id, 'Otra vez', adminId)));
    expect(again?.status).toBe(409);
    expect(await stockOf(db, p)).toBe(6);
  });

  dbIt('con la comisión ya aprobada no se anula', async (db) => {
    const p = await product(db, { stock: 2 });
    const created = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_500 }]), assistant));
    const commission = await db.productSaleCommission.findFirstOrThrow({ where: { saleItem: { saleId: created.id } } });
    await db.$transaction(tx => advanceCommissions(tx, [commission.id], 'approved', adminId));

    const result = await rejection(() => db.$transaction(tx => voidProductSale(tx, created.id, 'Error', adminId)));
    expect(result?.status).toBe(409);
    expect(await stockOf(db, p)).toBe(1);
  });

  dbIt('pagar sólo comisiones aprobadas', async (db) => {
    const p = await product(db, { stock: 2 });
    const created = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_500 }]), assistant));
    const commission = await db.productSaleCommission.findFirstOrThrow({ where: { saleItem: { saleId: created.id } } });
    const early = await rejection(() => db.$transaction(tx => advanceCommissions(tx, [commission.id], 'paid', adminId)));
    expect(early?.status).toBe(409);
    await db.$transaction(tx => advanceCommissions(tx, [commission.id], 'approved', adminId));
    await db.$transaction(tx => advanceCommissions(tx, [commission.id], 'paid', adminId));
    expect((await db.productSaleCommission.findUniqueOrThrow({ where: { id: commission.id } })).status).toBe('paid');
  });
});

describe('la base protege la venta', () => {
  dbIt('una venta registrada no se edita: sólo se anula', async (db) => {
    const p = await product(db, { stock: 3 });
    const created = await db.$transaction(tx => sellProducts(tx, sale([{ productId: p, quantity: 1 }], [{ method: 'cash', cents: 4_500 }]), assistant));
    await expect(db.productSale.update({ where: { id: created.id }, data: { total: 1 } })).rejects.toThrow(/PRODUCT_SALE_IMMUTABLE/);
    const item = await db.productSaleItem.findFirstOrThrow({ where: { saleId: created.id } });
    await expect(db.productSaleItem.update({ where: { id: item.id }, data: { quantity: 5 } })).rejects.toThrow(/PRODUCT_SALE_IMMUTABLE/);
    // Ni con saldo a favor, ni con una línea que no cuadra.
    await expect(db.productSalePayment.create({ data: { saleId: created.id, method: 'account_credit', amount: 1 } })).rejects.toThrow(/no_account_credit/);
  });

  dbIt('vende el personal de cabina; ventas no tiene acceso', async (db) => {
    const rows = await db.$queryRaw<{ role: string; sell: boolean; stock: boolean; sequence: boolean }[]>`
      SELECT r.role,
        has_table_privilege(r.role, 'product_sales', 'INSERT') AS sell,
        has_table_privilege(r.role, 'products', 'UPDATE') AS stock,
        has_sequence_privilege(r.role, 'product_sales_sale_number_seq', 'USAGE') AS sequence
      FROM unnest(ARRAY['app_medical_staff', 'app_assistant', 'app_sales', 'app_accountant']) AS r(role)
      WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role)`;
    const byRole = Object.fromEntries(rows.map(r => [r.role, r]));
    expect(byRole.app_medical_staff).toEqual(expect.objectContaining({ sell: true, stock: true }));
    expect(byRole.app_assistant).toEqual(expect.objectContaining({ sell: true, stock: true }));
    expect(byRole.app_sales).toEqual(expect.objectContaining({ sell: false, stock: false }));
    expect(byRole.app_accountant).toEqual(expect.objectContaining({ sell: false }));
    // Nadie de la aplicación anula: eso es de administración (dueño de las tablas).
    const voiders = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_roles
      WHERE rolname LIKE 'app\\_%' AND has_table_privilege(rolname, 'product_sales', 'UPDATE')`;
    expect(voiders[0].n).toBe(0);
  });
});
