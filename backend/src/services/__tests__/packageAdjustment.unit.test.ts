import { Prisma } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import {
  calculateConclusion,
  ConclusionInput,
  ConclusionOrderInput,
  parseConcludeInput,
  parseRevertInput,
} from '../packageAdjustment.service';
import { toBalanceMovements } from '../patientBalanceHistory.service';

/**
 * La cuenta de una conclusión, sin base de datos: cuánto vale lo ya hecho, a
 * cuánto baja el paquete y cuánto pasa a saldo. Los casos son los del plan
 * (Hollywood Peel: sesión suelta S/ 180, x3 a S/ 400). Lo que depende de
 * bloqueos y de lo guardado se prueba en
 * __integration__/packageConclusion.integration.test.ts.
 */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const d = (value: number) => new Prisma.Decimal(value);

const order = (overrides: Partial<Record<keyof ConclusionOrderInput, number | string>> = {}): ConclusionOrderInput => ({
  totalBefore: d(Number(overrides.totalBefore ?? 400)),
  statusBefore: String(overrides.statusBefore ?? 'paid'),
  otherPackagesTotal: d(Number(overrides.otherPackagesTotal ?? 0)),
  otherPackages: Number(overrides.otherPackages ?? 0),
  paidNet: d(Number(overrides.paidNet ?? 400)),
});

/** x3 de S/ 400 con sesión suelta de S/ 180 y 2 sesiones hechas, salvo que se diga otra cosa. */
const x3 = (overrides: Partial<{ attended: number; unitPrice: number; originalPrice: number; finalPrice: number; order: ConclusionOrderInput | null }> = {}): ConclusionInput => ({
  attendedSessions: overrides.attended ?? 2,
  unitPrice: d(overrides.unitPrice ?? 180),
  originalPrice: d(overrides.originalPrice ?? 400),
  finalPrice: d(overrides.finalPrice ?? 400),
  order: overrides.order === undefined ? order() : overrides.order,
});

/** Las cifras en números, para comparar de un vistazo. */
function figures(input: ConclusionInput) {
  const result = calculateConclusion(input);
  return {
    consumed: result.consumedValue.toNumber(),
    price: result.finalPriceAfter.toNumber(),
    discount: result.discountAfter.toNumber(),
    total: result.order?.totalAfter.toNumber() ?? null,
    status: result.order?.statusAfter ?? null,
    debt: result.order ? [result.order.debtBefore.toNumber(), result.order.debtAfter.toNumber()] : null,
    credit: result.creditAmount.toNumber(),
    why: result.noCreditReason,
  };
}

describe('calculateConclusion: concluir con 2 sesiones hechas de un x3 de S/ 400', () => {
  it('pagado completo: las 2 sesiones valen 360 y vuelven S/ 40 a saldo', () => {
    expect(figures(x3())).toEqual({
      consumed: 360, price: 360, discount: 40, total: 360, status: 'paid', debt: [0, 0], credit: 40, why: null,
    });
  });

  it('sin orden de pago: baja el precio y no hay nada que devolver', () => {
    expect(figures(x3({ order: null }))).toEqual({
      consumed: 360, price: 360, discount: 40, total: null, status: null, debt: null, credit: 0, why: 'no_payment_order',
    });
  });

  it('orden pendiente (pagó 0): el total baja a 360 y sigue pendiente', () => {
    expect(figures(x3({ order: order({ paidNet: 0, statusBefore: 'pending' }) }))).toMatchObject({
      total: 360, status: 'pending', debt: [400, 360], credit: 0, why: 'nothing_paid',
    });
  });

  it('orden parcial (pagó 250): debe 110 en vez de 150 y no vuelve nada', () => {
    expect(figures(x3({ order: order({ paidNet: 250, statusBefore: 'partial' }) }))).toMatchObject({
      total: 360, status: 'partial', debt: [150, 110], credit: 0, why: 'debt_remains',
    });
  });

  it('pagó 300: la deuda baja de 100 a 60', () => {
    expect(figures(x3({ order: order({ paidNet: 300, statusBefore: 'partial' }) }))).toMatchObject({
      debt: [100, 60], credit: 0, why: 'debt_remains',
    });
  });

  it('vendido con descuento a S/ 360: las sesiones igualan el precio y la devolución es cero', () => {
    expect(figures(x3({ finalPrice: 360, order: order({ totalBefore: 360, paidNet: 360 }) }))).toEqual({
      consumed: 360, price: 360, discount: 40, total: 360, status: 'paid', debt: [0, 0], credit: 0, why: 'sessions_cover_price',
    });
  });

  it('orden con otro tratamiento (700, pagó 500): lo pagado cubre primero el otro', () => {
    const shared = order({ totalBefore: 700, otherPackagesTotal: 300, otherPackages: 1, paidNet: 500, statusBefore: 'partial' });
    expect(figures(x3({ order: shared }))).toMatchObject({
      total: 660, status: 'partial', debt: [200, 160], credit: 0, why: 'other_packages_first',
    });
  });

  it('orden con otro tratamiento pagada entera: vuelve sólo lo que sobra de la orden', () => {
    const shared = order({ totalBefore: 700, otherPackagesTotal: 300, otherPackages: 1, paidNet: 700 });
    expect(figures(x3({ order: shared }))).toMatchObject({ total: 660, status: 'paid', credit: 40, why: null });
  });

  it('una orden ya cancelada no se toca ni devuelve nada', () => {
    expect(figures(x3({ order: order({ statusBefore: 'cancelled', paidNet: 0 }) }))).toMatchObject({
      price: 360, total: 400, status: 'cancelled', credit: 0, why: 'order_cancelled',
    });
  });

  it('si la orden ya estaba pagada de más, vuelve también ese excedente', () => {
    expect(figures(x3({ order: order({ paidNet: 450 }) }))).toMatchObject({ total: 360, status: 'paid', credit: 90 });
  });
});

describe('calculateConclusion: casos límite', () => {
  it('ninguna sesión hecha y pagado: todo vuelve a saldo y la orden se cancela', () => {
    expect(figures(x3({ attended: 0 }))).toEqual({
      consumed: 0, price: 0, discount: 400, total: 0, status: 'cancelled', debt: [0, 0], credit: 400, why: null,
    });
  });

  it('ninguna sesión hecha y sin pagos: la orden se cancela y no hay nada que devolver', () => {
    expect(figures(x3({ attended: 0, order: order({ paidNet: 0, statusBefore: 'pending' }) }))).toMatchObject({
      price: 0, total: 0, status: 'cancelled', credit: 0, why: 'nothing_paid',
    });
  });

  it('ninguna sesión hecha, con otro tratamiento en la orden: la orden sigue viva', () => {
    const shared = order({ totalBefore: 700, otherPackagesTotal: 300, otherPackages: 1, paidNet: 700 });
    expect(figures(x3({ attended: 0, order: shared }))).toMatchObject({ total: 300, status: 'paid', credit: 400 });
  });

  it('x6 de S/ 900 con 5 hechas a S/ 200: las sesiones sueltas superan el paquete, devolución cero', () => {
    const x6 = x3({ attended: 5, unitPrice: 200, originalPrice: 900, finalPrice: 900, order: order({ totalBefore: 900, paidNet: 900 }) });
    expect(figures(x6)).toMatchObject({ consumed: 1000, price: 900, discount: 0, credit: 0, why: 'sessions_cover_price' });
  });

  it('el precio nunca sube: no deja al paciente debiendo más', () => {
    const cheap = x3({ finalPrice: 100, order: order({ totalBefore: 100, paidNet: 0, statusBefore: 'pending' }) });
    expect(figures(cheap)).toMatchObject({ price: 100, total: 100, debt: [100, 100], credit: 0 });
  });

  it('un tratamiento gratuito no cancela su orden', () => {
    const free = x3({ attended: 1, unitPrice: 0, originalPrice: 0, finalPrice: 0, order: order({ totalBefore: 0, paidNet: 0 }) });
    expect(figures(free)).toMatchObject({ price: 0, total: 0, status: 'paid', credit: 0 });
  });

  it('trabaja con céntimos sin errores de redondeo', () => {
    const cents = x3({ attended: 1, unitPrice: 33.33, originalPrice: 90.1, finalPrice: 90.1, order: order({ totalBefore: 90.1, paidNet: 90.1 }) });
    expect(figures(cents)).toMatchObject({ consumed: 33.33, price: 33.33, discount: 56.77, credit: 56.77 });
  });
});

describe('lo que llega al concluir', () => {
  const valid = { reason: 'patient_declined', clientRequestId: 'req-12345678', expectedCreditAmount: 40 };
  const rejection = (body: unknown, parse: (b: unknown) => unknown = parseConcludeInput) => {
    try {
      parse(body);
      return null;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { status: error.statusCode, message: error.message };
    }
  };

  it('acepta un motivo de la lista, con o sin nota', () => {
    expect(parseConcludeInput({ ...valid, note: '  ya no puede venir  ' })).toMatchObject({
      reason: 'patient_declined', note: 'ya no puede venir', clientRequestId: 'req-12345678',
    });
    expect(parseConcludeInput(valid).note).toBeNull();
    expect(parseConcludeInput({ ...valid, expectedCreditAmount: '40.50' }).expectedCreditAmount.toNumber()).toBe(40.5);
  });

  it.each([undefined, '', 'porque sí', 5, 'toString'])('rechaza el motivo %p', (reason) => {
    expect(rejection({ ...valid, reason })).toEqual({ status: 400, message: 'Indique el motivo de la conclusión' });
  });

  it('«Otro» exige una nota', () => {
    expect(rejection({ ...valid, reason: 'other' })).toEqual({ status: 400, message: 'Con el motivo «Otro» escriba una nota' });
    expect(rejection({ ...valid, reason: 'other', note: '   ' })?.status).toBe(400);
    expect(parseConcludeInput({ ...valid, reason: 'other', note: 'se muda' }).note).toBe('se muda');
  });

  it.each([undefined, null, -1, 'abc', 10.001, NaN, {}])('rechaza el monto esperado %p', (expectedCreditAmount) => {
    expect(rejection({ ...valid, expectedCreditAmount })?.status).toBe(400);
  });

  it.each([undefined, 'corto', 'con espacios 123', 'x'.repeat(65)])('rechaza el identificador %p', (clientRequestId) => {
    expect(rejection({ ...valid, clientRequestId })?.status).toBe(400);
  });

  it('una nota demasiado larga se rechaza', () => {
    expect(rejection({ ...valid, note: 'x'.repeat(501) })?.status).toBe(400);
  });

  it('deshacer exige decir por qué', () => {
    expect(rejection({ clientRequestId: 'req-12345678' }, parseRevertInput)).toEqual({
      status: 400, message: 'Indique por qué se deshace la conclusión',
    });
    expect(parseRevertInput({ clientRequestId: 'req-12345678', reason: ' clic equivocado ' })).toEqual({
      clientRequestId: 'req-12345678', reason: 'clic equivocado',
    });
  });
});

describe('movimientos del saldo a favor', () => {
  const who = { id: 'u1', firstName: 'Ana', lastName: 'Ruiz' };
  const payment = (id: string, paymentType: string, paymentMethod: string, amountPaid: number, day: number, paymentOrderId: string | null = null) => ({
    id, paymentType, paymentMethod, amountPaid, paymentOrderId, receiptUrl: null, notes: null, createdBy: who,
    paymentDate: new Date(Date.UTC(2026, 11, day)),
  });
  const adjustment = (id: string, kind: string, balanceDelta: number, day: number) => ({
    id, kind, balanceDelta, paymentOrderId: 'abcdef-order', note: null, createdBy: who,
    createdAt: new Date(Date.UTC(2026, 11, day)),
    serviceInstance: { service: { name: 'Hollywood Peel' } },
  });

  it('cada movimiento sale con su sentido y su texto, del más reciente al más antiguo', () => {
    const movements = toBalanceMovements(
      [
        payment('p1', 'account_credit', 'yape', 100, 1),
        payment('p2', 'reservation', 'cash', 50, 2),
        payment('p3', 'payment_order_payment', 'account_credit', 80, 3, 'abcdef-order'),
        payment('p4', 'payment_order_payment', 'cash', 300, 4, 'abcdef-order'), // no toca el saldo
      ],
      [
        adjustment('a1', 'early_conclusion', 40, 5),
        adjustment('a2', 'conclusion_reversal', -40, 6),
        adjustment('a3', 'early_conclusion', 0, 7), // conclusión sin devolución
      ],
    );
    expect(movements.map((m) => [m.direction, m.amount, m.label])).toEqual([
      ['out', 40, 'Conclusión deshecha: Hollywood Peel'],
      ['in', 40, 'Devolución por tratamiento concluido: Hollywood Peel'],
      ['out', 80, 'Usado en orden de pago #ABCDEF'],
      ['in', 50, 'Reserva de cita'],
      ['in', 100, 'Abono de saldo'],
    ]);
    expect(movements[4]).toMatchObject({ kind: 'top_up', paymentMethod: 'yape', createdBy: who });
  });

  it('la suma con signo de los movimientos es el saldo', () => {
    const movements = toBalanceMovements(
      [payment('p1', 'account_credit', 'cash', 100, 1), payment('p2', 'payment_order_payment', 'account_credit', 30, 2, 'o1')],
      [adjustment('a1', 'package_change', 220, 3)],
    );
    const balance = movements.reduce((sum, m) => sum + (m.direction === 'in' ? m.amount : -m.amount), 0);
    expect(balance).toBe(290);
  });
});
