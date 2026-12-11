import { PrismaClient } from '@prisma/client';
import { AdminDashboardStrategy } from '../strategies/admin.strategy';
import { SalesDashboardStrategy } from '../strategies/sales.strategy';
import { COLLECTED_PAYMENTS } from '../../collectedPayments';

/** Lunes 2026-08-10, 22:00 en la clínica (ya es día 11 en UTC). */
const NOW = new Date('2026-08-11T03:00:00.000Z');

type Call = { model: string; method: string; where: any };

/** Prisma falso: registra cada consulta y responde lo que diga `answers` o vacío. */
function fakePrisma(answers: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const empty = (method: string) => {
    if (method === 'aggregate') return { _sum: {}, _count: 0 };
    if (method === 'count') return 0;
    return [];
  };
  const model = (name: string) => new Proxy({}, {
    get: (_t, method: string) => async (args?: { where?: unknown }) => {
      calls.push({ model: name, method, where: args?.where });
      // La caja de hoy también lee pagos (los anulados): sólo se responde a
      // las consultas de dinero cobrado.
      const collectedQuery = name !== 'payment' || (args?.where as { voidedAt?: unknown })?.voidedAt === null;
      const answer = collectedQuery ? answers[`${name}.${method}`] : undefined;
      return (typeof answer === 'function' ? answer(args) : answer) ?? empty(method);
    },
  });
  const prisma = new Proxy({}, { get: (_t, name: string) => model(name) }) as unknown as PrismaClient;
  return { prisma, calls };
}

const iso = (range: { gte: Date; lt: Date }) => [range.gte.toISOString(), range.lt.toISOString()];

describe('tablero del administrador: dinero del período', () => {
  beforeAll(() => { jest.useFakeTimers().setSystemTime(NOW); });
  afterAll(() => { jest.useRealTimers(); });

  it('suma lo mismo que Pagos: cobrado, productos, devuelto y neto, en días de la clínica', async () => {
    const { prisma, calls } = fakePrisma({
      'payment.aggregate': { _sum: { amountPaid: 500 } },
      'productSale.aggregate': { _sum: { total: 80 } },
      'balanceWithdrawal.aggregate': { _sum: { amount: 30 } },
      'payment.groupBy': [{ paymentMethod: 'cash', _sum: { amountPaid: 500 } }],
      'payment.findMany': [
        // 31 de julio a las 21:00 de la clínica: es julio, aunque en UTC ya sea agosto
        { paymentDate: new Date('2026-08-01T02:00:00.000Z'), amountPaid: 200 },
        { paymentDate: new Date('2026-08-10T15:00:00.000Z'), amountPaid: 300 },
      ],
    });
    const data = await new AdminDashboardStrategy(prisma).execute('admin', { period: 'month' });

    expect(data.financials).toMatchObject({
      collected: 500, productSales: 80, withdrawn: 30, net: 550,
      dateFrom: '2026-07-11', dateTo: '2026-08-10',
      monthlyRevenue: [{ month: '2026-07', amount: 200 }, { month: '2026-08', amount: 300 }],
      paymentsByMethod: [{ method: 'cash', amount: 500 }],
    });
    expect(data.financials).not.toHaveProperty('paidRevenue');
    expect(data.financials).not.toHaveProperty('pendingRevenue');

    // Nada de órdenes de pago: sólo dinero.
    expect(calls.some((c) => c.model === 'paymentOrder')).toBe(false);
    const expected = ['2026-07-11T05:00:00.000Z', '2026-08-11T05:00:00.000Z'];
    // (La caja de hoy y el ritmo diario leen pagos de sus propios días.)
    const payments = calls.filter((c) => c.model === 'payment' && c.where?.paymentDate?.lt
      && iso(c.where.paymentDate).join() === expected.join());
    expect(new Set(payments.map((c) => c.method))).toEqual(new Set(['aggregate', 'findMany', 'groupBy']));
    for (const call of payments) expect(call.where).toMatchObject(COLLECTED_PAYMENTS);
    for (const name of ['productSale', 'balanceWithdrawal']) {
      const call = calls.find((c) => c.model === name && c.method === 'aggregate'
        && iso(c.where.createdAt).join() === expected.join());
      expect(call?.where.voidedAt).toBeNull();
    }
  });

  it.each([
    ['today', '2026-08-10', '2026-08-10T05:00:00.000Z'],
    ['week', '2026-08-04', '2026-08-04T05:00:00.000Z'],
    ['year', '2025-08-11', '2025-08-11T05:00:00.000Z'],
  ])('período %s: desde %s hasta hoy (día de la clínica, no UTC)', async (period, dateFrom, gte) => {
    const { prisma, calls } = fakePrisma();
    const data = await new AdminDashboardStrategy(prisma).execute('admin', { period: period as 'today' });

    expect(data.financials.dateFrom).toBe(dateFrom);
    expect(data.financials.dateTo).toBe('2026-08-10');
    const ranges = calls
      .filter((c) => c.model === 'payment' && c.method === 'aggregate' && c.where?.paymentDate?.lt)
      .map((c) => iso(c.where.paymentDate).join());
    expect(ranges).toContain([gte, '2026-08-11T05:00:00.000Z'].join());
  });

  it.each([
    ['today', '2026-08-09T05:00:00.000Z', '2026-08-10T05:00:00.000Z'],
    ['week', '2026-07-28T05:00:00.000Z', '2026-08-04T05:00:00.000Z'],
    ['month', '2026-06-11T05:00:00.000Z', '2026-07-11T05:00:00.000Z'],
    ['year', '2024-08-11T05:00:00.000Z', '2025-08-11T05:00:00.000Z'],
  ])('período %s: la tendencia compara con el período anterior del mismo tamaño', async (period, gte, lt) => {
    // Sólo el período anterior tiene cobros: así se ve de dónde sale el dato.
    const { prisma, calls } = fakePrisma({
      'payment.aggregate': (args: { where: { paymentDate: { gte: Date; lt: Date } } }) => ({
        _sum: { amountPaid: iso(args.where.paymentDate).join() === [gte, lt].join() ? 640 : 0 },
      }),
    });
    const data = await new AdminDashboardStrategy(prisma).execute('admin', { period: period as 'today' });

    expect(data.financials.previousCollected).toBe(640);
    expect(data.financials.collected).toBe(0);
    const call = calls.find((c) => c.model === 'payment' && c.method === 'aggregate'
      && c.where?.paymentDate?.lt && iso(c.where.paymentDate).join() === [gte, lt].join());
    expect(call?.where).toMatchObject(COLLECTED_PAYMENTS);
  });

  it('pacientes nuevos: agrupa y rellena por día de la clínica', async () => {
    const { prisma } = fakePrisma({
      // 9 de agosto a las 20:00 de la clínica (día 10 en UTC)
      'patient.findMany': [{ createdAt: new Date('2026-08-10T01:00:00.000Z') }],
    });
    const data = await new AdminDashboardStrategy(prisma).execute('admin', { period: 'week' });

    expect(data.patients.total).toBe(1);
    expect(data.patients.byPeriod.map((p) => p.period)).toEqual([
      '2026-08-04', '2026-08-05', '2026-08-06', '2026-08-07', '2026-08-08', '2026-08-09', '2026-08-10',
    ]);
    expect(data.patients.byPeriod.find((p) => p.period === '2026-08-09')!.count).toBe(1);
    expect(data.patients.byPeriod.find((p) => p.period === '2026-08-10')!.count).toBe(0);
  });
});

describe('tablero de ventas: vendido por mes de la clínica', () => {
  beforeAll(() => { jest.useFakeTimers().setSystemTime(NOW); });
  afterAll(() => { jest.useRealTimers(); });

  it('una venta de la noche del último día del mes cuenta en ese mes', async () => {
    const { prisma, calls } = fakePrisma({
      'serviceInstance.findMany': [
        { createdAt: new Date('2026-08-01T02:00:00.000Z'), finalPrice: 400 },
        { createdAt: new Date('2026-08-05T15:00:00.000Z'), finalPrice: 100 },
      ],
    });
    const data = await new SalesDashboardStrategy(prisma).execute('user-1', { period: 'month' });

    expect(data.sales.monthlyRevenue).toEqual([
      { month: '2026-07', amount: 400 }, { month: '2026-08', amount: 100 },
    ]);
    const call = calls.find((c) => c.model === 'serviceInstance' && c.method === 'findMany')!;
    expect(iso(call.where.createdAt)).toEqual(['2026-07-11T05:00:00.000Z', '2026-08-11T05:00:00.000Z']);
  });
});
