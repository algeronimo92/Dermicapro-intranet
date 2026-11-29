import prisma from '../../../config/database';
import { daysOfStock, getUsageReport } from '../stockUsage.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {
  inventoryMovement: { findMany: jest.fn() },
  stockCount: { count: jest.fn() },
} }));
const db = prisma as unknown as { inventoryMovement: { findMany: jest.Mock }; stockCount: { count: jest.Mock } };

const NOW = new Date('2026-11-29T12:00:00.000Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const out = (productId: string, quantity: number, days: number) => ({ productId, type: 'out', quantity, createdAt: daysAgo(days) });
const adjustIn = (productId: string, quantity: number, days: number) => ({ productId, type: 'in', quantity, createdAt: daysAgo(days) });

beforeEach(() => {
  jest.resetAllMocks();
  db.stockCount.count.mockResolvedValue(3);
});

describe('getUsageReport', () => {
  it('suma lo que los conteos encontraron de menos en 7 días y promedia las últimas 4 semanas', async () => {
    db.inventoryMovement.findMany.mockResolvedValue([out('p1', 2, 1), out('p1', 3, 5), out('p1', 7, 20)]);
    const report = await getUsageReport(NOW);
    expect(report.byProduct.p1).toEqual({ last7Days: 5, weeklyAverage: 3 });
    expect(report.countsLast7Days).toBe(3);
  });

  it('una corrección hacia arriba descuenta del consumo, sin bajar de cero', async () => {
    db.inventoryMovement.findMany.mockResolvedValue([out('p1', 4, 2), adjustIn('p1', 1, 1), adjustIn('p2', 5, 1)]);
    const report = await getUsageReport(NOW);
    expect(report.byProduct.p1.last7Days).toBe(3);
    expect(report.byProduct.p2).toBeUndefined();
  });

  it('sólo cuenta ajustes y salidas de consumo: ni compras ni devoluciones al proveedor', async () => {
    db.inventoryMovement.findMany.mockResolvedValue([]);
    await getUsageReport(NOW);
    const where = db.inventoryMovement.findMany.mock.calls[0][0].where;
    expect(where.reason.in).toEqual(['adjustment', 'sale', 'internal_use', 'loss']);
    expect(where.createdAt.gte).toEqual(daysAgo(28));
  });
});

describe('daysOfStock', () => {
  it('días que alcanza el stock al ritmo semanal', () => {
    expect(daysOfStock(6, 7)).toBe(6);
    expect(daysOfStock(2, 3)).toBe(4);
    expect(daysOfStock(0, 3)).toBe(0);
  });

  it('sin consumo no hay estimación', () => {
    expect(daysOfStock(5, 0)).toBeNull();
  });
});
