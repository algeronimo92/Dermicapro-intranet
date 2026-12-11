import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  attachPurchaseInvoice,
  createPurchase,
  listAvailableInvoices,
  listInvoiceAliases,
  listPurchases,
} from '../purchases.controller';
import { attachInvoiceToPurchase, registerPurchase } from '../../services/inventory/purchases.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {
  purchase: { findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn() },
  purchaseItem: { aggregate: jest.fn() },
  registeredInvoice: { findMany: jest.fn() },
  productInvoiceAlias: { findMany: jest.fn() },
  $transaction: jest.fn(),
} }));

jest.mock('../../services/inventory/purchases.service', () => {
  const actual = jest.requireActual('../../services/inventory/purchases.service');
  return { ...actual, registerPurchase: jest.fn(), attachInvoiceToPurchase: jest.fn() };
});

const db = prisma as unknown as {
  purchase: Record<string, jest.Mock>;
  purchaseItem: Record<string, jest.Mock>;
  registeredInvoice: Record<string, jest.Mock>;
  productInvoiceAlias: Record<string, jest.Mock>;
  $transaction: jest.Mock;
};
const register = registerPurchase as jest.Mock;
const attach = attachInvoiceToPurchase as jest.Mock;

function request({ body = {}, query = {}, params = {}, invoicesView = true }: {
  body?: unknown; query?: Record<string, unknown>; params?: Record<string, string>; invoicesView?: boolean;
} = {}) {
  return {
    body, query, params,
    user: { id: 'user-1' },
    moduleAccess: {
      inventory: { view: true, purchases: true, purchase: true, purchaseInvoice: true },
      invoices: { view: invoicesView, create: false, edit: false, delete: false },
    },
  } as unknown as Request;
}
function response() {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
}

const CLIENT_ID = '0b6f3c1e-5d0a-4c55-9f1f-6a3b1a2f9d10';
const body = { clientRequestId: CLIENT_ID, items: [{ productId: 'p1', quantity: 3 }], purchaseDate: '2026-11-20' };
/** La compra guardada con esa clave, tal como la busca el reintento. */
const savedPurchase = (invoiceId: string | null = null, lines = [{ productId: 'p1', quantity: 3 }]) => ({ id: 'pur-1', invoiceId, items: lines });

beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('createPurchase: reintentos', () => {
  it('si la compra de esta clave ya existe responde 200 con ella y no vuelve a sumar stock', async () => {
    db.purchase.findFirst.mockResolvedValue(savedPurchase());
    const res = response();
    await createPurchase(request({ body }), res);
    expect(db.purchase.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { createdById: 'user-1', clientRequestId: CLIENT_ID } }));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 'pur-1', invoiceId: null }, replayed: true }));
    expect(register).not.toHaveBeenCalled();
  });

  it('dos envíos a la vez: el que choca con el unique devuelve la compra del otro', async () => {
    db.purchase.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(savedPurchase());
    register.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002', clientVersion: 'test', meta: { target: ['created_by_id', 'client_request_id'] },
    }));
    const res = response();
    await createPurchase(request({ body }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ replayed: true }));
  });

  it('el reintento con factura que choca con «ya está ligada» también es un éxito', async () => {
    db.purchase.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(savedPurchase('inv-1'));
    register.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002', clientVersion: 'test', meta: { target: ['invoice_id'] },
    }));
    const res = response();
    await createPurchase(request({ body: { ...body, invoiceId: 'inv-1' } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('un «reintento» con más productos (p. ej. retomó el borrador y agregó) responde 409: lo agregado no se pierde en silencio', async () => {
    db.purchase.findFirst.mockResolvedValue(savedPurchase());
    const res = response();
    await createPurchase(request({ body: { ...body, items: [{ productId: 'p1', quantity: 3 }, { productId: 'p2', quantity: 5 }] } }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ existingId: 'pur-1', replayMismatch: true }));
    expect(register).not.toHaveBeenCalled();
  });

  it('si sólo cambió la factura es la misma compra: no se empuja a registrarla de nuevo', async () => {
    // Eligió la factura después del corte: la compra ya está, sin factura.
    db.purchase.findFirst.mockResolvedValue(savedPurchase(null));
    const res = response();
    await createPurchase(request({ body: { ...body, invoiceId: 'inv-9' } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ replayed: true, message: expect.stringMatching(/adjúntala desde su detalle/) }));

    // Alguien ya le adjuntó la factura y el reintento llega sin ella.
    db.purchase.findFirst.mockResolvedValue(savedPurchase('inv-1'));
    const res2 = response();
    await createPurchase(request({ body }), res2);
    expect(res2.status).toHaveBeenCalledWith(200);
    expect(register).not.toHaveBeenCalled();
  });

  it('si no hay compra con esa clave, el error se traduce como siempre', async () => {
    db.purchase.findFirst.mockResolvedValue(null);
    register.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002', clientVersion: 'test', meta: { target: ['invoice_id'] },
    }));
    const res = response();
    await createPurchase(request({ body: { ...body, invoiceId: 'inv-1' } }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: 'Esa factura ya está ligada a otra compra' });
  });

  it('registra con la clave y pasa los alias sólo si hay factura', async () => {
    db.purchase.findFirst.mockResolvedValue(null);
    register.mockResolvedValue({ id: 'pur-2' });
    const aliases = [{ description: 'GEL', productId: 'p1' }];

    const res = response();
    await createPurchase(request({ body: { ...body, invoiceId: 'inv-1', aliases } }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(register).toHaveBeenLastCalledWith(prisma, expect.objectContaining({ clientRequestId: CLIENT_ID, invoiceId: 'inv-1', aliases }), 'user-1');

    await createPurchase(request({ body: { ...body, aliases } }), response());
    expect(register.mock.calls[1][1]).not.toHaveProperty('aliases');
  });

  it('rechaza una clave mal formada', async () => {
    const res = response();
    await createPurchase(request({ body: { ...body, clientRequestId: 'x' } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(register).not.toHaveBeenCalled();
  });
});

describe('listPurchases', () => {
  it('devuelve los totales de todo el filtro y no expone la clave del formulario', async () => {
    db.purchase.findMany.mockResolvedValue([{
      id: 'pur-1', invoiceId: null, clientRequestId: CLIENT_ID,
      items: [{ quantity: 2, product: { name: 'A' } }, { quantity: 3, product: { name: 'B' } }],
    }]);
    db.purchase.count.mockResolvedValueOnce(14).mockResolvedValueOnce(5);
    db.purchaseItem.aggregate.mockResolvedValue({ _sum: { quantity: 120 } });
    const res = response();
    await listPurchases(request({ query: { invoice: 'without', from: '2026-11-01' } }), res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.totals).toEqual({ purchases: 14, units: 120, withoutInvoice: 5 });
    expect(payload.data[0]).not.toHaveProperty('clientRequestId');
    expect(payload.data[0]).toMatchObject({ unitCount: 5, hasInvoice: false });
    const where = db.purchase.findMany.mock.calls[0][0].where;
    expect(db.purchaseItem.aggregate).toHaveBeenCalledWith({ where: { purchase: where }, _sum: { quantity: true } });
  });

  it('un filtro inválido es un 400', async () => {
    const res = response();
    await listPurchases(request({ query: { from: 'ayer' } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('attachPurchaseInvoice', () => {
  it('liga la factura y devuelve el detalle actualizado', async () => {
    db.purchase.findUnique.mockResolvedValue({ id: 'pur-1', invoiceId: 'inv-1', clientRequestId: CLIENT_ID, items: [] });
    const res = response();
    await attachPurchaseInvoice(request({ params: { id: 'pur-1' }, body: { invoiceId: 'inv-1' } }), res);
    expect(attach).toHaveBeenCalledWith(prisma, 'pur-1', 'inv-1');
    const payload = res.json.mock.calls[0][0];
    expect(payload.data).toMatchObject({ id: 'pur-1', hasInvoice: true });
    expect(payload.data).not.toHaveProperty('clientRequestId');
  });

  it('el aviso del trigger llega como 409 claro', async () => {
    attach.mockRejectedValue(new Error('PURCHASE_INVOICE_ALREADY_LINKED: la compra ya tiene factura'));
    const res = response();
    await attachPurchaseInvoice(request({ params: { id: 'pur-1' }, body: { invoiceId: 'inv-2' } }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0].error).toContain('ya tiene su factura');
  });

  it('pide la factura y acceso a Facturas', async () => {
    let res = response();
    await attachPurchaseInvoice(request({ params: { id: 'pur-1' }, body: {} }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    res = response();
    await attachPurchaseInvoice(request({ params: { id: 'pur-1' }, body: { invoiceId: 'inv-1' }, invoicesView: false }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(attach).not.toHaveBeenCalled();
  });
});

describe('listInvoiceAliases', () => {
  it('exige un RUC y devuelve sólo productos activos', async () => {
    db.productInvoiceAlias.findMany.mockResolvedValue([{ descriptionKey: 'gel', productId: 'p1' }]);
    const res = response();
    await listInvoiceAliases(request({ query: { issuerRuc: '20123456789' } }), res);
    expect(db.productInvoiceAlias.findMany.mock.calls[0][0].where).toEqual({ issuerRuc: '20123456789', product: { isActive: true } });
    expect(res.json).toHaveBeenCalledWith({ data: [{ descriptionKey: 'gel', productId: 'p1' }] });

    const bad = response();
    await listInvoiceAliases(request({ query: { issuerRuc: '123' } }), bad);
    expect(bad.status).toHaveBeenCalledWith(400);
  });
});

describe('listAvailableInvoices', () => {
  it('sólo facturas y boletas de Productos sin compra', async () => {
    db.registeredInvoice.findMany.mockResolvedValue([]);
    await listAvailableInvoices(request(), response());
    expect(db.registeredInvoice.findMany.mock.calls[0][0].where).toEqual({
      category: 'products', purchase: null, documentType: { in: ['Factura', 'Boleta'] },
    });
  });
});
