import { AppError } from '../../middlewares/errorHandler';
import {
  ageBucketOf,
  buildDebtors,
  clinicDaysBetween,
  filterDebtors,
  parseDebtQuery,
  sortDebtors,
  summarizeDebtors,
  type DebtSources,
} from '../debts.service';

/**
 * Deudas pendientes, sin base de datos: qué cuenta como deuda, cómo se agrupa
 * por paciente y cómo se filtra y ordena la lista.
 */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const NOW = new Date('2026-12-01T15:00:00Z'); // 10:00 en la clínica
const seller = { firstName: 'Grecia', lastName: 'Geronimo' };

const pay = (amountPaid: number, paymentDate: string, extra: Record<string, unknown> = {}) => ({
  amountPaid, paymentType: 'payment_order_payment', voidedAt: null, paymentDate: new Date(paymentDate), ...extra,
});

const order = (id: string, patientId: string, totalAmount: number, payments: ReturnType<typeof pay>[] = [], createdAt = '2026-11-01T15:00:00Z') => ({
  id, patientId, totalAmount, createdAt: new Date(createdAt), payments,
});

const pkg = (id: string, patientId: string, finalPrice: number, extra: Record<string, unknown> = {}) => ({
  id, patientId, paymentOrderId: null as string | null, totalSessions: 6, finalPrice,
  concludedAt: null as Date | null, createdAt: new Date('2026-11-10T15:00:00Z'),
  service: { name: 'HIFU facial' }, createdBy: seller, ...extra,
});

const visit = (sessionNumber: number, date: string, status = 'attended') => ({
  sessionNumber, appointmentId: `a-${sessionNumber}`, date: new Date(date), status,
});

const patient = (id: string, firstName: string, lastName: string, extra: Record<string, unknown> = {}) => ({
  id, firstName, lastName, dni: `7000000${id.slice(-1)}`, phone: '948 221 310', accountBalance: 0, ...extra,
});

const sources = (overrides: Partial<DebtSources> = {}): DebtSources => ({
  orders: [],
  refundedByOrder: new Map(),
  packages: [],
  sessionsByPackage: new Map(),
  patients: [patient('p1', 'María', 'Torres'), patient('p2', 'Lucía', 'Paredes'), patient('p3', 'José', 'García')],
  nextAppointments: new Map(),
  ...overrides,
});

describe('qué cuenta como deuda', () => {
  it('una orden a medio pagar debe lo que falta y el paciente está pagando por partes', () => {
    const [debtor] = buildDebtors(sources({
      orders: [order('o1', 'p1', 1200, [pay(400, '2026-11-05T15:00:00Z'), pay(200, '2026-11-12T15:00:00Z')])],
      packages: [pkg('s1', 'p1', 1200, { paymentOrderId: 'o1' })],
      sessionsByPackage: new Map([['s1', [visit(2, '2026-11-12T15:00:00Z'), visit(1, '2026-11-05T15:00:00Z')]]]),
    }), NOW);

    expect(debtor).toMatchObject({ situation: 'partial', debt: 600, paid: 600, total: 1200, soldBy: ['Grecia Geronimo'] });
    expect(debtor.lastPaymentAt).toEqual(new Date('2026-11-12T15:00:00Z'));
    expect(debtor.items).toHaveLength(1);
    expect(debtor.items[0]).toMatchObject({ kind: 'payment_order', paymentOrderId: 'o1', debt: 600 });
    expect(debtor.items[0].treatments[0]).toMatchObject({ serviceName: 'HIFU facial', attendedSessions: 2, totalSessions: 6 });
  });

  it('una orden sin pagos es «sin ningún pago»', () => {
    const [debtor] = buildDebtors(sources({ orders: [order('o1', 'p2', 750)] }), NOW);
    expect(debtor).toMatchObject({ situation: 'unpaid', debt: 750, paid: 0, lastPaymentAt: null });
  });

  it('un paquete vendido sin orden de pago se debe entero', () => {
    const [debtor] = buildDebtors(sources({ packages: [pkg('s1', 'p2', 300)] }), NOW);
    expect(debtor).toMatchObject({ situation: 'unpaid', debt: 300, total: 300 });
    expect(debtor.items[0]).toMatchObject({ kind: 'unbilled', id: 's1', paymentOrderId: null, debt: 300 });
  });

  it('los pagos anulados y los que no son pago de orden no bajan la deuda ni cuentan como último pago', () => {
    const [debtor] = buildDebtors(sources({
      orders: [order('o1', 'p1', 400, [
        pay(100, '2026-11-05T15:00:00Z'),
        pay(300, '2026-11-20T15:00:00Z', { voidedAt: new Date() }),
        pay(50, '2026-11-25T15:00:00Z', { paymentType: 'penalty' }),
      ])],
    }), NOW);
    expect(debtor).toMatchObject({ debt: 300, paid: 100 });
    expect(debtor.lastPaymentAt).toEqual(new Date('2026-11-05T15:00:00Z'));
  });

  it('lo devuelto a saldo de una orden vuelve a deberse', () => {
    const [debtor] = buildDebtors(sources({
      orders: [order('o1', 'p1', 400, [pay(400, '2026-11-05T15:00:00Z')])],
      refundedByOrder: new Map([['o1', 150]]),
    }), NOW);
    expect(debtor).toMatchObject({ debt: 150, paid: 250, situation: 'partial' });
  });

  it('una orden pagada, una pagada de más y un paquete de S/ 0 no son deuda', () => {
    const debtors = buildDebtors(sources({
      orders: [
        order('o1', 'p1', 400, [pay(400, '2026-11-05T15:00:00Z')]),
        order('o2', 'p2', 400, [pay(500, '2026-11-05T15:00:00Z')]),
      ],
      packages: [pkg('s1', 'p3', 0)],
    }), NOW);
    expect(debtors).toEqual([]);
  });

  it('una orden pagada de más no le resta deuda a otra del mismo paciente', () => {
    const [debtor] = buildDebtors(sources({
      orders: [
        order('o1', 'p1', 400, [pay(500, '2026-11-05T15:00:00Z')]),
        order('o2', 'p1', 300),
      ],
    }), NOW);
    expect(debtor.debt).toBe(300);
    expect(debtor.items.map((i) => i.id)).toEqual(['o2']);
  });

  it('el saldo a favor se informa pero no reduce la deuda', () => {
    const [debtor] = buildDebtors(sources({
      orders: [order('o1', 'p1', 400)],
      patients: [patient('p1', 'María', 'Torres', { accountBalance: '120.50' })],
    }), NOW);
    expect(debtor).toMatchObject({ debt: 400, accountBalance: 120.5 });
  });
});

describe('citas y sesiones de lo que debe', () => {
  const debtor = () => buildDebtors(sources({
    orders: [order('o1', 'p1', 1200)],
    packages: [pkg('s1', 'p1', 1200, { paymentOrderId: 'o1' }), pkg('s2', 'p1', 300, { totalSessions: 3 })],
    sessionsByPackage: new Map([
      ['s1', [
        visit(3, '2026-12-05T15:00:00Z', 'reserved'),
        visit(1, '2026-11-05T15:00:00Z'),
        visit(2, '2026-11-20T15:00:00Z', 'no_show'),
      ]],
      ['s2', [visit(1, '2026-11-12T15:00:00Z')]],
    ]),
  }), NOW)[0];

  it('cuenta las sesiones hechas (citas atendidas) sobre el total de lo que debe', () => {
    expect(debtor()).toMatchObject({ attendedSessions: 2, totalSessions: 9 });
    expect(debtor().items[0].treatments[0]).toMatchObject({ attendedSessions: 1, totalSessions: 6 });
  });

  it('la última cita es la más reciente ya pasada, con su estado', () => {
    expect(debtor().lastAppointment).toEqual({ id: 'a-2', scheduledDate: new Date('2026-11-20T15:00:00Z'), status: 'no_show' });
  });

  it('cada tratamiento lleva sus citas en orden de fecha', () => {
    expect(debtor().items[0].treatments[0].sessions.map((s) => s.sessionNumber)).toEqual([1, 2, 3]);
  });

  it('sin citas no hay última cita ni sesiones hechas', () => {
    const [d] = buildDebtors(sources({ packages: [pkg('s1', 'p2', 300)] }), NOW);
    expect(d).toMatchObject({ attendedSessions: 0, totalSessions: 6, lastAppointment: null });
  });
});

describe('un paciente con varias deudas', () => {
  const debtors = () => buildDebtors(sources({
    orders: [order('o1', 'p1', 1200, [pay(600, '2026-11-12T15:00:00Z')], '2026-10-03T15:00:00Z')],
    packages: [
      pkg('s1', 'p1', 1200, { paymentOrderId: 'o1' }),
      pkg('s2', 'p1', 300.1, { service: { name: 'Depilación láser' }, createdBy: { firstName: 'Antonella', lastName: 'Ruiz' } }),
      pkg('s3', 'p1', 0.2),
    ],
    nextAppointments: new Map([['p1', { id: 'a1', scheduledDate: new Date('2026-12-03T21:00:00Z') }]]),
  }), NOW);

  it('es una sola fila que suma todo, sin errores de coma flotante', () => {
    const list = debtors();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ situation: 'partial', debt: 900.3, total: 1500.3, paid: 600 });
  });

  it('las deudas van de la más antigua a la más nueva y la antigüedad es la de la primera', () => {
    const [debtor] = debtors();
    expect(debtor.items.map((i) => i.id)).toEqual(['o1', 's2', 's3']);
    expect(debtor.oldestSince).toEqual(new Date('2026-10-03T15:00:00Z'));
    expect(debtor.daysOwing).toBe(59);
  });

  it('lleva la próxima cita y quiénes vendieron', () => {
    const [debtor] = debtors();
    expect(debtor.nextAppointment).toEqual({ id: 'a1', scheduledDate: new Date('2026-12-03T21:00:00Z') });
    expect(debtor.soldBy).toEqual(['Antonella Ruiz', 'Grecia Geronimo']);
  });
});

describe('días que lleva la deuda', () => {
  it('se cuentan en días de la clínica, no en UTC', () => {
    // 23:30 del 30 nov en Trujillo es 04:30 UTC del 1 dic.
    expect(clinicDaysBetween(new Date('2026-12-01T04:30:00Z'), NOW)).toBe(1);
    expect(clinicDaysBetween(new Date('2026-12-01T05:30:00Z'), NOW)).toBe(0);
  });

  it('una fecha futura no da días negativos', () => {
    expect(clinicDaysBetween(new Date('2026-12-05T15:00:00Z'), NOW)).toBe(0);
  });

  it.each([[0, '0-30'], [30, '0-30'], [31, '31-60'], [60, '31-60'], [61, '61-90'], [90, '61-90'], [91, '90+']])(
    '%s días cae en el tramo %s',
    (days, bucket) => expect(ageBucketOf(days)).toBe(bucket),
  );
});

describe('resumen, filtros y orden', () => {
  const list = () => buildDebtors(sources({
    orders: [
      order('o1', 'p1', 1500, [pay(600, '2026-11-12T15:00:00Z')], '2026-10-03T15:00:00Z'),
      order('o2', 'p2', 750, [], '2026-10-28T15:00:00Z'),
      order('o3', 'p3', 600, [pay(400, '2026-09-02T15:00:00Z')], '2026-08-20T15:00:00Z'),
    ],
    patients: [
      patient('p1', 'María', 'Torres'),
      patient('p2', 'Lucía', 'Paredes', { phone: '987 410 022' }),
      patient('p3', 'José', 'García', { dni: '41875503', phone: null }),
    ],
  }), NOW);
  const names = (debtors: ReturnType<typeof list>) => debtors.map((d) => d.patient.firstName);

  it('el resumen separa a quienes no pagaron nada de quienes pagan por partes', () => {
    expect(summarizeDebtors(list())).toEqual({
      totalDebt: 1850,
      patients: 3,
      unpaid: { patients: 1, debt: 750 },
      partial: { patients: 2, debt: 1100 },
    });
  });

  it('filtra por situación y por antigüedad', () => {
    expect(names(filterDebtors(list(), { situation: 'unpaid' }))).toEqual(['Lucía']);
    expect(names(filterDebtors(list(), { age: '90+' }))).toEqual(['José']);
    expect(names(filterDebtors(list(), { age: '31-60' })).sort()).toEqual(['Lucía', 'María']);
  });

  it('busca por nombre sin tildes, por DNI y por teléfono escrito de corrido', () => {
    expect(names(filterDebtors(list(), { search: 'garcia jose' }))).toEqual(['José']);
    expect(names(filterDebtors(list(), { search: '4187' }))).toEqual(['José']);
    expect(names(filterDebtors(list(), { search: '987410022' }))).toEqual(['Lucía']);
    expect(filterDebtors(list(), { search: 'nadie' })).toEqual([]);
  });

  it('ordena por mayor deuda, por la más antigua y por quien lleva más sin pagar', () => {
    expect(names(sortDebtors(list(), 'debt'))).toEqual(['María', 'Lucía', 'José']);
    expect(names(sortDebtors(list(), 'oldest'))).toEqual(['José', 'María', 'Lucía']);
    // Quien nunca pagó va primero.
    expect(names(sortDebtors(list(), 'lastPayment'))).toEqual(['Lucía', 'José', 'María']);
  });
});

describe('parámetros de la consulta', () => {
  const status = (raw: Record<string, unknown>) => {
    try {
      parseDebtQuery(raw);
      return null;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return error.statusCode;
    }
  };

  it('sin parámetros: mayor deuda primero, página 1 de 20', () => {
    expect(parseDebtQuery({})).toEqual({
      search: undefined, situation: undefined, age: undefined, sort: 'debt', page: 1, limit: 20,
    });
  });

  it('acepta los filtros y limita el tamaño de página', () => {
    expect(parseDebtQuery({ search: '  maría ', situation: 'partial', age: '90+', sort: 'oldest', page: '3', limit: '500' }))
      .toEqual({ search: 'maría', situation: 'partial', age: '90+', sort: 'oldest', page: 3, limit: 100 });
  });

  it.each([
    { situation: 'paid' }, { age: '120' }, { sort: 'name' }, { page: '0' }, { page: 'abc' }, { limit: '-1' },
  ])('rechaza %p', (raw) => {
    expect(status(raw)).toBe(400);
  });
});
