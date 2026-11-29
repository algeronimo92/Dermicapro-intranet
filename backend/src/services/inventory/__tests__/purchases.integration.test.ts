/**
 * Compras contra un PostgreSQL real: el formato de los errores (P2002 y RAISE
 * de los triggers) depende del adaptador de Prisma, y los mocks no lo prueban.
 *
 * Corre en CI (la base de prueba ya está migrada) o con PURCHASES_IT=1 y
 * DATABASE_URL apuntando a una base de prueba (borra lo que crea, pero no la
 * uses con datos reales):
 *   PURCHASES_IT=1 DATABASE_URL=postgresql://.../dermicapro_test JWT_SECRET=test \
 *     npx jest src/services/inventory/__tests__/purchases.integration.test.ts
 */
import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import prisma, { pgPool } from '../../../config/database';
import { attachPurchaseInvoice, createPurchase } from '../../../controllers/purchases.controller';

// En CI corre siempre: es la única prueba de los errores reales de la base en compras.
const run = process.env.PURCHASES_IT === '1' || process.env.CI ? describe : describe.skip;

run('compras (PostgreSQL real)', () => {
  const tag = randomUUID().slice(0, 8);
  let userId = '';
  let productId = '';
  const invoiceIds: string[] = [];

  const request = (body: unknown, params: Record<string, string> = {}) => ({
    body, params, query: {},
    user: { id: userId },
    moduleAccess: { inventory: { purchase: true, purchaseInvoice: true }, invoices: { view: true } },
  }) as unknown as Request;
  const response = () => {
    const res = { json: jest.fn(), status: jest.fn() };
    res.status.mockReturnValue(res);
    return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
  };
  const statusOf = (res: { status: jest.Mock }) => res.status.mock.calls.at(-1)?.[0] ?? 200;

  const invoice = async (documentType: string, number: string) => {
    const created = await prisma.registeredInvoice.create({
      data: {
        documentType, series: 'F001', number, numberKey: number,
        issuerRuc: '20123456789', issuerName: `Proveedor ${tag}`, issueDate: new Date('2026-11-20'),
        currency: 'PEN', taxableSubtotal: 100, tax: 18, total: 118, paymentCondition: 'Contado',
        category: 'products', createdById: userId,
      },
    });
    invoiceIds.push(created.id);
    return created.id;
  };

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { email: `compras-${tag}@test.local`, passwordHash: 'x', firstName: 'Prueba', lastName: tag },
    });
    userId = user.id;
    productId = (await prisma.product.create({ data: { name: `Gel ${tag}`, createdById: userId } })).id;
  });

  afterAll(async () => {
    await prisma.productInvoiceAlias.deleteMany({ where: { updatedById: userId } });
    await prisma.inventoryMovement.deleteMany({ where: { createdById: userId } });
    await prisma.purchase.deleteMany({ where: { createdById: userId } });
    await prisma.registeredInvoice.deleteMany({ where: { id: { in: invoiceIds } } });
    await prisma.product.deleteMany({ where: { createdById: userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
    // El pool de pg es de la app: sin cerrarlo jest no termina solo.
    await pgPool.end();
  });

  it('un reintento con la misma clave devuelve la misma compra y no suma dos veces', async () => {
    const invoiceId = await invoice('Factura', `1${tag.replace(/\D/g, '').slice(0, 5) || '1'}`);
    const body = {
      clientRequestId: randomUUID(), invoiceId,
      items: [{ productId, quantity: 4 }],
      aliases: [{ description: 'GEL LIMPIADOR X 200ML', productId }],
    };
    const first = response();
    await createPurchase(request(body), first);
    expect(statusOf(first)).toBe(201);

    // Dos reintentos a la vez después del primero.
    const [a, b] = [response(), response()];
    await Promise.all([createPurchase(request(body), a), createPurchase(request(body), b)]);
    expect([statusOf(a), statusOf(b)]).toEqual([200, 200]);
    expect(a.json.mock.calls[0][0].data.id).toBe(first.json.mock.calls[0][0].data.id);

    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(product.stock).toBe(4);
    const alias = await prisma.productInvoiceAlias.findFirst({ where: { issuerRuc: '20123456789', descriptionKey: 'gel limpiador x 200ml' } });
    expect(alias?.productId).toBe(productId);
  });

  it('dos envíos simultáneos de la misma compra sin factura registran una sola', async () => {
    const body = { clientRequestId: randomUUID(), items: [{ productId, quantity: 1 }] };
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;
    const results = [response(), response(), response()];
    await Promise.all(results.map(res => createPurchase(request(body), res)));
    expect(results.map(statusOf).sort()).toEqual([200, 200, 201]);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(before + 1);
    expect(await prisma.purchase.count({ where: { createdById: userId, clientRequestId: body.clientRequestId } })).toBe(1);
  });

  it('otra compra con una factura ya ligada da 409 claro', async () => {
    const invoiceId = await invoice('Factura', `2${tag.replace(/\D/g, '').slice(0, 5) || '2'}`);
    const first = response();
    await createPurchase(request({ clientRequestId: randomUUID(), invoiceId, items: [{ productId, quantity: 1 }] }), first);
    expect(statusOf(first)).toBe(201);
    const second = response();
    await createPurchase(request({ clientRequestId: randomUUID(), invoiceId, items: [{ productId, quantity: 1 }] }), second);
    expect(statusOf(second)).toBe(409);
  });

  it('una nota de crédito no se puede usar en una compra', async () => {
    const invoiceId = await invoice('Nota de crédito', `3${tag.replace(/\D/g, '').slice(0, 5) || '3'}`);
    const res = response();
    await createPurchase(request({ clientRequestId: randomUUID(), invoiceId, items: [{ productId, quantity: 1 }] }), res);
    expect(statusOf(res)).toBe(400);
    expect(res.json.mock.calls[0][0].error).toContain('Devoluciones');
  });

  it('adjuntar la factura después: una vez, y nunca una segunda', async () => {
    const created = response();
    await createPurchase(request({ clientRequestId: randomUUID(), items: [{ productId, quantity: 2 }] }), created);
    const purchaseId = created.json.mock.calls[0][0].data.id;
    const stock = (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;

    const invoiceA = await invoice('Boleta', `4${tag.replace(/\D/g, '').slice(0, 5) || '4'}`);
    const invoiceB = await invoice('Factura', `5${tag.replace(/\D/g, '').slice(0, 5) || '5'}`);
    const [a, b] = [response(), response()];
    await Promise.all([
      attachPurchaseInvoice(request({ invoiceId: invoiceA }, { id: purchaseId }), a),
      attachPurchaseInvoice(request({ invoiceId: invoiceB }, { id: purchaseId }), b),
    ]);
    expect([statusOf(a), statusOf(b)].sort()).toEqual([200, 409]);
    const ok = statusOf(a) === 200 ? a : b;
    expect(ok.json.mock.calls[0][0].data).toMatchObject({ id: purchaseId, hasInvoice: true });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(stock);

    // El trigger también lo impide aunque alguien escriba directo en la base.
    await expect(prisma.purchase.update({ where: { id: purchaseId }, data: { note: 'cambio' } })).rejects.toThrow(/PURCHASE_IMMUTABLE/);
  });
});
