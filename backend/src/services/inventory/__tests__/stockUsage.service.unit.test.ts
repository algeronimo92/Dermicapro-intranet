import prisma from '../../../config/database';
import { dbRoleContext } from '../../../config/dbRoleContext';
import {
  computeUsage,
  daysOfStock,
  getUsageReport,
  type UsageData,
  type UsageLine,
  weeklyAveragesBefore,
} from '../stockUsage.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {
  $queryRaw: jest.fn(),
  inventoryMovement: { findMany: jest.fn(), groupBy: jest.fn() },
  product: { findMany: jest.fn() },
  stockCount: { count: jest.fn() },
} }));
const db = prisma as unknown as {
  $queryRaw: jest.Mock;
  inventoryMovement: { findMany: jest.Mock; groupBy: jest.Mock };
  product: { findMany: jest.Mock };
  stockCount: { count: jest.Mock };
};

// 29 nov 2026, 12:00 en Lima (17:00 UTC).
const NOW = new Date('2026-11-29T17:00:00.000Z');
/** Las 12:00 en Lima de hace n días. */
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const line = (productId: string, shortage: number, days: number, prevDays: number | null): UsageLine =>
  ({ productId, shortage, countedAt: daysAgo(days), prevAt: prevDays === null ? null : daysAgo(prevDays) });
const data = (lines: UsageLine[], extra: Partial<UsageData> = {}): UsageData =>
  ({ lines, legacy: [], starts: new Map(), ...extra });

describe('computeUsage: el faltante se reparte entre los días desde el conteo anterior', () => {
  it('tras un hueco de 3 semanas, 30 de faltante son 10 por semana (no 30 en 7 días)', () => {
    const usage = computeUsage(data([line('p1', 30, 0, 21)]), NOW);
    expect(usage.p1).toEqual({ last7Days: 10, weeklyAverage: 10 });
  });

  it('con conteo diario, cada faltante cae en su día', () => {
    const lines = Array.from({ length: 28 }, (_, d) => line('p1', 2, d, d + 1));
    expect(computeUsage(data(lines), NOW).p1).toEqual({ last7Days: 14, weeklyAverage: 14 });
  });

  it('con conteo semanal, el ritmo no se diluye porque el último conteo cubra un solo día de esta semana', () => {
    // Conteos hace 13 y hace 6 días, 7 de faltante cada uno: 7 por semana.
    const usage = computeUsage(data([line('p1', 7, 13, 20), line('p1', 7, 6, 13)]), NOW);
    expect(usage.p1.last7Days).toBe(7);
    expect(usage.p1.weeklyAverage).toBe(7);
    expect(daysOfStock(7, usage.p1.last7Days)).toBe(7);
  });

  it('un producto nuevo reparte su primer faltante desde su primera entrada', () => {
    // Llegó hace 3 días y hoy faltan 6: 2 por día, 14 por semana.
    const usage = computeUsage(data([line('p1', 6, 0, null)], { starts: new Map([['p1', daysAgo(3)]]) }), NOW);
    expect(usage.p1).toEqual({ last7Days: 14, weeklyAverage: 14 });
  });

  it('sin fecha de inicio, el primer faltante cae en el día del conteo', () => {
    expect(computeUsage(data([line('p1', 5, 2, null)]), NOW).p1.last7Days).toBe(35);
  });

  it('el faltante que viene de una baja con motivo ya llega descontado: lo que queda es uso normal', () => {
    // 5 de faltante, 3 anotadas como baja: la consulta trae shortage = 2.
    expect(computeUsage(data([line('p1', 2, 0, 1)]), NOW).p1.last7Days).toBe(14);
    // Todo el faltante fue baja con motivo: no hay consumo.
    expect(computeUsage(data([line('p2', 0, 0, 1)]), NOW).p2).toBeUndefined();
  });

  it('las salidas antiguas sin línea de conteo cuentan el día en que ocurrieron, y los demás días de ese tiempo cuentan en cero', () => {
    // Antes, 4 unidades de un solo día se llevaban a una semana (28 por semana).
    // El sistema viejo registraba cada salida: los días sin salida fueron cero.
    const usage = computeUsage(data([], { legacy: [{ productId: 'p1', at: daysAgo(2), units: 4 }] }), NOW);
    expect(usage.p1).toEqual({ last7Days: 5.6, weeklyAverage: 1.1 });
  });

  it('una corrección antigua hacia arriba descuenta, sin bajar de cero', () => {
    const usage = computeUsage(data([line('p1', 4, 0, 1)], {
      legacy: [{ productId: 'p1', at: daysAgo(0), units: -1 }, { productId: 'p2', at: daysAgo(1), units: -5 }],
    }), NOW);
    expect(usage.p1.last7Days).toBe(3);
    expect(usage.p2).toBeUndefined();
  });

  it('lo de antes de las 4 semanas no cuenta, ni lo que es posterior a la fecha', () => {
    const usage = computeUsage(data([line('p1', 40, 30, 31), line('p2', 3, -1, 0)]), NOW);
    expect(usage.p1).toBeUndefined();
    expect(usage.p2).toBeUndefined();
  });

  it('un faltante cuyo periodo empezó antes de la ventana sólo aporta lo que cae dentro', () => {
    // 60 en 60 días: 1 por día, la ventana de 28 días tiene 28.
    const usage = computeUsage(data([line('p1', 60, 0, 60)]), NOW);
    expect(usage.p1).toEqual({ last7Days: 7, weeklyAverage: 7 });
  });

  it('dos conteos el mismo día no reparten hacia atrás', () => {
    const at = new Date(NOW.getTime() - 60 * 60 * 1000);
    const usage = computeUsage(data([{ productId: 'p1', shortage: 3, countedAt: NOW, prevAt: at }]), NOW);
    expect(usage.p1.last7Days).toBe(21);
  });
});

describe('getUsageReport', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    db.stockCount.count.mockResolvedValue(3);
    db.inventoryMovement.findMany.mockResolvedValue([]);
    db.inventoryMovement.groupBy.mockResolvedValue([]);
    db.product.findMany.mockResolvedValue([]);
  });

  it('lee como dueño de la base: quien sólo ve el stock no tiene acceso a las líneas de conteo', async () => {
    const roles: (string | null | undefined)[] = [];
    db.$queryRaw.mockImplementation(() => { roles.push(dbRoleContext.getStore()?.dbRole); return Promise.resolve([]); });
    db.stockCount.count.mockImplementation(() => { roles.push(dbRoleContext.getStore()?.dbRole); return Promise.resolve(0); });
    await dbRoleContext.run({ dbRole: 'emp_x' }, () => getUsageReport(NOW));
    expect(roles).toEqual([null, null]);
  });

  it('las salidas antiguas son sólo las que no vienen de una línea de conteo', async () => {
    db.$queryRaw.mockResolvedValue([]);
    await getUsageReport(NOW);
    const where = db.inventoryMovement.findMany.mock.calls[0][0].where;
    expect(where.reason.in).toEqual(['adjustment', 'sale', 'sale_void', 'internal_use', 'loss']);
    expect(where.stockCountItemId).toBeNull();
    // Ventana de 28 días de la clínica: desde las 00:00 en Lima de hace 27 días.
    expect(where.createdAt.gte).toEqual(new Date('2026-11-02T05:00:00.000Z'));
  });

  it('el producto que se cuenta por primera vez arranca en su primera entrada', async () => {
    db.$queryRaw.mockResolvedValue([line('p1', 6, 0, null)]);
    db.inventoryMovement.groupBy.mockResolvedValue([{ productId: 'p1', _min: { createdAt: daysAgo(3) } }]);
    db.product.findMany.mockResolvedValue([{ id: 'p1', createdAt: daysAgo(40) }]);
    const report = await getUsageReport(NOW);
    expect(report.byProduct.p1.last7Days).toBe(14);
    expect(report.countsLast7Days).toBe(3);
  });

  it('sin entradas, arranca en la creación del producto', async () => {
    db.$queryRaw.mockResolvedValue([line('p1', 6, 0, null)]);
    db.product.findMany.mockResolvedValue([{ id: 'p1', createdAt: daysAgo(6) }]);
    expect((await getUsageReport(NOW)).byProduct.p1.last7Days).toBe(7);
  });
});

describe('weeklyAveragesBefore', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    db.inventoryMovement.findMany.mockResolvedValue([]);
    db.inventoryMovement.groupBy.mockResolvedValue([]);
    db.product.findMany.mockResolvedValue([]);
  });

  it('no cuenta el propio conteo ni lo posterior', async () => {
    db.$queryRaw.mockResolvedValue([line('p1', 2, 2, 3), line('p1', 50, 1, 2), line('p1', 9, 0, 1)]);
    const result = await weeklyAveragesBefore([{ key: 'c1', at: daysAgo(1), productIds: ['p1'] }]);
    expect(result.get('c1')).toEqual({ p1: 14 });
  });

  it('sin productos que revisar no consulta nada', async () => {
    expect((await weeklyAveragesBefore([{ key: 'c1', at: NOW, productIds: [] }])).size).toBe(0);
    expect(db.$queryRaw).not.toHaveBeenCalled();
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
