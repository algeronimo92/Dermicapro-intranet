import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import {
  getDailyCountStatus,
  getPreviousCount,
  parseCountItems,
  parseDraftItems,
  registerStockCount,
  StockCountConflictError,
  StockCountIncompleteError,
} from '../stockCounts.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: { stockCount: { findFirst: jest.fn() } } }));
const findFirst = (prisma as unknown as { stockCount: { findFirst: jest.Mock } }).stockCount.findFirst;

function fakeTx() {
  return {
    $queryRaw: jest.fn(),
    product: { update: jest.fn(), findMany: jest.fn() },
    stockCount: { create: jest.fn() },
    stockCountItem: { create: jest.fn() },
    stockCountDraft: { deleteMany: jest.fn() },
    inventoryMovement: { create: jest.fn() },
  };
}
type FakeTx = ReturnType<typeof fakeTx>;
const asTx = (tx: FakeTx) => tx as unknown as Prisma.TransactionClient;

describe('parseCountItems', () => {
  it('normaliza los números', () => {
    expect(parseCountItems([{ productId: 'p1', expectedStock: '4', countedStock: '3' }]))
      .toEqual([{ productId: 'p1', expectedStock: 4, countedStock: 3 }]);
  });

  it.each([
    ['vacío', []],
    ['repetido', [{ productId: 'p1', expectedStock: 1, countedStock: 1 }, { productId: 'p1', expectedStock: 1, countedStock: 2 }]],
    ['contado negativo', [{ productId: 'p1', expectedStock: 1, countedStock: -1 }]],
    ['contado decimal', [{ productId: 'p1', expectedStock: 1, countedStock: 1.5 }]],
    ['sin lo esperado', [{ productId: 'p1', countedStock: 1 }]],
    // Contar de más no es un conteo: lo que entra se registra en Compras.
    ['contado mayor que el sistema', [{ productId: 'p1', expectedStock: 6, countedStock: 7 }]],
  ])('rechaza %s', (_label, value) => {
    expect(() => parseCountItems(value)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('acepta contar lo mismo que el sistema o menos (incluido 0)', () => {
    expect(parseCountItems([
      { productId: 'p1', expectedStock: 6, countedStock: 6 },
      { productId: 'p2', expectedStock: 6, countedStock: 0 },
    ])).toHaveLength(2);
  });
});

describe('parseDraftItems', () => {
  it('normaliza el avance guardado', () => {
    expect(parseDraftItems({ p1: { counted: '3', expected: 4 } })).toEqual({ p1: { counted: 3, expected: 4 } });
    expect(parseDraftItems({})).toEqual({});
  });

  it.each([
    ['una lista', []],
    ['nulo', null],
    ['contado negativo', { p1: { counted: -1, expected: 4 } }],
    ['sin lo esperado', { p1: { counted: 1 } }],
  ])('rechaza %s', (_label, value) => {
    expect(() => parseDraftItems(value)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('registerStockCount', () => {
  let tx: FakeTx;
  beforeEach(() => {
    tx = fakeTx();
    tx.$queryRaw.mockResolvedValue([
      { id: 'p1', name: 'Sérum', stock: 4 },
      { id: 'p2', name: 'Crema', stock: 2 },
      { id: 'p3', name: 'Gel', stock: 5 },
    ]);
    // Los tres productos contados son todo el inventario activo.
    tx.product.findMany.mockResolvedValue([{ id: 'p1', name: 'Sérum' }, { id: 'p2', name: 'Crema' }, { id: 'p3', name: 'Gel' }]);
    tx.stockCount.create.mockResolvedValue({ id: 'c1' });
    tx.stockCountItem.create.mockImplementation(({ data }) => Promise.resolve({ id: `line-${data.productId}` }));
  });

  const items = [
    { productId: 'p1', expectedStock: 4, countedStock: 3 }, // falta 1
    { productId: 'p2', expectedStock: 2, countedStock: 0 }, // se acabó
    { productId: 'p3', expectedStock: 5, countedStock: 5 }, // cuadra
  ];

  it('ajusta sólo los productos con diferencia, ligados a su línea', async () => {
    await registerStockCount(asTx(tx), { note: null, items }, 'user-1');
    expect(tx.stockCountItem.create).toHaveBeenCalledTimes(3);
    expect(tx.product.update).toHaveBeenCalledTimes(2);
    expect(tx.product.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { stock: 3 } });
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ productId: 'p1', type: 'out', reason: 'adjustment', quantity: 1, stockAfter: 3, stockCountItemId: 'line-p1' }),
    });
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ productId: 'p2', type: 'out', reason: 'adjustment', quantity: 2, stockAfter: 0, stockCountItemId: 'line-p2' }),
    });
  });

  it('si falta contar algún producto activo no guarda nada y dice cuáles', async () => {
    tx.product.findMany.mockResolvedValue([
      { id: 'p1', name: 'Sérum' }, { id: 'p2', name: 'Crema' }, { id: 'p3', name: 'Gel' }, { id: 'p4', name: 'Guantes' },
    ]);
    const error = await registerStockCount(asTx(tx), { note: null, items }, 'user-1').catch(e => e);
    expect(error).toBeInstanceOf(StockCountIncompleteError);
    expect(error.statusCode).toBe(400);
    expect(error.missing).toEqual([{ productId: 'p4', name: 'Guantes' }]);
    expect(tx.stockCount.create).not.toHaveBeenCalled();
    expect(tx.product.update).not.toHaveBeenCalled();
  });

  it('no deja contar más de lo que dice el sistema', async () => {
    const over = [{ productId: 'p1', expectedStock: 4, countedStock: 5 }];
    await expect(registerStockCount(asTx(tx), { note: null, items: over }, 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('al registrar borra el conteo en curso de la persona', async () => {
    await registerStockCount(asTx(tx), { note: null, items }, 'user-1');
    expect(tx.stockCountDraft.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
  });

  it('si el stock cambió mientras se contaba no guarda nada y devuelve los conflictos', async () => {
    tx.$queryRaw.mockResolvedValue([
      { id: 'p1', name: 'Sérum', stock: 6 },
      { id: 'p2', name: 'Crema', stock: 2 },
      { id: 'p3', name: 'Gel', stock: 5 },
    ]);
    const error = await registerStockCount(asTx(tx), { note: null, items }, 'user-1').catch(e => e);
    expect(error).toBeInstanceOf(StockCountConflictError);
    expect(error.statusCode).toBe(409);
    expect(error.conflicts).toEqual([{ productId: 'p1', name: 'Sérum', stock: 6 }]);
    expect(tx.stockCount.create).not.toHaveBeenCalled();
  });

  it('rechaza productos que ya no existen', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'p1', name: 'Sérum', stock: 4 }]);
    await expect(registerStockCount(asTx(tx), { note: null, items }, 'user-1')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('conteo anterior y conteo del día', () => {
  const createdBy = { id: 'u1', firstName: 'Ana', lastName: 'Ruiz' };

  it('devuelve lo contado de cada producto la última vez', async () => {
    findFirst.mockResolvedValue({
      id: 'c9', createdAt: new Date('2026-11-27T22:00:00.000Z'), createdBy,
      items: [{ productId: 'p1', countedStock: 4 }, { productId: 'p2', countedStock: 0 }],
    });
    expect(await getPreviousCount()).toMatchObject({ id: 'c9', items: { p1: 4, p2: 0 } });
    expect(findFirst.mock.calls[0][0].orderBy).toEqual({ createdAt: 'desc' });
  });

  it('sin conteos previos no hay referencia', async () => {
    findFirst.mockResolvedValue(null);
    expect(await getPreviousCount()).toBeNull();
  });

  it('el día se mide en hora de la clínica (UTC-5)', async () => {
    // 28 nov 23:30 en Lima = 29 nov 04:30 UTC.
    findFirst.mockResolvedValue({ id: 'c1', createdAt: new Date('2026-11-29T04:30:00.000Z'), createdBy });
    expect((await getDailyCountStatus(new Date('2026-11-29T04:50:00.000Z'))).doneToday).toBe(true);
    // A las 00:10 del 29 en Lima ya es otro día: falta el conteo de hoy.
    expect((await getDailyCountStatus(new Date('2026-11-29T05:10:00.000Z'))).doneToday).toBe(false);
  });
});
