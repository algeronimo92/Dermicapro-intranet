import { AppError } from '../../middlewares/errorHandler';
import {
  ageBucketOf,
  buildDebtors,
  cancelledSessionNumber,
  clinicDaysBetween,
  filterDebtors,
  isComingSoon,
  parseDebtQuery,
  sortDebtors,
  summarizeDebtors,
  type DebtSessionSource,
  type DebtSessionStatus,
  type DebtSources,
  type PatientDebt,
} from '../debts.service';
import { parseSettleInput } from '../debtSettlement.service';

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
  unitSessionPrice: 250 as number | null,
  concludedAt: null as Date | null, createdAt: new Date('2026-11-10T15:00:00Z'),
  service: { name: 'HIFU facial' }, servicePackage: { label: 'x6' as string | null }, createdBy: seller, ...extra,
});

const visit = (
  sessionNumber: number | null,
  date: string,
  status: DebtSessionStatus = 'attended',
  extra: Partial<DebtSessionSource> = {},
): DebtSessionSource => ({
  sessionNumber, appointmentId: `a-${sessionNumber}`, date: new Date(date), status, ...extra,
});

const patient = (id: string, firstName: string, lastName: string, extra: Record<string, unknown> = {}) => ({
  id, firstName, lastName, dni: `7000000${id.slice(-1)}`, phone: '948 221 310', accountBalance: 0, ...extra,
});

const sources = (overrides: Partial<DebtSources> = {}): DebtSources => ({
  orders: [],
  refundedByOrder: new Map(),
  packages: [],
  sessionsByPackage: new Map(),
  dateChangesByAppointment: new Map(),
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
    expect(summarizeDebtors(list(), NOW)).toEqual({
      totalDebt: 1850,
      patients: 3,
      unpaid: { patients: 1, debt: 750 },
      partial: { patients: 2, debt: 1100 },
      attention: {
        unmarked: { patients: 0 },
        missed: { patients: 0 },
        attendedUnpaid: { patients: 0, amount: 0 },
        comingSoon: { patients: 0 },
        noNextAppointment: { patients: 3 },
      },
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
      search: undefined, situation: undefined, age: undefined, attention: undefined, sort: 'debt', page: 1, limit: 20,
    });
  });

  it('acepta los filtros y limita el tamaño de página', () => {
    expect(parseDebtQuery({ search: '  maría ', situation: 'partial', age: '90+', sort: 'oldest', page: '3', limit: '500' }))
      .toEqual({ search: 'maría', situation: 'partial', age: '90+', sort: 'oldest', page: 3, limit: 100 });
  });

  it.each(['unmarked', 'missed', 'attendedUnpaid', 'noNextAppointment', 'comingSoon'])('acepta el filtro de atención %s', (attention) => {
    expect(parseDebtQuery({ attention }).attention).toBe(attention);
  });

  it('acepta ordenar por atendido sin pagar y trata el filtro vacío como «sin filtro»', () => {
    expect(parseDebtQuery({ sort: 'attendedUnpaid', attention: '' })).toMatchObject({ sort: 'attendedUnpaid', attention: undefined });
  });

  it('acepta ordenar por la próxima cita', () => {
    expect(parseDebtQuery({ sort: 'nextAppointment', attention: 'comingSoon' }))
      .toMatchObject({ sort: 'nextAppointment', attention: 'comingSoon' });
  });

  it.each([
    { attention: 'comingsoon' }, { sort: 'next' },
    { situation: 'paid' }, { age: '120' }, { sort: 'name' }, { page: '0' }, { page: 'abc' }, { limit: '-1' },
    { attention: 'cancelled' }, { attention: ['unmarked'] },
  ])('rechaza %p', (raw) => {
    expect(status(raw)).toBe(400);
  });
});

// ─── Asistencia a las citas de lo que se debe ───────────────────────────────
// NOW son las 10:00 del 1 dic en la clínica: «hoy» empieza a las 05:00 UTC.

/** Un paciente (p1) con un solo tratamiento sin orden de pago y estas citas. */
const withVisits = (visits: DebtSessionSource[], pkgExtra: Record<string, unknown> = {}, more: Partial<DebtSources> = {}) =>
  buildDebtors(sources({
    packages: [pkg('s1', 'p1', 1200, pkgExtra)],
    sessionsByPackage: new Map([['s1', visits]]),
    ...more,
  }), NOW)[0];
const treatmentOf = (debtor: PatientDebt) => debtor.items[0].treatments[0];
const sessionIn = (debtor: PatientDebt, appointmentId: string) =>
  debtor.items.flatMap((i) => i.treatments).flatMap((t) => t.sessions).find((s) => s.appointmentId === appointmentId)!;

describe('de qué tratamiento es la deuda', () => {
  it('lleva el nombre del paquete del catálogo', () => {
    expect(treatmentOf(withVisits([]))).toMatchObject({ serviceName: 'HIFU facial', packageLabel: 'x6', totalSessions: 6 });
  });

  it('un paquete sin nombre en el catálogo queda sin etiqueta', () => {
    expect(treatmentOf(withVisits([], { servicePackage: { label: null } })).packageLabel).toBeNull();
  });
});

describe('contadores de un tratamiento', () => {
  const cancelledAt = new Date('2026-11-14T20:00:00Z');
  const debtor = () => withVisits([
    visit(4, '2026-12-10T15:00:00Z', 'reserved', { appointmentId: 'futura' }),
    visit(1, '2026-11-05T15:00:00Z', 'attended', { appointmentId: 'hecha1' }),
    visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta2' }),
    visit(2, '2026-11-15T15:00:00Z', 'cancelled', { appointmentId: 'cancelada2', cancelledAt, cancelledBy: 'Grecia Geronimo' }),
    visit(2, '2026-11-20T15:00:00Z', 'attended', { appointmentId: 'hecha2' }),
    visit(3, '2026-11-25T15:00:00Z', 'reserved', { appointmentId: 'olvidada3' }),
  ]);

  it('cuenta asistió, no asistió, canceladas y sin marcar; las hechas siguen siendo las atendidas', () => {
    const t = treatmentOf(debtor());
    expect(t.counters).toEqual({ attended: 2, noShow: 1, cancelled: 1, unmarked: 1, rescheduled: 2, withoutNewDate: 0 });
    expect(t.attendedSessions).toBe(t.counters.attended);
  });

  it('la lista de citas incluye las canceladas, con quién y cuándo, en orden de fecha', () => {
    const t = treatmentOf(debtor());
    expect(t.sessions.map((s) => s.appointmentId)).toEqual(['hecha1', 'falta2', 'cancelada2', 'hecha2', 'olvidada3', 'futura']);
    expect(sessionIn(debtor(), 'cancelada2')).toMatchObject({ status: 'cancelled', cancelledAt, cancelledBy: 'Grecia Geronimo' });
    expect(sessionIn(debtor(), 'hecha1')).toMatchObject({ cancelledAt: null, cancelledBy: null });
  });

  it('la falta y la cancelación apuntan a la cita que hoy tiene esa sesión y no piden nada', () => {
    expect(sessionIn(debtor(), 'falta2')).toMatchObject({ rescheduledIn: 'hecha2', needsAction: null });
    expect(sessionIn(debtor(), 'cancelada2')).toMatchObject({ rescheduledIn: 'hecha2', needsAction: null });
    expect(sessionIn(debtor(), 'hecha2')).toMatchObject({ rescheduledIn: null, needsAction: null });
  });

  it('la cita pasada que sigue reservada pide marcarse; la futura, nada', () => {
    expect(sessionIn(debtor(), 'olvidada3').needsAction).toBe('unmarked');
    expect(sessionIn(debtor(), 'futura').needsAction).toBeNull();
    expect(debtor().pendingActions).toEqual({ unmarked: 1, missed: 0 });
  });

  it('una cita cancelada nunca es «la última cita»', () => {
    const d = withVisits([
      visit(1, '2026-11-05T15:00:00Z', 'attended', { appointmentId: 'hecha1' }),
      visit(2, '2026-11-28T15:00:00Z', 'cancelled', { appointmentId: 'cancelada2' }),
    ]);
    expect(d.lastAppointment).toEqual({ id: 'hecha1', scheduledDate: new Date('2026-11-05T15:00:00Z'), status: 'attended' });
  });
});

describe('qué es una cita pasada sin marcar', () => {
  it('una reservada de hoy más temprano todavía no está sin marcar, aunque ya sea la última cita', () => {
    // 08:00 en la clínica; son las 10:00.
    const d = withVisits([visit(1, '2026-12-01T13:00:00Z', 'reserved', { appointmentId: 'hoy' })]);
    expect(sessionIn(d, 'hoy').needsAction).toBeNull();
    expect(d.counters.unmarked).toBe(0);
    expect(d.lastAppointment).toMatchObject({ id: 'hoy', status: 'reserved' });
  });

  it('una de ayer por la noche (hora de la clínica) sí, reservada o en atención', () => {
    // 23:30 del 30 nov en la clínica = 04:30 UTC del 1 dic.
    const d = withVisits([
      visit(1, '2026-12-01T04:30:00Z', 'in_progress', { appointmentId: 'anoche' }),
      visit(2, '2026-11-20T15:00:00Z', 'reserved', { appointmentId: 'vieja' }),
    ]);
    expect(treatmentOf(d).counters.unmarked).toBe(2);
    expect(d.pendingActions.unmarked).toBe(2);
    expect(sessionIn(d, 'anoche').needsAction).toBe('unmarked');
  });

  it('atendidas y «no asistió» ya están marcadas', () => {
    const d = withVisits([visit(1, '2026-11-05T15:00:00Z'), visit(2, '2026-11-10T15:00:00Z', 'no_show')]);
    expect(d.counters.unmarked).toBe(0);
  });
});

describe('faltas sin nueva fecha y veces que reagendó', () => {
  it('una falta cuya sesión no está en ninguna cita vigente se puede reagendar', () => {
    const d = withVisits([visit(1, '2026-11-05T15:00:00Z'), visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta' })]);
    expect(sessionIn(d, 'falta')).toMatchObject({ needsAction: 'missed', rescheduledIn: null });
    expect(treatmentOf(d).counters).toMatchObject({ noShow: 1, rescheduled: 0, withoutNewDate: 1 });
    expect(d.pendingActions).toEqual({ unmarked: 0, missed: 1 });
  });

  it.each(['reserved', 'in_progress', 'attended'] as const)('si esa sesión ya está en una cita %s, reagendó y no falta fecha', (status) => {
    const d = withVisits([
      visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta' }),
      visit(2, '2026-12-09T15:00:00Z', status, { appointmentId: 'nueva' }),
    ]);
    expect(sessionIn(d, 'falta')).toMatchObject({ needsAction: null, rescheduledIn: 'nueva' });
    expect(treatmentOf(d).counters).toMatchObject({ rescheduled: 1, withoutNewDate: 0 });
  });

  it('dos faltas a la misma sesión: cuentan las dos, reagendó una vez y se reagenda desde la última', () => {
    const d = withVisits([
      visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta1' }),
      visit(2, '2026-11-17T15:00:00Z', 'no_show', { appointmentId: 'falta2' }),
    ]);
    expect(treatmentOf(d).counters).toMatchObject({ noShow: 2, rescheduled: 1, withoutNewDate: 1 });
    expect(sessionIn(d, 'falta1').needsAction).toBeNull();
    expect(sessionIn(d, 'falta2').needsAction).toBe('missed');
    expect(d.pendingActions.missed).toBe(1);
  });

  it('una cancelación sin nueva fecha deja la sesión sin fecha, pero no es una falta', () => {
    const d = withVisits([visit(2, '2026-11-10T15:00:00Z', 'cancelled', { appointmentId: 'cancelada' })]);
    expect(treatmentOf(d).counters).toMatchObject({ cancelled: 1, noShow: 0, withoutNewDate: 1 });
    expect(sessionIn(d, 'cancelada').needsAction).toBeNull();
    expect(d.pendingActions.missed).toBe(0);
  });

  it('el mismo número en otro tratamiento no cuenta como nueva fecha', () => {
    const [d] = buildDebtors(sources({
      packages: [pkg('s1', 'p1', 1200), pkg('s2', 'p1', 300, { service: { name: 'Depilación láser' } })],
      sessionsByPackage: new Map([
        ['s1', [visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta' })]],
        ['s2', [visit(2, '2026-11-20T15:00:00Z', 'attended', { appointmentId: 'otra' })]],
      ]),
    }), NOW);
    expect(sessionIn(d, 'falta')).toMatchObject({ needsAction: 'missed', rescheduledIn: null });
    expect(d.counters).toMatchObject({ rescheduled: 0, withoutNewDate: 1 });
  });

  it('una sesión sin número (datos antiguos) se cuenta como falta, pero no entra en lo deducido', () => {
    const d = withVisits([
      visit(null, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'sin-numero' }),
      visit(null, '2026-11-20T15:00:00Z', 'attended', { appointmentId: 'sin-numero-2' }),
    ]);
    expect(treatmentOf(d).counters).toEqual({ attended: 1, noShow: 1, cancelled: 0, unmarked: 0, rescheduled: 0, withoutNewDate: 0 });
    expect(sessionIn(d, 'sin-numero')).toMatchObject({ needsAction: null, rescheduledIn: null });
  });

  it('en un tratamiento concluido no falta ninguna fecha ni se ofrece reagendar', () => {
    const d = withVisits(
      [visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta' })],
      { concludedAt: new Date('2026-11-12T15:00:00Z') },
    );
    expect(treatmentOf(d)).toMatchObject({ concluded: true, counters: { noShow: 1, withoutNewDate: 0 } });
    expect(sessionIn(d, 'falta').needsAction).toBeNull();
  });

  it('suma los cambios de fecha registrados sobre la misma cita', () => {
    const d = withVisits(
      [visit(1, '2026-12-09T15:00:00Z', 'reserved', { appointmentId: 'movida' }), visit(2, '2026-12-16T15:00:00Z', 'reserved', { appointmentId: 'quieta' })],
      {},
      { dateChangesByAppointment: new Map([['movida', 2], ['de-otro-tratamiento', 5]]) },
    );
    expect(treatmentOf(d).counters.rescheduled).toBe(2);
  });

  it('una cita movida que además reemplazó a una falta suma las dos cosas', () => {
    const d = withVisits(
      [
        visit(2, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta' }),
        visit(2, '2026-12-09T15:00:00Z', 'reserved', { appointmentId: 'nueva' }),
      ],
      {},
      { dateChangesByAppointment: new Map([['nueva', 1]]) },
    );
    expect(treatmentOf(d).counters.rescheduled).toBe(2);
  });
});

describe('faltas de un tratamiento concluido o que cambió de paquete', () => {
  // Concluir y cambiar de paquete dan de baja la sesión de la cita «no asistió»:
  // la falta se lee igual, sin número de sesión.
  const faltas = [
    visit(1, '2026-11-03T15:00:00Z', 'attended', { appointmentId: 'vino' }),
    visit(null, '2026-11-10T15:00:00Z', 'no_show', { appointmentId: 'falta1' }),
    visit(null, '2026-11-17T15:00:00Z', 'no_show', { appointmentId: 'falta2' }),
    visit(null, '2026-11-24T15:00:00Z', 'no_show', { appointmentId: 'falta3' }),
  ];

  it('concluido: las faltas siguen contando y la última cita es la última falta', () => {
    const d = withVisits(faltas, { concludedAt: new Date('2026-11-26T15:00:00Z') });
    expect(treatmentOf(d).counters).toEqual({ attended: 1, noShow: 3, cancelled: 0, unmarked: 0, rescheduled: 0, withoutNewDate: 0 });
    expect(d.counters).toMatchObject({ attended: 1, noShow: 3 });
    expect(d.lastAppointment).toMatchObject({ id: 'falta3', status: 'no_show' });
    expect(d.pendingActions).toEqual({ unmarked: 0, missed: 0 });
  });

  it('tras un cambio de paquete: cuentan, pero no piden nueva fecha ni suman a «reagendó»', () => {
    // Tras el cambio las sesiones que quedan se renumeran: la hecha es la 1 y la nueva la 2.
    const d = withVisits([...faltas, visit(2, '2026-12-09T15:00:00Z', 'reserved', { appointmentId: 'nueva' })]);
    expect(treatmentOf(d).counters).toMatchObject({ noShow: 3, rescheduled: 0, withoutNewDate: 0 });
    expect(sessionIn(d, 'falta3')).toMatchObject({ needsAction: null, rescheduledIn: null });
    expect(d.pendingActions.missed).toBe(0);
  });

  it('no cambian la deuda', () => {
    const d = withVisits(faltas, { concludedAt: new Date('2026-11-26T15:00:00Z') });
    expect(d).toMatchObject({ debt: 1200, attendedUnpaid: 250, attendedSessions: 1 });
  });
});

describe('cancelaciones anteriores a un cambio de paquete', () => {
  const CHANGE = new Date('2026-11-20T15:00:00Z');

  it('la cancelada antes del cambio pierde su número; la de después lo conserva', () => {
    expect(cancelledSessionNumber(2, new Date('2026-11-15T15:00:00Z'), CHANGE)).toBeNull();
    expect(cancelledSessionNumber(2, new Date('2026-11-25T15:00:00Z'), CHANGE)).toBe(2);
    expect(cancelledSessionNumber(2, new Date(CHANGE), CHANGE)).toBe(2);
  });

  it('sin cambio de paquete, o sin fecha de cancelación (citas antiguas), el número queda igual', () => {
    expect(cancelledSessionNumber(2, new Date('2026-11-15T15:00:00Z'), undefined)).toBe(2);
    expect(cancelledSessionNumber(2, new Date('2026-11-15T15:00:00Z'), null)).toBe(2);
    expect(cancelledSessionNumber(2, null, CHANGE)).toBe(2);
    expect(cancelledSessionNumber(null, new Date('2026-11-15T15:00:00Z'), CHANGE)).toBeNull();
  });

  it('x6 -> x1: la sesión 2 cancelada antes no queda como «sin nueva fecha» de un paquete de 1', () => {
    const d = withVisits(
      [
        visit(cancelledSessionNumber(2, new Date('2026-11-15T15:00:00Z'), CHANGE), '2026-11-18T15:00:00Z', 'cancelled', { appointmentId: 'cancelada' }),
        visit(1, '2026-12-09T15:00:00Z', 'reserved', { appointmentId: 'vigente' }),
      ],
      { totalSessions: 1 },
    );
    expect(treatmentOf(d).counters).toMatchObject({ cancelled: 1, rescheduled: 0, withoutNewDate: 0 });
  });

  it('las sesiones renumeradas no pasan por «nueva fecha» de una cancelación vieja con su mismo número', () => {
    const d = withVisits([
      visit(cancelledSessionNumber(1, new Date('2026-11-15T15:00:00Z'), CHANGE), '2026-11-18T15:00:00Z', 'cancelled', { appointmentId: 'cancelada' }),
      visit(1, '2026-12-09T15:00:00Z', 'reserved', { appointmentId: 'renumerada' }),
    ]);
    expect(sessionIn(d, 'cancelada')).toMatchObject({ rescheduledIn: null, needsAction: null });
    expect(treatmentOf(d).counters).toMatchObject({ cancelled: 1, rescheduled: 0, withoutNewDate: 0 });
  });
});

describe('contadores del paciente', () => {
  const twoInOneVisit = (status: DebtSessionStatus) => buildDebtors(sources({
    packages: [pkg('s1', 'p1', 1200), pkg('s2', 'p1', 300, { service: { name: 'Depilación láser' } })],
    sessionsByPackage: new Map([
      ['s1', [visit(1, '2026-11-10T15:00:00Z', status, { appointmentId: 'compartida' })]],
      ['s2', [visit(1, '2026-11-10T15:00:00Z', status, { appointmentId: 'compartida' })]],
    ]),
  }), NOW)[0];

  it('una cita con dos tratamientos que debe cuenta una vez, aunque sean dos sesiones hechas', () => {
    const d = twoInOneVisit('attended');
    expect(d.counters.attended).toBe(1);
    expect(d.attendedSessions).toBe(2);
    expect(d.items.map((i) => i.treatments[0].counters.attended)).toEqual([1, 1]);
  });

  it('lo mismo con una falta, una cancelación y una cita sin marcar', () => {
    expect(twoInOneVisit('no_show').counters).toMatchObject({ noShow: 1, withoutNewDate: 2 });
    expect(twoInOneVisit('no_show').pendingActions).toEqual({ unmarked: 0, missed: 1 });
    expect(twoInOneVisit('cancelled').counters).toMatchObject({ cancelled: 1, withoutNewDate: 2 });
    expect(twoInOneVisit('reserved').counters.unmarked).toBe(1);
    expect(twoInOneVisit('reserved').pendingActions.unmarked).toBe(1);
  });

  it('sin citas, todo en cero', () => {
    const d = withVisits([]);
    expect(d.counters).toEqual({ attended: 0, noShow: 0, cancelled: 0, unmarked: 0, rescheduled: 0, withoutNewDate: 0 });
    expect(d.pendingActions).toEqual({ unmarked: 0, missed: 0 });
    expect(d.attendedUnpaid).toBe(0);
  });
});

describe('atendido sin pagar', () => {
  const done = (count: number) => Array.from({ length: count }, (_, i) => visit(i + 1, `2026-11-${10 + i}T15:00:00Z`));
  const billed = (opts: { total?: number; paid?: number; attended: number; unit?: number | null }) => buildDebtors(sources({
    orders: [order('o1', 'p1', opts.total ?? 1200, opts.paid ? [pay(opts.paid, '2026-11-05T15:00:00Z')] : [])],
    packages: [pkg('s1', 'p1', 1200, { paymentOrderId: 'o1', unitSessionPrice: opts.unit === undefined ? 250 : opts.unit })],
    sessionsByPackage: new Map([['s1', done(opts.attended)]]),
  }), NOW)[0];

  it('sesiones hechas a precio de sesión suelta, menos lo pagado', () => {
    // 2 × S/ 250 = 500 recibidos; pagó 400.
    expect(billed({ attended: 2, paid: 400 })).toMatchObject({ attendedUnpaid: 100, debt: 800 });
    expect(billed({ attended: 2, paid: 400 }).items[0].attendedUnpaid).toBe(100);
  });

  it('si lo pagado ya cubre lo recibido, es 0', () => {
    expect(billed({ attended: 2, paid: 500 }).attendedUnpaid).toBe(0);
    expect(billed({ attended: 1, paid: 900 }).attendedUnpaid).toBe(0);
    expect(billed({ attended: 0 }).attendedUnpaid).toBe(0);
  });

  it('lo recibido nunca pasa del precio del paquete', () => {
    // 6 × 250 = 1500, pero el paquete costó 1200.
    expect(billed({ attended: 6 }).attendedUnpaid).toBe(1200);
    expect(billed({ attended: 6, paid: 1000 }).attendedUnpaid).toBe(200);
  });

  it('nunca es más que lo que debe la orden', () => {
    // Total de la orden desactualizado (300) frente al precio del paquete.
    expect(billed({ total: 300, attended: 2 })).toMatchObject({ debt: 300, attendedUnpaid: 300 });
  });

  it('sin precio por sesión no se puede calcular: 0', () => {
    expect(billed({ attended: 2, unit: null }).attendedUnpaid).toBe(0);
  });

  it('lo pagado es de la orden entera: cubre lo recibido de todos sus tratamientos', () => {
    const [d] = buildDebtors(sources({
      orders: [order('o1', 'p1', 1500, [pay(600, '2026-11-05T15:00:00Z')])],
      packages: [
        pkg('s1', 'p1', 1200, { paymentOrderId: 'o1' }), // 2 × 250 = 500
        pkg('s2', 'p1', 300, { paymentOrderId: 'o1', unitSessionPrice: 150, totalSessions: 3 }), // 1 × 150
      ],
      sessionsByPackage: new Map([['s1', done(2)], ['s2', done(1)]]),
    }), NOW);
    expect(d.attendedUnpaid).toBe(50);
  });

  it('un paquete sin orden de pago debe todo lo ya recibido, con tope en su precio', () => {
    const unbilled = (attended: number, extra: Record<string, unknown> = {}) => buildDebtors(sources({
      packages: [pkg('s1', 'p1', 300, { unitSessionPrice: 120, totalSessions: 3, ...extra })],
      sessionsByPackage: new Map([['s1', done(attended)]]),
    }), NOW)[0];
    expect(unbilled(1).attendedUnpaid).toBe(120);
    expect(unbilled(3).attendedUnpaid).toBe(300);
    expect(unbilled(2, { unitSessionPrice: null }).attendedUnpaid).toBe(0);
  });

  it('se suma entre las deudas del paciente y sólo cuentan las citas atendidas', () => {
    const [d] = buildDebtors(sources({
      orders: [order('o1', 'p1', 1200)],
      packages: [pkg('s1', 'p1', 1200, { paymentOrderId: 'o1' }), pkg('s2', 'p1', 300, { unitSessionPrice: 120 })],
      sessionsByPackage: new Map([
        ['s1', [visit(1, '2026-11-10T15:00:00Z'), visit(2, '2026-11-17T15:00:00Z', 'no_show'), visit(3, '2026-11-24T15:00:00Z', 'cancelled')]],
        ['s2', [visit(1, '2026-11-12T15:00:00Z', 'attended', { appointmentId: 'b-1' })]],
      ]),
    }), NOW);
    expect(d.attendedUnpaid).toBe(370);
  });
});

describe('filtros y orden de lo que pide atención', () => {
  const list = () => buildDebtors(sources({
    orders: [order('o1', 'p1', 1200, [pay(100, '2026-11-05T15:00:00Z')]), order('o2', 'p2', 750), order('o3', 'p3', 600)],
    packages: [
      pkg('s1', 'p1', 1200, { paymentOrderId: 'o1' }),
      pkg('s2', 'p2', 750, { paymentOrderId: 'o2' }),
      pkg('s3', 'p3', 600, { paymentOrderId: 'o3' }),
    ],
    sessionsByPackage: new Map([
      // María: 2 hechas (500 recibidos, pagó 100) y una cita vieja sin marcar.
      ['s1', [visit(1, '2026-11-05T15:00:00Z'), visit(2, '2026-11-12T15:00:00Z'), visit(3, '2026-11-25T15:00:00Z', 'reserved')]],
      // Lucía: 1 hecha (250 recibidos, sin pagos) y faltó a la 2, sin nueva fecha.
      ['s2', [visit(1, '2026-11-06T15:00:00Z', 'attended', { appointmentId: 'l-1' }), visit(2, '2026-11-13T15:00:00Z', 'no_show', { appointmentId: 'l-2' })]],
      // José: sólo una cita futura.
      ['s3', [visit(1, '2026-12-09T15:00:00Z', 'reserved', { appointmentId: 'j-1' })]],
    ]),
    nextAppointments: new Map([['p3', { id: 'j-1', scheduledDate: new Date('2026-12-09T15:00:00Z') }]]),
  }), NOW);
  const names = (debtors: PatientDebt[]) => debtors.map((d) => d.patient.firstName).sort();

  it('filtra por cada motivo', () => {
    expect(names(filterDebtors(list(), { attention: 'unmarked' }))).toEqual(['María']);
    expect(names(filterDebtors(list(), { attention: 'missed' }))).toEqual(['Lucía']);
    expect(names(filterDebtors(list(), { attention: 'attendedUnpaid' }))).toEqual(['Lucía', 'María']);
    expect(names(filterDebtors(list(), { attention: 'noNextAppointment' }))).toEqual(['Lucía', 'María']);
    expect(names(filterDebtors(list(), {}))).toEqual(['José', 'Lucía', 'María']);
  });

  it('se combina con los demás filtros', () => {
    expect(names(filterDebtors(list(), { attention: 'attendedUnpaid', situation: 'unpaid' }))).toEqual(['Lucía']);
  });

  it('ordena por más atendido sin pagar', () => {
    expect(sortDebtors(list(), 'attendedUnpaid').map((d) => [d.patient.firstName, d.attendedUnpaid]))
      .toEqual([['María', 400], ['Lucía', 250], ['José', 0]]);
  });

  it('el resumen cuenta a quién hay que atender, de toda la lista', () => {
    expect(summarizeDebtors(list(), NOW).attention).toEqual({
      unmarked: { patients: 1 },
      missed: { patients: 1 },
      attendedUnpaid: { patients: 2, amount: 650 },
      comingSoon: { patients: 0 },
      noNextAppointment: { patients: 2 },
    });
  });
});

// NOW son las 10:00 del 1 dic en la clínica (UTC-5): hoy va de 01 dic 05:00Z a
// 02 dic 05:00Z, y mañana termina el 03 dic a las 05:00Z.
describe('vienen hoy o mañana y orden por próxima cita', () => {
  const next = (id: string, scheduledDate: string) => ({ id, scheduledDate: new Date(scheduledDate) });
  const list = (nextAppointments: [string, ReturnType<typeof next>][]) => buildDebtors(sources({
    orders: [order('o1', 'p1', 1200), order('o2', 'p2', 750), order('o3', 'p3', 600)],
    nextAppointments: new Map(nextAppointments),
  }), NOW);
  const names = (debtors: PatientDebt[]) => debtors.map((d) => d.patient.firstName);
  const comingSoon = (scheduledDate: string) =>
    filterDebtors(list([['p1', next('n1', scheduledDate)]]), { attention: 'comingSoon' }, NOW).length === 1;

  it.each([
    ['hoy, a primera hora (00:00 de la clínica)', '2026-12-01T05:00:00Z', true],
    ['hoy, una hora que ya pasó', '2026-12-01T13:00:00Z', true],
    ['hoy por la tarde', '2026-12-01T21:00:00Z', true],
    ['mañana a las 00:00', '2026-12-02T05:00:00Z', true],
    ['mañana a las 23:59', '2026-12-03T04:59:00Z', true],
    ['pasado mañana a las 00:00', '2026-12-03T05:00:00Z', false],
    ['la próxima semana', '2026-12-09T15:00:00Z', false],
    ['ayer a las 23:59 (no es una próxima cita)', '2026-12-01T04:59:00Z', false],
  ])('%s', (_label, scheduledDate, expected) => {
    expect(isComingSoon(new Date(scheduledDate), NOW)).toBe(expected);
    expect(comingSoon(scheduledDate)).toBe(expected);
  });

  it('quien no tiene próxima cita no «viene hoy o mañana»', () => {
    expect(filterDebtors(list([]), { attention: 'comingSoon' }, NOW)).toEqual([]);
  });

  it('el día se mide en hora de la clínica, no en UTC', () => {
    // 23:30 del 1 dic en la clínica (ya es 2 dic en UTC): mañana sigue siendo el 2 dic.
    const late = new Date('2026-12-02T04:30:00Z');
    expect(isComingSoon(new Date('2026-12-03T04:59:00Z'), late)).toBe(true);
    expect(isComingSoon(new Date('2026-12-03T05:00:00Z'), late)).toBe(false);
  });

  it('se combina con los demás filtros', () => {
    const debtors = list([['p1', next('n1', '2026-12-01T21:00:00Z')], ['p2', next('n2', '2026-12-02T15:00:00Z')]]);
    expect(names(filterDebtors(debtors, { attention: 'comingSoon' }, NOW)).sort()).toEqual(['Lucía', 'María']);
    expect(names(filterDebtors(debtors, { attention: 'comingSoon', search: 'lucia' }, NOW))).toEqual(['Lucía']);
  });

  it('el resumen cuenta a quienes vienen hoy o mañana y a quienes no tienen próxima cita', () => {
    const debtors = list([['p1', next('n1', '2026-12-03T04:59:00Z')], ['p2', next('n2', '2026-12-03T05:00:00Z')]]);
    expect(summarizeDebtors(debtors, NOW).attention).toMatchObject({
      comingSoon: { patients: 1 },
      noNextAppointment: { patients: 1 },
    });
  });

  it('ordena por la próxima cita más cercana; sin próxima cita, al final', () => {
    const debtors = list([['p1', next('n1', '2026-12-05T15:00:00Z')], ['p3', next('n3', '2026-12-01T21:00:00Z')]]);
    expect(names(sortDebtors(debtors, 'nextAppointment'))).toEqual(['José', 'María', 'Lucía']);
  });

  it('con la misma fecha o sin próxima cita, desempata por nombre', () => {
    const same = list([['p1', next('n1', '2026-12-02T15:00:00Z')], ['p2', next('n2', '2026-12-02T15:00:00Z')]]);
    expect(names(sortDebtors(same, 'nextAppointment'))).toEqual(['Lucía', 'María', 'José']);
    expect(names(sortDebtors(list([]), 'nextAppointment'))).toEqual(['José', 'Lucía', 'María']);
  });
});

describe('clientes antiguos y marcar como pagado', () => {
  const NOW_DAY = new Date('2026-12-07T15:00:00Z');
  const debtors = () => buildDebtors(sources({
    orders: [order('o1', 'p1', 300, []), order('o2', 'p2', 500, []), order('o3', 'p3', 100, [])],
    lastVisits: new Map([['p1', new Date('2026-11-20T15:00:00Z')], ['p2', new Date('2026-08-01T15:00:00Z')]]),
  }), NOW_DAY);

  it('cada deudor trae su última visita y se filtra por antigüedad, como en Leads', () => {
    const list = debtors();
    expect(list.find((d) => d.patient.id === 'p3')?.lastVisitAt).toBeNull();
    const absence = parseDebtQuery({ months: '3' }, NOW_DAY).absence;
    expect(absence).toEqual({ fromKey: null, toKey: '2026-09-07', months: 3 });
    // Sólo quien no viene hace 3 meses o más; quien nunca vino no entra.
    expect(filterDebtors(list, { absence }, NOW_DAY).map((d) => d.patient.id)).toEqual(['p2']);
    expect(() => parseDebtQuery({ months: '3', from: '2026-01-01', to: '2026-02-01' }, NOW_DAY)).toThrow(AppError);
  });

  it('valida lo que se manda al marcar como pagado', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(parseSettleInput({ patientIds: [id, id], paymentMethod: 'yape', note: '  ', expectedTotal: '120.50' }))
      .toMatchObject({ patientIds: [id], paymentMethod: 'yape', note: null });
    for (const body of [
      { patientIds: [], paymentMethod: 'cash', expectedTotal: 10 },
      { patientIds: ['x'], paymentMethod: 'cash', expectedTotal: 10 },
      { patientIds: [id], paymentMethod: 'account_credit', expectedTotal: 10 }, // con saldo no: no es dinero que entra
      { patientIds: [id], paymentMethod: 'cash' },
      { patientIds: [id], paymentMethod: 'cash', expectedTotal: 0 },
      { patientIds: [id], paymentMethod: 'cash', expectedTotal: 10, note: 'x'.repeat(501) },
    ]) expect(() => parseSettleInput(body)).toThrow(AppError);
  });
});
