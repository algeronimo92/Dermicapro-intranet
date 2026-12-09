import { PrismaClient } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import { parseAnalyticsFilters } from '../../controllers/analytics.controller';
import { AnalyticsRange, BaseAnalyticsStrategy } from '../analytics/strategies/BaseAnalyticsStrategy';
import { FinancialAnalyticsStrategy } from '../analytics/strategies/FinancialAnalyticsStrategy';
import { ExecutiveSummaryStrategy } from '../analytics/strategies/ExecutiveSummaryStrategy';
import { clinicDaysToInstants, rollingPeriodKeys } from '../clinicPeriod';
import { AnalyticsFilters, ExecutiveSummaryData, FinancialAnalyticsData } from '../../types/analytics.types';

class Probe extends BaseAnalyticsStrategy<unknown> {
  range(filters?: AnalyticsFilters, todayKey?: string): AnalyticsRange {
    return this.getDateRange(filters, todayKey);
  }
}
const probe = new Probe({} as PrismaClient);

// Prisma falso: responde lo que se le configure por `modelo.método` (valor o función) y vacío en lo demás.
function fakePrisma(answers: Record<string, unknown> = {}) {
  const calls: { key: string; args: any }[] = [];
  const empty = (method: string) => (method === 'aggregate' ? { _sum: {}, _count: 0 } : method === 'count' ? 0 : []);
  const model = (name: string) => new Proxy({}, {
    get: (_t, method: string) => async (args?: unknown) => {
      const key = `${name}.${method}`;
      calls.push({ key, args });
      const answer = answers[key];
      const value = typeof answer === 'function' ? answer(args) : answer;
      return value === undefined ? empty(method) : value;
    },
  });
  const prisma = new Proxy({}, { get: (_t, name: string) => model(name) }) as unknown as PrismaClient;
  return { prisma, calls };
}

describe('periodo de las analíticas: días de la clínica, igual que Pagos', () => {
  const today = '2026-12-09';

  it('«Hoy» es el día de la clínica completo (de 00:00 a 00:00 de Lima)', () => {
    expect(probe.range({ period: 'today' }, today)).toEqual({
      gte: new Date('2026-12-09T05:00:00.000Z'),
      lt: new Date('2026-12-10T05:00:00.000Z'),
    });
  });

  it.each(['today', 'week', 'month', 'year'] as const)('«%s» cubre los mismos días que rollingPeriodKeys', (period) => {
    const { dateFrom, dateTo } = rollingPeriodKeys(period, today);
    expect(probe.range({ period }, today)).toEqual(clinicDaysToInstants(dateFrom, dateTo));
  });

  it('semana = 7 días, mes = un mes de calendario, año = doce, todos terminan hoy', () => {
    expect(probe.range({ period: 'week' }, today).gte).toEqual(new Date('2026-12-03T05:00:00.000Z'));
    expect(probe.range({ period: 'month' }, today).gte).toEqual(new Date('2026-11-10T05:00:00.000Z'));
    expect(probe.range({ period: 'year' }, today).gte).toEqual(new Date('2025-12-10T05:00:00.000Z'));
    expect(probe.range(undefined, today)).toEqual(probe.range({ period: 'month' }, today));
  });

  it('rango personalizado: los dos días incluidos, completos', () => {
    expect(probe.range({ period: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' })).toEqual({
      gte: new Date('2026-11-01T05:00:00.000Z'),
      lt: new Date('2026-12-01T05:00:00.000Z'),
    });
  });

  it('rango personalizado incompleto o al revés: 400', () => {
    expect(() => probe.validateFilters({ period: 'custom', startDate: '2026-11-01' })).toThrow(AppError);
    expect(() => probe.validateFilters({ period: 'custom', startDate: '2026-11-02', endDate: '2026-11-01' })).toThrow(AppError);
  });
});

describe('parseAnalyticsFilters', () => {
  const status = (query: Record<string, unknown>): number | null => {
    try { parseAnalyticsFilters(query as never); return null; } catch (error) { return (error as AppError).statusCode; }
  };

  it('sin periodo es «mes»; los periodos hechos ignoran las fechas', () => {
    expect(parseAnalyticsFilters({})).toEqual({ period: 'month' });
    expect(parseAnalyticsFilters({ period: 'week', startDate: 'x' })).toEqual({ period: 'week' });
  });

  it('personalizado con días AAAA-MM-DD', () => {
    expect(parseAnalyticsFilters({ period: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' }))
      .toEqual({ period: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' });
  });

  it('acepta la medianoche UTC que mandaba la pantalla anterior como ese mismo día', () => {
    expect(parseAnalyticsFilters({ period: 'custom', startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-30T00:00:00.000Z' }))
      .toEqual({ period: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' });
  });

  it('400 con periodo desconocido, fecha ilegible, fecha con hora, fechas que faltan o al revés', () => {
    expect(status({ period: 'decade' })).toBe(400);
    expect(status({ period: 'custom' })).toBe(400);
    expect(status({ period: 'custom', startDate: '2026-11-01' })).toBe(400);
    expect(status({ period: 'custom', startDate: 'ayer', endDate: '2026-11-30' })).toBe(400);
    expect(status({ period: 'custom', startDate: '2026-02-31', endDate: '2026-03-30' })).toBe(400);
    expect(status({ period: 'custom', startDate: '2026-11-01T15:30:00.000Z', endDate: '2026-11-30' })).toBe(400);
    expect(status({ period: 'custom', startDate: ['2026-11-01'], endDate: '2026-11-30' })).toBe(400);
    expect(status({ period: 'custom', startDate: '2026-11-30', endDate: '2026-11-01' })).toBe(400);
  });
});

describe('analítica financiera', () => {
  const range = clinicDaysToInstants('2026-11-01', '2026-11-30');
  // 30 de noviembre, 9 p. m. en Lima = 1 de diciembre 02:00 UTC
  const lateNight = { paymentDate: new Date('2026-12-01T02:00:00.000Z'), amountPaid: 100 };
  const morning = { paymentDate: new Date('2026-11-15T15:00:00.000Z'), amountPaid: 50 };
  const run = (prisma: PrismaClient) =>
    (new FinancialAnalyticsStrategy(prisma) as unknown as { fetchData(r: AnalyticsRange): Promise<FinancialAnalyticsData> }).fetchData(range);

  it('agrupa por día y mes de la clínica, no del servidor', async () => {
    const { prisma } = fakePrisma({ 'payment.findMany': [morning, lateNight] });
    const data = await run(prisma);
    expect(data.cashFlow.daily).toEqual([{ date: '2026-11-15', amount: 50 }, { date: '2026-11-30', amount: 100 }]);
    expect(data.revenue.trend).toEqual([{ month: '2026-11', value: 150 }]);
    expect(data.range).toEqual({ dateFrom: '2026-11-01', dateTo: '2026-11-30' });
  });

  it('lo cobrado es el del cuadre del periodo (getPeriodCash), con productos, devuelto y neto', async () => {
    const { prisma, calls } = fakePrisma({
      'payment.aggregate': { _sum: { amountPaid: 150 } },
      'productSale.aggregate': { _sum: { total: 40 } },
      'balanceWithdrawal.aggregate': { _sum: { amount: 30 } },
    });
    const data = await run(prisma);
    expect(data.periodCash).toEqual({ collected: 150, productSales: 40, withdrawn: 30, net: 160 });
    expect(data.revenue.total).toBe(150);
    for (const { key, args } of calls) {
      if (key.startsWith('payment.')) expect(args.where.paymentDate).toEqual(range);
    }
  });

  it('tratamientos con cita futura: cada paquete una sola vez, por más citas que tenga', async () => {
    const { prisma, calls } = fakePrisma({
      'serviceInstance.findMany': (args: any) =>
        (args?.where?.appointmentServices ? [{ id: 'a', finalPrice: 600 }, { id: 'b', finalPrice: 150.5 }] : undefined),
    });
    const data = await run(prisma);
    expect(data.cashFlow.futureAppointmentsValue).toBe(750.5);
    expect(data.cashFlow.futureAppointmentsTreatments).toBe(2);
    // Se consultan paquetes (uno por fila), no citas con su paquete repetido.
    expect(calls.some((c) => c.key === 'appointment.findMany')).toBe(false);
    const future = calls.find((c) => c.key === 'serviceInstance.findMany' && c.args.where.appointmentServices);
    expect(future?.args.where.appointmentServices.some).toMatchObject({ deletedAt: null, appointment: { status: 'reserved' } });
  });
});

describe('resumen ejecutivo', () => {
  it('la tendencia va por mes de la clínica', async () => {
    const { prisma } = fakePrisma({
      'payment.findMany': [{ paymentDate: new Date('2026-12-01T02:00:00.000Z'), amountPaid: 100 }],
    });
    const data = await (new ExecutiveSummaryStrategy(prisma) as unknown as { fetchData(r: AnalyticsRange): Promise<ExecutiveSummaryData> })
      .fetchData(clinicDaysToInstants('2026-11-01', '2026-11-30'));
    expect(data.revenueTrend).toEqual([{ month: '2026-11', value: 100 }]);
  });
});
