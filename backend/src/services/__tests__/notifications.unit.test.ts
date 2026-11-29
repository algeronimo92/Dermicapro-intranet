import prisma from '../../config/database';
import { getModuleAccess } from '../moduleAccess.service';
import { getUserNotifications, unusualDropsNotice } from '../notifications.service';
import { findUnusualLines, getDailyCountStatus, getOthersInProgress } from '../inventory/stockCounts.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {
  product: { count: jest.fn(), findMany: jest.fn(), fields: { minStock: 'min_stock' } },
  stockCount: { findMany: jest.fn() },
  stockCountItem: { fields: { expectedStock: 'expected_stock' } },
} }));
jest.mock('../moduleAccess.service', () => ({ getModuleAccess: jest.fn() }));
jest.mock('../inventory/stockCounts.service', () => ({
  UNUSUAL_MIN_UNITS: 3,
  getDailyCountStatus: jest.fn(),
  getOthersInProgress: jest.fn(),
  findUnusualLines: jest.fn(),
}));

const db = prisma as unknown as { product: Record<string, jest.Mock>; stockCount: { findMany: jest.Mock } };
const access = getModuleAccess as jest.Mock;
const daily = getDailyCountStatus as jest.Mock;
const others = getOthersInProgress as jest.Mock;
const unusual = findUnusualLines as jest.Mock;
const canView = (view: boolean, count = false) => ({ inventory: { view, count } });
const NONE = { lowStock: null, dailyCount: null, unusualDrops: null };

beforeEach(() => {
  jest.resetAllMocks();
  db.product.count.mockResolvedValue(2);
  db.product.findMany.mockResolvedValue([{ id: 'p1', name: 'Sérum', stock: 0, minStock: 2 }]);
  db.stockCount.findMany.mockResolvedValue([]);
  access.mockResolvedValue(canView(true));
  daily.mockResolvedValue({ doneToday: false, last: null });
  others.mockResolvedValue([]);
  unusual.mockResolvedValue(new Map());
});

describe('aviso de stock bajo', () => {
  it.each(['sales', 'assistant', 'medical_staff', 'accountant'])('%s no lo recibe y no se consultan productos', async role => {
    expect(await getUserNotifications('u1', role)).toEqual(NONE);
    expect(db.product.count).not.toHaveBeenCalled();
    expect(db.product.findMany).not.toHaveBeenCalled();
  });

  it('inventario sin acceso a Inventario tampoco lo recibe', async () => {
    access.mockResolvedValue(canView(false));
    expect(await getUserNotifications('u1', 'inventory')).toEqual(NONE);
    expect(db.product.count).not.toHaveBeenCalled();
  });

  it.each(['admin', 'inventory'])('%s recibe cuántos y cuáles, agotados primero', async role => {
    const result = await getUserNotifications('u1', role);
    expect(result.lowStock?.count).toBe(2);
    expect(result.lowStock?.items).toHaveLength(1);
    const query = db.product.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ isActive: true, stock: { lte: 'min_stock' } });
    expect(query.orderBy[0]).toEqual({ stock: 'asc' });
  });
});

describe('aviso del conteo del día', () => {
  it('quien no registra conteos no lo recibe', async () => {
    const result = await getUserNotifications('u1', 'inventory');
    expect(result.dailyCount).toBeNull();
    expect(daily).not.toHaveBeenCalled();
  });

  it('quien registra conteos sabe si falta el de hoy y quién hizo el último', async () => {
    access.mockResolvedValue(canView(true, true));
    const createdAt = new Date('2026-11-28T15:00:00.000Z');
    daily.mockResolvedValue({ doneToday: false, last: { id: 'c1', createdAt, createdBy: { id: 'u2', firstName: 'Ana', lastName: 'Ruiz' } } });
    const result = await getUserNotifications('u1', 'inventory');
    expect(result.dailyCount).toEqual({ doneToday: false, lastAt: createdAt, lastBy: 'Ana Ruiz', inProgressBy: [] });
  });

  it('sin conteos todavía, el de hoy está pendiente', async () => {
    access.mockResolvedValue(canView(true, true));
    expect((await getUserNotifications('u1', 'admin')).dailyCount).toEqual({ doneToday: false, lastAt: null, lastBy: null, inProgressBy: [] });
  });

  it('se decide por el permiso, no por el rol: una asistente a la que se delegó el conteo lo recibe, sin stock bajo', async () => {
    access.mockResolvedValue(canView(true, true));
    const result = await getUserNotifications('u1', 'assistant');
    expect(result.dailyCount).toMatchObject({ doneToday: false });
    expect(result.lowStock).toBeNull();
    expect(result.unusualDrops).toBeNull();
    expect(db.product.count).not.toHaveBeenCalled();
    expect(db.product.findMany).not.toHaveBeenCalled();
  });

  it('dice quién está contando hoy mientras el de hoy siga pendiente', async () => {
    access.mockResolvedValue(canView(true, true));
    others.mockResolvedValue([{ name: 'Estefany Ruiz', countedCount: 120, updatedAt: new Date() }]);
    expect((await getUserNotifications('u1', 'inventory')).dailyCount?.inProgressBy).toEqual(['Estefany Ruiz']);
    expect(others).toHaveBeenCalledWith('u1');
  });
});

describe('aviso de bajas fuera de lo normal', () => {
  const now = new Date('2026-11-29T15:00:00.000Z');

  it('sólo lo recibe el admin', async () => {
    await getUserNotifications('u1', 'inventory');
    expect(db.stockCount.findMany).not.toHaveBeenCalled();
    await getUserNotifications('u1', 'admin');
    expect(db.stockCount.findMany).toHaveBeenCalled();
  });

  it('mira los conteos de los últimos 3 días y sólo las líneas que podrían ser inusuales', async () => {
    db.stockCount.findMany.mockResolvedValue([]);
    expect(await unusualDropsNotice(now)).toBeNull();
    const query = db.stockCount.findMany.mock.calls[0][0];
    // Desde las 00:00 en Lima de anteayer.
    expect(query.where.createdAt.gte).toEqual(new Date('2026-11-27T05:00:00.000Z'));
    expect(query.select.items.where).toEqual({ countedStock: { lt: 'expected_stock' } });
    expect(unusual).not.toHaveBeenCalled();
  });

  it('cuenta los conteos con alguna baja inusual y enlaza al más reciente', async () => {
    const c2 = { id: 'c2', createdAt: new Date('2026-11-29T14:00:00.000Z'), items: [{ productId: 'p1', expectedStock: 10, countedStock: 2, lossQuantity: null }] };
    const c1 = { id: 'c1', createdAt: new Date('2026-11-28T14:00:00.000Z'), items: [{ productId: 'p1', expectedStock: 10, countedStock: 9, lossQuantity: null }] };
    const c0 = { id: 'c0', createdAt: new Date('2026-11-27T14:00:00.000Z'), items: [{ productId: 'p2', expectedStock: 40, countedStock: 30, lossQuantity: null }] };
    db.stockCount.findMany.mockResolvedValue([c2, c1, c0]);
    unusual.mockResolvedValue(new Map([['c2', new Set(['p1'])], ['c0', new Set(['p2'])]]));
    expect(await unusualDropsNotice(now)).toEqual({ count: 2, latest: { countId: 'c2', createdAt: c2.createdAt } });
    // c1 sólo bajó 1: ni se evalúa.
    expect(unusual.mock.calls[0][0].map((c: { id: string }) => c.id)).toEqual(['c2', 'c0']);
  });

  it('sin bajas inusuales no hay aviso', async () => {
    db.stockCount.findMany.mockResolvedValue([{ id: 'c1', createdAt: now, items: [{ productId: 'p1', expectedStock: 40, countedStock: 30, lossQuantity: null }] }]);
    unusual.mockResolvedValue(new Map([['c1', new Set()]]));
    expect(await unusualDropsNotice(now)).toBeNull();
  });
});
