import { PrismaClient } from '@prisma/client';
import { monthsBeforeKey, periodRange } from '../clinicPeriod';
import { getPaymentTotals, parsePaymentListQuery, paymentListWhere } from '../paymentListing';

const TODAY = '2026-12-09';
const noFilters = parsePaymentListQuery({}, TODAY);

describe('filtros de la lista de pagos', () => {
  it('sin filtros: página 1, 10 por página, sin fechas', () => {
    expect(noFilters).toMatchObject({ page: 1, limit: 10, dateFrom: null, dateTo: null, includeVoided: false });
    expect(paymentListWhere(noFilters)).toEqual({});
  });

  it('los periodos hechos terminan hoy', () => {
    expect(periodRange('today', TODAY)).toEqual({ dateFrom: TODAY, dateTo: TODAY });
    expect(periodRange('week', TODAY)).toEqual({ dateFrom: '2026-12-03', dateTo: TODAY });
    expect(periodRange('month', TODAY)).toEqual({ dateFrom: '2026-11-10', dateTo: TODAY });
    expect(periodRange('3months', TODAY)).toEqual({ dateFrom: '2026-09-10', dateTo: TODAY });
  });

  it('un mes atrás desde un día que ese mes no tiene cae en su último día', () => {
    expect(monthsBeforeKey('2026-03-31', 1)).toBe('2026-02-28');
    expect(monthsBeforeKey('2026-01-15', 3)).toBe('2025-10-15');
  });

  it('el rango son días de la clínica, ambos incluidos', () => {
    const where = paymentListWhere(parsePaymentListQuery({ dateFrom: '2026-12-01', dateTo: '2026-12-02' }, TODAY));
    // Lima es UTC-5: el día empieza a las 05:00 UTC.
    expect(where.paymentDate).toEqual({ gte: new Date('2026-12-01T05:00:00.000Z'), lt: new Date('2026-12-03T05:00:00.000Z') });
  });

  it('rechaza lo que no se entiende', () => {
    const bad = [
      { period: 'year' }, { dateFrom: '2026-13-01' }, { dateFrom: 'ayer' },
      { dateFrom: '2026-12-05', dateTo: '2026-12-01' }, { period: 'week', dateFrom: '2026-12-01' },
      { paymentMethod: 'bitcoin' }, { paymentType: 'x' }, { patientId: ['a', 'b'] }, { dateFrom: ['2026-12-01'] },
    ];
    for (const query of bad) expect(() => parsePaymentListQuery(query, TODAY)).toThrow();
  });

  it('método, tipo y búsqueda por palabras van al servidor', () => {
    const where = paymentListWhere(parsePaymentListQuery({ paymentMethod: 'yape', paymentType: 'reservation', search: ' ana  4567 ' }, TODAY));
    expect(where).toMatchObject({ paymentMethod: 'yape', paymentType: 'reservation' });
    expect(where.AND).toHaveLength(2);
  });

  it('el tamaño de página tiene tope', () => {
    expect(parsePaymentListQuery({ limit: '5000' }, TODAY).limit).toBe(100);
  });
});

describe('totales de pagos', () => {
  const fakeDb = (rows: { paymentMethod: string; amount: number; count: number }[]) => {
    const calls: Record<string, unknown> = {};
    const db = {
      payment: {
        groupBy: async (args: { where: unknown }) => {
          calls.groupBy = args.where;
          return rows.map((r) => ({ paymentMethod: r.paymentMethod, _sum: { amountPaid: r.amount }, _count: r.count }));
        },
        aggregate: async (args: { where: unknown }) => { calls.period = args.where; return { _sum: { amountPaid: 300.3 } }; },
      },
      balanceWithdrawal: { aggregate: async (args: { where: unknown }) => { calls.withdrawn = args.where; return { _sum: { amount: 50 } }; } },
      productSale: { aggregate: async (args: { where: unknown }) => { calls.products = args.where; return { _sum: { total: 20 } }; } },
    } as unknown as PrismaClient;
    return { db, calls };
  };

  it('lo pagado con saldo a favor no es dinero que entró', async () => {
    const { db, calls } = fakeDb([
      { paymentMethod: 'account_credit', amount: 150, count: 2 },
      { paymentMethod: 'yape', amount: 100.1, count: 1 },
      { paymentMethod: 'cash', amount: 200.2, count: 3 },
    ]);
    const totals = await getPaymentTotals(db, noFilters);
    expect(totals.collected).toBe(300.3);
    expect(totals.collectedCount).toBe(4);
    expect(totals.paidWithBalance).toBe(150);
    expect(totals.paidWithBalanceCount).toBe(2);
    expect(totals.byMethod.map((m) => m.method)).toEqual(['cash', 'yape']);
    // Los anulados nunca suman, aunque la lista los muestre.
    expect(calls.groupBy).toMatchObject({ voidedAt: null });
  });

  it('el cuadre del periodo ignora los demás filtros y resta lo devuelto', async () => {
    const { db, calls } = fakeDb([{ paymentMethod: 'yape', amount: 10, count: 1 }]);
    const filters = parsePaymentListQuery({ paymentMethod: 'yape', search: 'ana', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, TODAY);
    const totals = await getPaymentTotals(db, filters);
    expect(totals.collected).toBe(10);
    expect(totals.period).toEqual({ collected: 300.3, productSales: 20, withdrawn: 50, net: 270.3 });
    const range = { gte: new Date('2026-12-01T05:00:00.000Z'), lt: new Date('2026-12-02T05:00:00.000Z') };
    expect(calls.period).toEqual({ voidedAt: null, paymentMethod: { not: 'account_credit' }, paymentDate: range });
    expect(calls.withdrawn).toEqual({ createdAt: range, voidedAt: null });
    expect(calls.products).toEqual({ createdAt: range, voidedAt: null });
  });
});
