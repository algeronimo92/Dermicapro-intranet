import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { dbRoleContext } from '../../../config/dbRoleContext';
import {
  DuplicateCountItemError,
  findUnusualLines,
  getDailyCountStatus,
  getOthersInProgress,
  getPreviousCount,
  isUnusualDrop,
  parseClientRequestId,
  parseCountItems,
  parseDraftItems,
  registerStockCount,
  StockCountConflictError,
  StockCountIncompleteError,
} from '../stockCounts.service';
import { weeklyAveragesBefore } from '../stockUsage.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {
  stockCount: { findFirst: jest.fn() },
  stockCountDraft: { findMany: jest.fn() },
} }));
jest.mock('../stockUsage.service', () => ({ weeklyAveragesBefore: jest.fn() }));
const db = prisma as unknown as { stockCount: { findFirst: jest.Mock }; stockCountDraft: { findMany: jest.Mock } };
const findFirst = db.stockCount.findFirst;
const averages = weeklyAveragesBefore as jest.Mock;
const NO_LOSS = { lossQuantity: null, lossReason: null, lossNote: null };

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
      .toEqual([{ productId: 'p1', expectedStock: 4, countedStock: 3, ...NO_LOSS }]);
  });

  it('un producto repetido es que la lista cambió: error propio para recargarla', () => {
    let error: unknown = null;
    try { parseCountItems([{ productId: 'p1', expectedStock: 1, countedStock: 1 }, { productId: 'p1', expectedStock: 1, countedStock: 1 }]); }
    catch (e) { error = e; }
    expect(error).toBeInstanceOf(DuplicateCountItemError);
    expect((error as DuplicateCountItemError).statusCode).toBe(400);
  });

  it('el tope de lo contado es el de la casilla (6 dígitos)', () => {
    expect(parseCountItems([{ productId: 'p1', expectedStock: 999_999, countedStock: 999_999 }])).toHaveLength(1);
    expect(() => parseCountItems([{ productId: 'p1', expectedStock: 1_000_000, countedStock: 0 }])).toThrow(expect.objectContaining({ statusCode: 400 }));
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

describe('parseCountItems: baja con motivo', () => {
  const row = (extra: Record<string, unknown>) => [{ productId: 'p1', expectedStock: 10, countedStock: 7, ...extra }];

  it('sin baja, todo el faltante es uso normal', () => {
    expect(parseCountItems(row({ lossQuantity: '', lossReason: null }))[0]).toMatchObject(NO_LOSS);
  });

  it('guarda cantidad, motivo y nota (recortada)', () => {
    expect(parseCountItems(row({ lossQuantity: '2', lossReason: 'damaged', lossNote: '  se cayó  ' }))[0])
      .toMatchObject({ lossQuantity: 2, lossReason: 'damaged', lossNote: 'se cayó' });
    expect(parseCountItems(row({ lossQuantity: 3, lossReason: 'expired' }))[0])
      .toMatchObject({ lossQuantity: 3, lossReason: 'expired', lossNote: null });
  });

  it.each([
    ['cantidad sin motivo', { lossQuantity: 1 }],
    ['motivo sin cantidad', { lossReason: 'gift' }],
    ['motivo que no existe', { lossQuantity: 1, lossReason: 'sale' }],
    ['cantidad 0', { lossQuantity: 0, lossReason: 'gift' }],
    ['cantidad decimal', { lossQuantity: 1.5, lossReason: 'gift' }],
    ['más que el faltante', { lossQuantity: 4, lossReason: 'damaged' }],
    ['«Otro» sin nota', { lossQuantity: 1, lossReason: 'other', lossNote: '   ' }],
    ['nota demasiado larga', { lossQuantity: 1, lossReason: 'gift', lossNote: 'x'.repeat(201) }],
    ['nota que no es texto', { lossQuantity: 1, lossReason: 'gift', lossNote: 5 }],
  ])('rechaza %s', (_label, extra) => {
    expect(() => parseCountItems(row(extra))).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('sin faltante no hay baja que anotar', () => {
    expect(() => parseCountItems([{ productId: 'p1', expectedStock: 5, countedStock: 5, lossQuantity: 1, lossReason: 'gift' }]))
      .toThrow(/no hay faltante/);
  });

  it('«Otro» con nota es válido', () => {
    expect(parseCountItems(row({ lossQuantity: 3, lossReason: 'other', lossNote: 'se usó en una demostración' }))[0].lossReason).toBe('other');
  });
});

describe('parseClientRequestId', () => {
  it('es opcional', () => {
    expect(parseClientRequestId(undefined)).toBeNull();
    expect(parseClientRequestId('')).toBeNull();
  });

  it('acepta de 8 a 64 caracteres', () => {
    expect(parseClientRequestId('123e4567-e89b-12d3-a456-426614174000')).toBe('123e4567-e89b-12d3-a456-426614174000');
  });

  it.each([['corto', 'abc'], ['largo', 'x'.repeat(65)], ['no texto', 12345678]])('rechaza uno %s', (_l, value) => {
    expect(() => parseClientRequestId(value)).toThrow(expect.objectContaining({ statusCode: 400 }));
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

  it('guarda la baja con motivo en la línea, sin un movimiento aparte', async () => {
    const withLoss = [
      { ...items[0], lossQuantity: 1, lossReason: 'damaged' as const, lossNote: 'se rompió' },
      items[1],
      items[2],
    ];
    await registerStockCount(asTx(tx), { note: null, items: withLoss, clientRequestId: 'req-12345678' }, 'user-1');
    expect(tx.stockCount.create).toHaveBeenCalledWith({ data: { note: null, createdById: 'user-1', clientRequestId: 'req-12345678' } });
    expect(tx.stockCountItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ productId: 'p1', lossQuantity: 1, lossReason: 'damaged', lossNote: 'se rompió' }),
      select: { id: true },
    });
    expect(tx.stockCountItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ productId: 'p2', lossQuantity: null, lossReason: null, lossNote: null }),
      select: { id: true },
    });
    // Un solo ajuste por producto con faltante: la baja sólo explica parte.
    expect(tx.inventoryMovement.create).toHaveBeenCalledTimes(2);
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

describe('isUnusualDrop', () => {
  it('menos de 3 unidades nunca es inusual', () => {
    expect(isUnusualDrop({ expected: 2, counted: 0 })).toBe(false);
    expect(isUnusualDrop({ expected: 4, counted: 2, weeklyAverage: 0.1 })).toBe(false);
  });

  it('bajar la mitad o más de lo que había es inusual', () => {
    expect(isUnusualDrop({ expected: 6, counted: 3 })).toBe(true);
    expect(isUnusualDrop({ expected: 40, counted: 25 })).toBe(false);
  });

  it('o bajar más del doble de lo que se gasta por semana', () => {
    expect(isUnusualDrop({ expected: 40, counted: 25, weeklyAverage: 7 })).toBe(true);
    expect(isUnusualDrop({ expected: 40, counted: 25, weeklyAverage: 7.5 })).toBe(false);
    expect(isUnusualDrop({ expected: 40, counted: 25, weeklyAverage: 0 })).toBe(false);
  });

  it('lo anotado como baja con motivo ya está explicado: no cuenta', () => {
    expect(isUnusualDrop({ expected: 6, counted: 0, lossQuantity: 4 })).toBe(false);
    expect(isUnusualDrop({ expected: 6, counted: 0, lossQuantity: 3 })).toBe(true);
  });
});

describe('findUnusualLines', () => {
  beforeEach(() => averages.mockReset());
  const at = new Date('2026-11-29T15:00:00.000Z');
  const line = (productId: string, expectedStock: number, countedStock: number, lossQuantity: number | null = null) =>
    ({ productId, expectedStock, countedStock, lossQuantity });

  it('la regla de la mitad se resuelve sin consultar promedios', async () => {
    const result = await findUnusualLines([{ id: 'c1', createdAt: at, items: [line('p1', 6, 1), line('p2', 5, 4)] }]);
    expect([...result.get('c1')!]).toEqual(['p1']);
    expect(averages).not.toHaveBeenCalled();
  });

  it('sólo pide el promedio de las líneas en duda, antes de la fecha del conteo', async () => {
    averages.mockResolvedValue(new Map([['c1', { p2: 4, p3: 10 }]]));
    const result = await findUnusualLines([{
      id: 'c1', createdAt: at,
      items: [line('p1', 6, 0), line('p2', 40, 30), line('p3', 40, 30), line('p4', 40, 38)],
    }]);
    expect(averages).toHaveBeenCalledWith([{ key: 'c1', at, productIds: ['p2', 'p3'] }]);
    expect([...result.get('c1')!].sort()).toEqual(['p1', 'p2']);
  });

  it('cada conteo con sus líneas', async () => {
    averages.mockResolvedValue(new Map());
    const result = await findUnusualLines([
      { id: 'c1', createdAt: at, items: [line('p1', 3, 3)] },
      { id: 'c2', createdAt: at, items: [line('p1', 9, 0, 9)] },
    ]);
    expect(result.get('c1')!.size).toBe(0);
    expect(result.get('c2')!.size).toBe(0);
  });
});

describe('getOthersInProgress', () => {
  it('lee como dueño (los borradores tienen seguridad por filas) y sólo devuelve un resumen de hoy', async () => {
    let role: string | null | undefined = 'sin leer';
    db.stockCountDraft.findMany.mockImplementation(() => {
      role = dbRoleContext.getStore()?.dbRole;
      return Promise.resolve([
        { items: { p1: { counted: 1, expected: 1 }, p2: { counted: 0, expected: 3 } }, updatedAt: new Date('2026-11-29T14:42:00.000Z'), user: { firstName: 'Estefany', lastName: 'Ruiz' } },
        { items: {}, updatedAt: new Date('2026-11-29T13:00:00.000Z'), user: { firstName: 'Astrid', lastName: 'Paz' } },
      ]);
    });
    const now = new Date('2026-11-29T15:00:00.000Z');
    const result = await dbRoleContext.run({ dbRole: 'emp_x' }, () => getOthersInProgress('u1', now));
    expect(role).toBeNull();
    expect(result).toEqual([{ name: 'Estefany Ruiz', countedCount: 2, updatedAt: new Date('2026-11-29T14:42:00.000Z') }]);
    const where = db.stockCountDraft.findMany.mock.calls[0][0].where;
    expect(where.userId).toEqual({ not: 'u1' });
    // Desde las 00:00 de hoy en Lima.
    expect(where.updatedAt.gte).toEqual(new Date('2026-11-29T05:00:00.000Z'));
  });
});
