import { Prisma } from '@prisma/client';
import {
  NOT_A_PURCHASE_DOCUMENT_MESSAGE,
  assertInvoiceUsableForPurchase,
  attachInvoiceToPurchase,
  buildPurchaseListWhere,
  isClientRequestConflict,
  parseClientRequestId,
  parsePurchaseAliases,
  purchaseDbError,
  registerPurchase,
} from '../purchases.service';

const items = [{ productId: 'p1', quantity: 2 }, { productId: 'p2', quantity: 5 }];

function tx(invoice: unknown = null) {
  return {
    registeredInvoice: { findUnique: jest.fn().mockResolvedValue(invoice) },
    product: {
      findMany: jest.fn().mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]),
      update: jest.fn().mockResolvedValue({ stock: 10 }),
    },
    purchase: {
      create: jest.fn().mockResolvedValue({ id: 'pur-1' }),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    purchaseItem: { create: jest.fn().mockResolvedValue({ id: 'line-1' }) },
    inventoryMovement: { create: jest.fn() },
    productInvoiceAlias: { upsert: jest.fn() },
  };
}
type Tx = ReturnType<typeof tx>;
const asTx = (t: Tx) => t as unknown as Prisma.TransactionClient;

const goodInvoice = { category: 'products', documentType: 'Factura', issuerRuc: '20123456789', purchase: null };

const prismaError = (code: string, message: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test', meta });

describe('parseClientRequestId', () => {
  it('es opcional', () => {
    expect(parseClientRequestId(undefined)).toBeNull();
    expect(parseClientRequestId('')).toBeNull();
  });
  it('acepta un UUID y rechaza lo que no es una clave', () => {
    expect(parseClientRequestId('0b6f3c1e-5d0a-4c55-9f1f-6a3b1a2f9d10')).toBe('0b6f3c1e-5d0a-4c55-9f1f-6a3b1a2f9d10');
    expect(() => parseClientRequestId('corta')).toThrow();
    expect(() => parseClientRequestId('x'.repeat(65))).toThrow();
    expect(() => parseClientRequestId(12345678)).toThrow();
    expect(() => parseClientRequestId('con espacios 123')).toThrow();
  });
});

describe('parsePurchaseAliases', () => {
  it('sin factura no se recuerda nada', () => {
    expect(parsePurchaseAliases([{ description: 'GEL X 200', productId: 'p1' }], items, false)).toEqual([]);
  });

  it('guarda la clave normalizada y descarta lo que no sirve sin dar error', () => {
    expect(parsePurchaseAliases([
      { description: 'GEL LIMPIADOR Avène X 200ML', productId: 'p1' },
      { description: '¡¡!!', productId: 'p1' }, // sin texto comparable
      { description: 'OTRO', productId: 'p9' }, // no está en la compra
      { description: 42, productId: 'p2' },
      null,
    ], items, true)).toEqual([{ descriptionKey: 'gel limpiador avene x 200ml', productId: 'p1' }]);
  });

  it('si la misma descripción viene dos veces vale la última elección', () => {
    expect(parsePurchaseAliases([
      { description: 'Guantes M', productId: 'p1' },
      { description: 'GUANTES  m', productId: 'p2' },
    ], items, true)).toEqual([{ descriptionKey: 'guantes m', productId: 'p2' }]);
  });

  it('no aceptan una lista que no es lista', () => {
    expect(parsePurchaseAliases('nada', items, true)).toEqual([]);
  });
});

describe('assertInvoiceUsableForPurchase', () => {
  it('rechaza notas de crédito y de débito con un mensaje que lleva a Devoluciones', () => {
    for (const documentType of ['Nota de crédito', 'Nota de débito']) {
      expect(() => assertInvoiceUsableForPurchase({ ...goodInvoice, documentType })).toThrow(NOT_A_PURCHASE_DOCUMENT_MESSAGE);
    }
  });
  it('acepta factura y boleta de Productos', () => {
    expect(() => assertInvoiceUsableForPurchase(goodInvoice)).not.toThrow();
    expect(() => assertInvoiceUsableForPurchase({ ...goodInvoice, documentType: 'Boleta' })).not.toThrow();
  });
  it('rechaza Tratamientos, una factura inexistente y una ya ligada', () => {
    expect(() => assertInvoiceUsableForPurchase({ ...goodInvoice, category: 'treatments' })).toThrow('Productos');
    expect(() => assertInvoiceUsableForPurchase(null)).toThrow('no existe');
    expect(() => assertInvoiceUsableForPurchase({ ...goodInvoice, purchase: { id: 'otra' } })).toThrow('ligada a otra compra');
  });
});

describe('buildPurchaseListWhere', () => {
  it('sin filtros no restringe', () => {
    expect(buildPurchaseListWhere({}, true)).toEqual({});
  });

  it('combina fechas de compra, persona y con/sin factura', () => {
    expect(buildPurchaseListWhere({ from: '2026-11-01', to: '2026-11-30', createdById: 'u1', invoice: 'without' }, false)).toEqual({
      AND: [
        { purchaseDate: { gte: new Date('2026-11-01T00:00:00.000Z'), lte: new Date('2026-11-30T00:00:00.000Z') } },
        { createdById: 'u1' },
        { invoiceId: null },
      ],
    });
    expect(buildPurchaseListWhere({ invoice: 'with' }, false)).toEqual({ AND: [{ invoiceId: { not: null } }] });
  });

  it('busca en el emisor sólo si la persona ve Facturas', () => {
    const json = (v: unknown) => JSON.stringify(v);
    expect(json(buildPurchaseListWhere({ search: 'isdin' }, false))).not.toContain('issuerName');
    expect(json(buildPurchaseListWhere({ search: 'isdin' }, true))).toContain('issuerName');
  });

  it('rechaza fechas inválidas, un rango al revés y un filtro de factura desconocido', () => {
    expect(() => buildPurchaseListWhere({ from: '2026-02-30' }, true)).toThrow();
    expect(() => buildPurchaseListWhere({ from: '2026-11-30', to: '2026-11-01' }, true)).toThrow();
    expect(() => buildPurchaseListWhere({ invoice: 'quizás' }, true)).toThrow();
  });
});

describe('registerPurchase', () => {
  const input = { purchaseDate: new Date('2026-11-20T00:00:00Z'), invoiceId: 'inv-1', note: null, items };

  it('rechaza una nota de crédito antes de tocar nada', async () => {
    const t = tx({ ...goodInvoice, documentType: 'Nota de crédito' });
    await expect(registerPurchase(asTx(t), input, 'u1')).rejects.toThrow(NOT_A_PURCHASE_DOCUMENT_MESSAGE);
    expect(t.purchase.create).not.toHaveBeenCalled();
    expect(t.product.update).not.toHaveBeenCalled();
  });

  it('guarda la clave del formulario y recuerda los alias con el RUC de la factura', async () => {
    const t = tx(goodInvoice);
    await registerPurchase(asTx(t), {
      ...input,
      clientRequestId: 'req-12345678',
      aliases: [{ description: 'GEL X 200ML', productId: 'p2' }, { description: 'X', productId: 'ajeno' }],
    }, 'u1');
    expect(t.purchase.create).toHaveBeenCalledWith({ data: expect.objectContaining({ clientRequestId: 'req-12345678', invoiceId: 'inv-1' }) });
    expect(t.product.update).toHaveBeenCalledTimes(2);
    expect(t.productInvoiceAlias.upsert).toHaveBeenCalledTimes(1);
    expect(t.productInvoiceAlias.upsert).toHaveBeenCalledWith({
      where: { issuerRuc_descriptionKey: { issuerRuc: '20123456789', descriptionKey: 'gel x 200ml' } },
      create: { issuerRuc: '20123456789', descriptionKey: 'gel x 200ml', productId: 'p2', updatedById: 'u1' },
      update: { productId: 'p2', updatedById: 'u1' },
    });
  });

  it('sin factura no guarda alias', async () => {
    const t = tx();
    await registerPurchase(asTx(t), { ...input, invoiceId: null, aliases: [{ description: 'GEL', productId: 'p1' }] }, 'u1');
    expect(t.registeredInvoice.findUnique).not.toHaveBeenCalled();
    expect(t.productInvoiceAlias.upsert).not.toHaveBeenCalled();
    expect(t.purchase.create).toHaveBeenCalledWith({ data: expect.objectContaining({ clientRequestId: null }) });
  });
});

describe('attachInvoiceToPurchase', () => {
  it('liga la factura sólo si la compra no tenía', async () => {
    const t = tx(goodInvoice);
    t.purchase.findUnique.mockResolvedValue({ id: 'pur-1', invoiceId: null });
    t.purchase.updateMany.mockResolvedValue({ count: 1 });
    await attachInvoiceToPurchase(asTx(t), 'pur-1', 'inv-1');
    expect(t.purchase.updateMany).toHaveBeenCalledWith({ where: { id: 'pur-1', invoiceId: null }, data: { invoiceId: 'inv-1' } });
    // No se toca stock ni movimientos.
    expect(t.product.update).not.toHaveBeenCalled();
    expect(t.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('409 si la compra ya tiene factura (también si se ligó en paralelo)', async () => {
    const t = tx(goodInvoice);
    t.purchase.findUnique.mockResolvedValue({ id: 'pur-1', invoiceId: 'otra' });
    await expect(attachInvoiceToPurchase(asTx(t), 'pur-1', 'inv-1')).rejects.toMatchObject({ statusCode: 409 });

    t.purchase.findUnique.mockResolvedValue({ id: 'pur-1', invoiceId: null });
    t.purchase.updateMany.mockResolvedValue({ count: 0 });
    await expect(attachInvoiceToPurchase(asTx(t), 'pur-1', 'inv-1')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('rechaza una nota de crédito, una factura ligada a otra compra y una compra inexistente', async () => {
    const t = tx({ ...goodInvoice, documentType: 'Nota de débito' });
    t.purchase.findUnique.mockResolvedValue({ id: 'pur-1', invoiceId: null });
    await expect(attachInvoiceToPurchase(asTx(t), 'pur-1', 'inv-1')).rejects.toMatchObject({ statusCode: 400 });

    t.registeredInvoice.findUnique.mockResolvedValue({ ...goodInvoice, purchase: { id: 'otra' } });
    await expect(attachInvoiceToPurchase(asTx(t), 'pur-1', 'inv-1')).rejects.toMatchObject({ statusCode: 409 });

    t.purchase.findUnique.mockResolvedValue(null);
    await expect(attachInvoiceToPurchase(asTx(t), 'nada', 'inv-1')).rejects.toMatchObject({ statusCode: 404 });
    expect(t.purchase.updateMany).not.toHaveBeenCalled();
  });
});

describe('errores de la base', () => {
  it('reconoce el choque de la clave del formulario', () => {
    expect(isClientRequestConflict(prismaError('P2002', 'Unique constraint failed', { target: 'purchases_client_request_key' }))).toBe(true);
    expect(isClientRequestConflict(prismaError('P2002', 'Unique constraint failed', { target: ['created_by_id', 'client_request_id'] }))).toBe(true);
    expect(isClientRequestConflict(prismaError('P2002', 'Unique constraint failed', { target: ['invoice_id'] }))).toBe(false);
    expect(isClientRequestConflict(new Error('client_request'))).toBe(false);
  });

  it('traduce los avisos del trigger y el unique de la factura a 409 claros', () => {
    expect(purchaseDbError(prismaError('P2002', 'Unique constraint failed', { target: ['invoice_id'] }))).toMatchObject({ statusCode: 409 });
    expect(purchaseDbError(new Error('ERROR: PURCHASE_INVOICE_ALREADY_LINKED: la compra ya tiene factura'))).toMatchObject({ statusCode: 409 });
    expect(purchaseDbError(new Error('PURCHASE_IMMUTABLE: una compra registrada no se edita'))).toMatchObject({ statusCode: 409 });
    expect(purchaseDbError(new Error('INVOICE_NOT_PRODUCTS'))).toMatchObject({ statusCode: 400 });
    expect(purchaseDbError(new Error('otra cosa'))).toBeNull();
  });
});
