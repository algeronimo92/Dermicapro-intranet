import { allocatePaidByPackage } from '../packagePayments';

/**
 * Lo pagado es de la orden de pago; para mostrarlo por tratamiento se reparte
 * en el orden en que se vendieron, sin pasar del precio de cada uno.
 */

const payment = (amountPaid: number, extra: { voidedAt?: string | null; paymentType?: string } = {}) => ({
  amountPaid, paymentType: 'payment_order_payment', voidedAt: null, ...extra,
});

const paid = (packages: Parameters<typeof allocatePaidByPackage>[0]) => Object.fromEntries(allocatePaidByPackage(packages));

describe('repartir lo pagado de una orden entre sus tratamientos', () => {
  it('una orden con un solo tratamiento: todo lo pagado es suyo', () => {
    expect(paid([
      { id: 'a', finalPrice: 400, paymentOrder: { id: 'po1', totalAmount: 400, payments: [payment(250)] } },
    ])).toEqual({ a: 250 });
  });

  it('sin orden de pago no hay nada pagado', () => {
    expect(paid([{ id: 'a', finalPrice: 400, paymentOrder: null }, { id: 'b', finalPrice: 100 }])).toEqual({ a: 0, b: 0 });
  });

  it('dos tratamientos en una orden pagada: cada uno su precio, no el total dos veces', () => {
    const paymentOrder = { id: 'po1', totalAmount: 500, payments: [payment(500)] };
    expect(paid([
      { id: 'a', finalPrice: 300, createdAt: '2026-11-01T10:00:00Z', paymentOrder },
      { id: 'b', finalPrice: 200, createdAt: '2026-11-02T10:00:00Z', paymentOrder },
    ])).toEqual({ a: 300, b: 200 });
  });

  it('pago parcial: se llena primero el que se vendió antes, venga en el orden que venga', () => {
    const paymentOrder = { id: 'po1', totalAmount: 500, payments: [payment(350)] };
    expect(paid([
      { id: 'b', finalPrice: 200, createdAt: '2026-11-02T10:00:00Z', paymentOrder },
      { id: 'a', finalPrice: 300, createdAt: '2026-11-01T10:00:00Z', paymentOrder },
    ])).toEqual({ a: 300, b: 50 });
  });

  it('lo devuelto a saldo ya no cuenta como pagado (cambio de paquete x3 -> x1)', () => {
    // Cobrado 400; el paquete bajó a 180 y la orden devolvió 220 a saldo.
    expect(paid([
      { id: 'a', finalPrice: 180, paymentOrder: { id: 'po1', totalAmount: 180, payments: [payment(400)], refundedNet: 220 } },
    ])).toEqual({ a: 180 });
  });

  it('un pago anulado no cuenta', () => {
    expect(paid([
      { id: 'a', finalPrice: 400, paymentOrder: { id: 'po1', totalAmount: 400, payments: [payment(400, { voidedAt: '2026-12-01T10:00:00Z' }), payment(100)] } },
    ])).toEqual({ a: 100 });
  });

  it('usa las cifras del servidor cuando la orden ya las trae', () => {
    expect(paid([
      { id: 'a', finalPrice: 180, paymentOrder: { id: 'po1', totalAmount: 180, payments: [payment(400)], totalPaid: 180, balance: 0 } },
    ])).toEqual({ a: 180 });
  });

  it('nunca reparte más de lo que vale cada tratamiento ni más de lo pagado', () => {
    const paymentOrder = { id: 'po1', totalAmount: 300, payments: [payment(900)] };
    const result = paid([
      { id: 'a', finalPrice: 100, createdAt: '2026-11-01T10:00:00Z', paymentOrder },
      { id: 'b', finalPrice: 200, createdAt: '2026-11-02T10:00:00Z', paymentOrder },
    ]);
    expect(result).toEqual({ a: 100, b: 200 });
  });

  it('cada orden reparte sólo entre los suyos', () => {
    expect(paid([
      { id: 'a', finalPrice: 300, paymentOrder: { id: 'po1', totalAmount: 300, payments: [payment(300)] } },
      { id: 'b', finalPrice: 200, paymentOrder: { id: 'po2', totalAmount: 200, payments: [] } },
    ])).toEqual({ a: 300, b: 0 });
  });
});
