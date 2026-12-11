import { PrismaClient } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import { parseWithdrawalInput, parseWithdrawalListFilters, withdrawalListWhere } from '../balanceWithdrawal.service';
import { CashBoxMetricsService } from '../dashboard/cashBox.metrics';
import { toBalanceMovements } from '../patientBalanceHistory.service';

/**
 * Retiro de saldo a favor, sin base de datos: qué se acepta en la petición,
 * cómo aparece en los movimientos del saldo y cómo se suma en la caja del día.
 * Los bloqueos y el saldo se prueban en
 * __integration__/balanceWithdrawals.integration.test.ts.
 */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const valid = { amount: 40, method: 'yape', note: 'Entregado a la paciente', clientRequestId: 'req-12345678' };

const rejection = (body: unknown) => {
  try {
    parseWithdrawalInput(body);
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { status: error.statusCode, message: error.message };
  }
};

describe('lo que llega al registrar un retiro', () => {
  it('acepta monto con céntimos, método de entrega y nota', () => {
    const input = parseWithdrawalInput({ ...valid, amount: '40.50', note: '  Entregado en recepción  ' });
    expect(input.amount.toNumber()).toBe(40.5);
    expect(input).toMatchObject({ method: 'yape', note: 'Entregado en recepción', clientRequestId: 'req-12345678' });
  });

  it.each([0, -5, 'abc', 10.001, NaN, null, undefined, {}])('rechaza el monto %p', (amount) => {
    expect(rejection({ ...valid, amount })?.status).toBe(400);
  });

  it.each(['cash', 'transfer', 'yape', 'plin'])('se entrega por %s', (method) => {
    expect(parseWithdrawalInput({ ...valid, method }).method).toBe(method);
  });

  it.each(['account_credit', 'card', '', undefined, 'bitcoin'])('no se entrega por %p', (method) => {
    expect(rejection({ ...valid, method })).toEqual({
      status: 400, message: 'El dinero se entrega en efectivo, Yape, Plin o transferencia',
    });
  });

  it.each([undefined, '', '   ', 5])('la nota es obligatoria: %p', (note) => {
    expect(rejection({ ...valid, note })).toEqual({
      status: 400, message: 'Escriba a quién se entregó el dinero y la referencia de la operación',
    });
  });

  it.each([undefined, 'corto', 'con espacios 123', 'x'.repeat(65)])('rechaza el identificador %p', (clientRequestId) => {
    expect(rejection({ ...valid, clientRequestId })?.status).toBe(400);
  });
});

describe('retiros en los movimientos del saldo', () => {
  const who = { id: 'u1', firstName: 'Diego', lastName: 'Aguilar' };
  const admin = { id: 'u2', firstName: 'Ana', lastName: 'Admin' };
  const withdrawal = (overrides: Record<string, unknown> = {}) => ({
    id: 'w1', amount: 40, method: 'yape', balanceAfter: 0, note: 'Entregado en recepción',
    createdAt: new Date('2026-12-02T15:00:00Z'), createdBy: who,
    voidedAt: null, voidReason: null, voidBalanceAfter: null, voidedBy: null,
    ...overrides,
  });

  it('un retiro es una salida, con el método, la nota, quién lo registró y el saldo que quedó', () => {
    const [movement] = toBalanceMovements([], [], [withdrawal()]);
    expect(movement).toMatchObject({
      id: 'withdrawal:w1', kind: 'withdrawal', direction: 'out', amount: 40,
      label: 'Dinero devuelto al paciente (Yape)', notes: 'Entregado en recepción',
      createdBy: who, balanceAfter: 0, withdrawalId: 'w1', voided: false,
    });
  });

  it('un retiro anulado son dos movimientos: la salida (marcada) y la entrada de la anulación', () => {
    const movements = toBalanceMovements([], [], [withdrawal({
      voidedAt: new Date('2026-12-02T16:00:00Z'), voidReason: 'Monto equivocado', voidBalanceAfter: 40, voidedBy: admin,
    })]);
    expect(movements.map((m) => [m.kind, m.direction, m.amount, m.voided])).toEqual([
      ['withdrawal_void', 'in', 40, true],
      ['withdrawal', 'out', 40, true],
    ]);
    expect(movements[0]).toMatchObject({ label: 'Retiro anulado', notes: 'Monto equivocado', createdBy: admin, balanceAfter: 40 });
  });

  it('la suma con signo sigue dando el saldo', () => {
    const top = {
      id: 'p1', amountPaid: 100, paymentType: 'account_credit', paymentMethod: 'cash', paymentOrderId: null,
      receiptUrl: null, notes: null, createdBy: who, paymentDate: new Date('2026-12-01T15:00:00Z'),
    };
    const movements = toBalanceMovements([top], [], [
      withdrawal({ id: 'w1', amount: 30 }),
      withdrawal({ id: 'w2', amount: 20, voidedAt: new Date('2026-12-03T15:00:00Z'), voidReason: 'x', voidBalanceAfter: 70, voidedBy: admin }),
    ]);
    const balance = movements.reduce((sum, m) => sum + (m.direction === 'in' ? m.amount : -m.amount), 0);
    expect(balance).toBe(70);
  });
});

describe('caja de hoy', () => {
  const NOW = new Date('2026-08-10T15:00:00.000Z'); // 10:00 en la clínica
  beforeAll(() => { jest.useFakeTimers().setSystemTime(NOW); });
  afterAll(() => { jest.useRealTimers(); });

  const person = { firstName: 'Diego', lastName: 'Aguilar' };
  const patient = { id: 'pat1', firstName: 'María', lastName: 'Pérez' };
  const build = (
    collected: Array<{ paymentMethod: string; amount: number }>,
    withdrawals: Array<Record<string, unknown>>,
    voided: Array<Record<string, unknown>> = [],
    products: { byMethod: Array<{ method: string; amount: number }>; total: number; count: number; units: number; voided?: Array<Record<string, unknown>> } =
      { byMethod: [], total: 0, count: 0, units: 0 },
  ) => {
    const prisma = {
      payment: {
        groupBy: jest.fn().mockResolvedValue(collected.map((c) => ({ paymentMethod: c.paymentMethod, _sum: { amountPaid: c.amount } }))),
        findMany: jest.fn().mockResolvedValue(voided),
      },
      balanceWithdrawal: { findMany: jest.fn().mockResolvedValue(withdrawals) },
      productSalePayment: {
        groupBy: jest.fn().mockResolvedValue(products.byMethod.map((m) => ({ method: m.method, _sum: { amount: m.amount } }))),
      },
      productSale: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { total: products.total || null }, _count: products.count }),
        findMany: jest.fn().mockResolvedValue(products.voided ?? []),
      },
      productSaleItem: { aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: products.units || null } }) },
    };
    return { prisma, service: new CashBoxMetricsService(prisma as unknown as PrismaClient) };
  };
  const out = (id: string, amount: number, method: string, voidedAt: Date | null = null) => ({
    id, amount, method, note: 'Entregado', createdAt: NOW, voidedAt, patient, createdBy: person,
  });

  it('muestra cobrado, retiros y neto, sin restar por método', async () => {
    const { service } = build(
      [{ paymentMethod: 'card', amount: 400 }, { paymentMethod: 'cash', amount: 100 }],
      [out('w1', 150, 'cash')],
    );
    const cash = await service.getToday();
    expect(cash).toMatchObject({ date: '2026-08-10', collected: 500, withdrawn: 150, net: 350 });
    // El efectivo no queda «en negativo»: cobrado 100, retirado 150, en columnas separadas.
    expect(cash.byMethod).toEqual([
      { method: 'cash', collected: 100, withdrawn: 150 },
      { method: 'card', collected: 400, withdrawn: 0 },
    ]);
    expect(cash.withdrawals).toEqual([expect.objectContaining({
      id: 'w1', amount: 150, method: 'cash', voided: false, patientName: 'María Pérez', createdByName: 'Diego Aguilar',
    })]);
  });

  it('las ventas de productos van aparte y se suman al total de la caja', async () => {
    const YESTERDAY = new Date('2026-08-09T20:00:00.000Z');
    const { service } = build(
      [{ paymentMethod: 'cash', amount: 100 }],
      [out('w1', 30, 'cash')],
      [],
      {
        byMethod: [{ method: 'yape', amount: 45 }, { method: 'cash', amount: 60 }],
        total: 105, count: 2, units: 3,
        voided: [{ id: 's9', saleNumber: 9, total: 20, createdAt: YESTERDAY, voidedAt: NOW, voidReason: 'Error', voidedBy: person }],
      },
    );
    const cash = await service.getToday();
    // Lo de tratamientos no cambia por las ventas.
    expect(cash).toMatchObject({ collected: 100, withdrawn: 30, net: 70, totalNet: 175 });
    expect(cash.productSales).toEqual({
      collected: 105,
      sales: 2,
      units: 3,
      byMethod: [{ method: 'cash', collected: 60 }, { method: 'yape', collected: 45 }],
      voided: [expect.objectContaining({ id: 's9', number: 'V-000009', total: 20, fromEarlierDay: true, voidedByName: 'Diego Aguilar' })],
    });
  });

  it('un retiro anulado se lista pero no cuenta como salida', async () => {
    const { service } = build([{ paymentMethod: 'yape', amount: 200 }], [out('w1', 50, 'yape', NOW), out('w2', 30, 'plin')]);
    const cash = await service.getToday();
    expect(cash).toMatchObject({ collected: 200, withdrawn: 30, net: 170 });
    expect(cash.withdrawals.map((w) => [w.id, w.voided])).toEqual([['w1', true], ['w2', false]]);
    expect(cash.byMethod).toEqual([
      { method: 'yape', collected: 200, withdrawn: 0 },
      { method: 'plin', collected: 0, withdrawn: 30 },
    ]);
  });

  it('consulta el día de la clínica y sólo el dinero que entró de verdad', async () => {
    const { prisma, service } = build([], []);
    const cash = await service.getToday();
    expect(cash).toMatchObject({ collected: 0, withdrawn: 0, net: 0, byMethod: [], withdrawals: [], voidedPayments: [] });
    const where = prisma.payment.groupBy.mock.calls[0][0].where;
    expect(where.paymentDate.gte.toISOString()).toBe('2026-08-10T05:00:00.000Z');
    expect(where.paymentDate.lt.toISOString()).toBe('2026-08-11T05:00:00.000Z');
    expect(where.voidedAt).toBeNull();
    expect(where.paymentMethod).toEqual({ not: 'account_credit' });
    expect(prisma.balanceWithdrawal.findMany.mock.calls[0][0].where.createdAt.gte.toISOString()).toBe('2026-08-10T05:00:00.000Z');
  });

  it('lista los pagos anulados hoy, con quién y por qué, sin tocar los totales', async () => {
    const voidedPayment = (id: string, paymentDate: Date, voidedBy: typeof person | null = person) => ({
      id, amountPaid: 120, paymentMethod: 'yape', paymentDate, voidedAt: NOW, voidReason: 'Monto equivocado', patient, voidedBy,
    });
    const { prisma, service } = build(
      [{ paymentMethod: 'cash', amount: 100 }],
      [out('w1', 30, 'cash')],
      // Uno de hoy y otro de ayer que se anuló hoy.
      [voidedPayment('p1', new Date('2026-08-10T14:00:00.000Z')), voidedPayment('p2', new Date('2026-08-09T20:00:00.000Z'), null)],
    );
    const cash = await service.getToday();
    expect(cash).toMatchObject({ collected: 100, withdrawn: 30, net: 70 });
    expect(cash.byMethod).toEqual([{ method: 'cash', collected: 100, withdrawn: 30 }]);
    expect(cash.voidedPayments).toEqual([
      {
        id: 'p1', voidedAt: NOW, paymentDate: new Date('2026-08-10T14:00:00.000Z'), amount: 120, method: 'yape',
        reason: 'Monto equivocado', isCorrection: false, patientId: 'pat1', patientName: 'María Pérez', voidedByName: 'Diego Aguilar', fromEarlierDay: false,
      },
      expect.objectContaining({ id: 'p2', voidedByName: null, fromEarlierDay: true }),
    ]);

    // Anulados en el día de la clínica, sin los pagados con saldo a favor, del más reciente al más antiguo.
    const query = prisma.payment.findMany.mock.calls[0][0];
    expect(query.where.voidedAt.gte.toISOString()).toBe('2026-08-10T05:00:00.000Z');
    expect(query.where.voidedAt.lt.toISOString()).toBe('2026-08-11T05:00:00.000Z');
    expect(query.where.paymentMethod).toEqual({ not: 'account_credit' });
    expect(query.orderBy).toEqual({ voidedAt: 'desc' });
  });
});

describe('los filtros de la lista de retiros', () => {
  it('sin nada: primera página de 15, sin anulados', () => {
    expect(parseWithdrawalListFilters({})).toEqual({ page: 1, limit: 15, method: null, search: null, includeVoided: false, dateFrom: null, dateTo: null });
  });

  it('lee página, tamaño, método, búsqueda y «ver anulados»', () => {
    expect(parseWithdrawalListFilters({ page: '3', limit: '50', method: 'yape', search: '  ana  ', includeVoided: 'true' }))
      .toEqual({ page: 3, limit: 50, method: 'yape', search: 'ana', includeVoided: true, dateFrom: null, dateTo: null });
  });

  it('valores raros de página o tamaño caen al valor por defecto, y el tamaño tiene tope', () => {
    expect(parseWithdrawalListFilters({ page: '0', limit: '-5' })).toMatchObject({ page: 1, limit: 15 });
    expect(parseWithdrawalListFilters({ page: 'abc', limit: '1e3' })).toMatchObject({ page: 1, limit: 15 });
    expect(parseWithdrawalListFilters({ limit: '5000' })).toMatchObject({ limit: 100 });
    expect(parseWithdrawalListFilters({ page: '999999999999999999999999' })).toMatchObject({ page: 1 });
  });

  it('el periodo son días de la clínica, por la fecha en que se entregó el dinero', () => {
    const filters = parseWithdrawalListFilters({ dateFrom: '2026-12-01', dateTo: '2026-12-01' });
    expect(withdrawalListWhere(filters).createdAt)
      .toEqual({ gte: new Date('2026-12-01T05:00:00.000Z'), lt: new Date('2026-12-02T05:00:00.000Z') });
    expect(() => parseWithdrawalListFilters({ dateFrom: '2026-12-05', dateTo: '2026-12-01' })).toThrow();
  });

  it('un método que no es de retiro se rechaza', () => {
    for (const method of ['card', 'account_credit', 'bitcoin']) {
      expect(() => parseWithdrawalListFilters({ method })).toThrow('Método de retiro no válido');
    }
  });

  it('la búsqueda exige cada palabra en nombre, apellido o DNI', () => {
    expect(withdrawalListWhere({ method: null, search: null })).toEqual({});
    const where = withdrawalListWhere({ method: 'cash', search: 'ana 4455' });
    expect(where.method).toBe('cash');
    expect(where.AND).toHaveLength(2);
  });
});
