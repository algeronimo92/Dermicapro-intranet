import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { buildCountFilters, createStockCount, getStockCount, listStockCounts, stockCountStatus } from '../stockCounts.controller';
import {
  findUnusualLines,
  getDailyCountStatus,
  getOthersInProgress,
  registerStockCount,
  StockCountConflictError,
} from '../../services/inventory/stockCounts.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {
  stockCount: { findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  stockCountDraft: { findUnique: jest.fn() },
  $transaction: jest.fn(),
} }));
jest.mock('../../services/inventory/stockCounts.service', () => {
  const actual = jest.requireActual('../../services/inventory/stockCounts.service');
  return {
    ...actual,
    registerStockCount: jest.fn(),
    findUnusualLines: jest.fn(),
    getDailyCountStatus: jest.fn(),
    getOthersInProgress: jest.fn(),
  };
});

const db = prisma as unknown as {
  stockCount: Record<string, jest.Mock>;
  stockCountDraft: Record<string, jest.Mock>;
  $transaction: jest.Mock;
};
const register = registerStockCount as jest.Mock;
const unusual = findUnusualLines as jest.Mock;

const REQUEST_ID = '123e4567-e89b-12d3-a456-426614174000';
const items = [{ productId: 'p1', expectedStock: 4, countedStock: 3 }];
/** El conteo guardado con ese identificador, tal como lo devuelve findReplay. */
const saved = (id: string, lines = [{ productId: 'p1', countedStock: 3, lossQuantity: null, lossReason: null }]) => ({ id, items: lines });

function request(body: unknown = {}, extra: Partial<Request> = {}) {
  return {
    body,
    params: {},
    query: {},
    user: { id: 'user-1' },
    moduleAccess: { inventory: { view: true, counts: true, count: true } },
    ...extra,
  } as unknown as Request;
}
function response() {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
}

beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
  unusual.mockResolvedValue(new Map());
});

describe('createStockCount: reintentos (idempotencia)', () => {
  it('si ese envío ya se registró, devuelve el mismo conteo sin volver a contar', async () => {
    db.stockCount.findUnique.mockResolvedValue(saved('c1'));
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 'c1' }, replayed: true }));
    expect(db.stockCount.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdById_clientRequestId: { createdById: 'user-1', clientRequestId: REQUEST_ID } },
    }));
    // Ni siquiera se comparan stocks: el conteo guardado ya los movió.
    expect(register).not.toHaveBeenCalled();
  });

  it('un «reintento» con otras cantidades no se da por registrado: 409 con el conteo que sí quedó', async () => {
    db.stockCount.findUnique.mockResolvedValue(saved('c1', [{ productId: 'p1', countedStock: 2, lossQuantity: null, lossReason: null }]));
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ existingId: 'c1', replayMismatch: true }));
    expect(register).not.toHaveBeenCalled();
  });

  it('una baja anotada después también cuenta como cambio', async () => {
    db.stockCount.findUnique.mockResolvedValue(saved('c1'));
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items: [{ ...items[0], lossQuantity: 1, lossReason: 'damaged' }] }), res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('la primera vez registra el conteo con su identificador', async () => {
    db.stockCount.findUnique.mockResolvedValue(null);
    register.mockResolvedValue({ id: 'c2' });
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(register.mock.calls[0][1]).toMatchObject({ clientRequestId: REQUEST_ID, note: null });
  });

  it('dos envíos a la vez: el que choca con la clave única responde con el que ganó', async () => {
    db.stockCount.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(saved('c3'));
    register.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint', { code: 'P2002', clientVersion: 'x' }));
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 'c3' }, replayed: true }));
  });

  it('un reintento que esperó al primero y ve el stock ya ajustado (409) responde con el conteo guardado', async () => {
    db.stockCount.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(saved('c5'));
    register.mockRejectedValue(new StockCountConflictError([{ productId: 'p1', name: 'Sérum', stock: 3 }]));
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 'c5' }, replayed: true }));
  });

  it('un 409 de verdad (no hay conteo con ese envío) sigue devolviendo los conflictos', async () => {
    db.stockCount.findUnique.mockResolvedValue(null);
    register.mockRejectedValue(new StockCountConflictError([{ productId: 'p1', name: 'Sérum', stock: 6 }]));
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ conflicts: [{ productId: 'p1', name: 'Sérum', stock: 6 }] }));
  });

  it('un P2002 que no es de un reintento sigue siendo un error', async () => {
    db.stockCount.findUnique.mockResolvedValue(null);
    register.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint', { code: 'P2002', clientVersion: 'x' }));
    const res = response();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await createStockCount(request({ clientRequestId: REQUEST_ID, items }), res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('sin identificador (cliente viejo) registra igual', async () => {
    register.mockResolvedValue({ id: 'c4' });
    const res = response();
    await createStockCount(request({ items }), res);
    expect(db.stockCount.findUnique).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('un identificador fuera de 8..64 es un 400, no un 500 de la base', async () => {
    const res = response();
    await createStockCount(request({ clientRequestId: 'abc', items }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('un producto repetido avisa a la pantalla para que recargue la lista', async () => {
    db.stockCount.findUnique.mockResolvedValue(null);
    const res = response();
    await createStockCount(request({ clientRequestId: REQUEST_ID, items: [...items, ...items] }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ duplicate: true }));
  });
});

describe('buildCountFilters', () => {
  it('fechas en día de la clínica, el final incluido', () => {
    expect(buildCountFilters({ from: '2026-11-01', to: '2026-11-29', createdById: 'u2' })).toEqual({
      createdAt: { gte: new Date('2026-11-01T05:00:00.000Z'), lt: new Date('2026-11-30T05:00:00.000Z') },
      createdById: 'u2',
    });
    expect(buildCountFilters({})).toEqual({});
  });

  it.each([
    [{ from: '2026-13-01' }],
    [{ to: 'ayer' }],
    [{ from: '2026-11-29', to: '2026-11-01' }],
    [{ createdById: ['a', 'b'] }],
  ])('rechaza %j', query => {
    expect(() => buildCountFilters(query)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('listStockCounts', () => {
  it('cada conteo trae sus unidades de baja con motivo y cuántas líneas inusuales tuvo', async () => {
    db.stockCount.findMany.mockResolvedValue([{
      id: 'c1', note: null, createdAt: new Date(), createdById: 'u1', clientRequestId: REQUEST_ID,
      createdBy: { id: 'u1', firstName: 'Ana', lastName: 'Ruiz' },
      items: [
        { productId: 'p1', expectedStock: 10, countedStock: 2, lossQuantity: 3 },
        { productId: 'p2', expectedStock: 4, countedStock: 4, lossQuantity: null },
      ],
    }]);
    db.stockCount.count.mockResolvedValue(1);
    unusual.mockResolvedValue(new Map([['c1', new Set(['p1'])]]));
    const res = response();
    await listStockCounts(request({}, { query: { from: '2026-11-01' } as never }), res);
    const row = res.json.mock.calls[0][0].data[0];
    expect(row).toMatchObject({ productCount: 2, differenceCount: 1, shortage: 8, lossUnits: 3, unusualCount: 1 });
    expect(row.clientRequestId).toBeUndefined();
    expect(db.stockCount.findMany.mock.calls[0][0].where).toEqual({ createdAt: { gte: new Date('2026-11-01T05:00:00.000Z') } });
  });
});

describe('getStockCount', () => {
  it('cada línea dice su baja con motivo y si fue inusual', async () => {
    db.stockCount.findUnique.mockResolvedValue({
      id: 'c1', note: null, createdAt: new Date(), createdById: 'u1', clientRequestId: null,
      createdBy: { id: 'u1', firstName: 'Ana', lastName: 'Ruiz' },
      items: [
        { id: 'l1', productId: 'p1', expectedStock: 10, countedStock: 2, lossQuantity: 2, lossReason: 'expired', lossNote: null, product: { id: 'p1', name: 'Sérum' } },
        { id: 'l2', productId: 'p2', expectedStock: 4, countedStock: 4, lossQuantity: null, lossReason: null, lossNote: null, product: { id: 'p2', name: 'Gel' } },
      ],
    });
    unusual.mockResolvedValue(new Map([['c1', new Set(['p1'])]]));
    const res = response();
    await getStockCount(request({}, { params: { id: 'c1' } as never }), res);
    const data = res.json.mock.calls[0][0].data;
    expect(data.items[0]).toMatchObject({ id: 'l1', lossQuantity: 2, lossReason: 'expired', unusual: true });
    expect(data.items[1]).toMatchObject({ id: 'l2', unusual: false });
    expect(data).toMatchObject({ lossUnits: 2, unusualCount: 1 });
  });

  it('no existe: 404', async () => {
    db.stockCount.findUnique.mockResolvedValue(null);
    const res = response();
    await getStockCount(request({}, { params: { id: 'x' } as never }), res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe('stockCountStatus', () => {
  it('incluye quién más está contando hoy a quien puede contar', async () => {
    (getDailyCountStatus as jest.Mock).mockResolvedValue({ doneToday: false, last: null });
    (getOthersInProgress as jest.Mock).mockResolvedValue([{ name: 'Estefany Ruiz', countedCount: 3, updatedAt: new Date() }]);
    db.stockCountDraft.findUnique.mockResolvedValue(null);
    const res = response();
    await stockCountStatus(request(), res);
    expect(res.json.mock.calls[0][0].data.othersInProgress).toHaveLength(1);
  });

  it('a quien sólo ve los conteos no le muestra borradores', async () => {
    (getDailyCountStatus as jest.Mock).mockResolvedValue({ doneToday: false, last: null });
    const res = response();
    await stockCountStatus(request({}, { moduleAccess: { inventory: { view: true, counts: true, count: false } } as never }), res);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ draft: null, othersInProgress: [] });
    expect(getOthersInProgress).not.toHaveBeenCalled();
  });
});
