import { deriveOrderStatus, orderBalance, sumOrderPayments } from '../paymentOrderBalance.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

/**
 * Cuánto se pagó de una orden y en qué estado queda: la cuenta única. Antes
 * cada lectura sumaba por su lado y varias contaban los pagos anulados.
 */
const pay = (amountPaid: number | string, extra: Partial<{ paymentType: string; voidedAt: Date | null }> = {}) =>
  ({ amountPaid, paymentType: 'payment_order_payment', voidedAt: null, ...extra });

describe('sumOrderPayments', () => {
  it('suma los pagos de la orden', () => {
    expect(sumOrderPayments([pay(100), pay('50.50')]).toFixed(2)).toBe('150.50');
  });

  it('un pago anulado no cuenta', () => {
    expect(sumOrderPayments([pay(100), pay(300, { voidedAt: new Date() })]).toFixed(2)).toBe('100.00');
  });

  it('un cobro de otro tipo colgado de la orden no cuenta como pagado', () => {
    expect(sumOrderPayments([pay(100), pay(80, { paymentType: 'other' }), pay(20, { paymentType: 'penalty' })]).toFixed(2))
      .toBe('100.00');
  });

  it('sin pagos es cero', () => {
    expect(sumOrderPayments([]).toFixed(2)).toBe('0.00');
  });

  it('no arrastra errores de coma flotante', () => {
    expect(sumOrderPayments([pay(0.1), pay(0.2)]).toFixed(2)).toBe('0.30');
    expect(sumOrderPayments([pay(0.1), pay(0.2)]).equals(0.3)).toBe(true);
  });
});

describe('deriveOrderStatus', () => {
  it.each([
    [400, 0, 'pending'],
    [400, 0.01, 'partial'],
    [400, 399.99, 'partial'],
    [400, 400, 'paid'],
    [400, 500, 'paid'], // pagada de más sigue pagada
    [0, 0, 'paid'], // un servicio gratuito no debe nada
  ])('total %s, pagado %s -> %s', (total, paid, status) => {
    expect(deriveOrderStatus(total, paid)).toBe(status);
  });
});

describe('orderBalance', () => {
  it('pagado y pendiente de una orden a medio pagar', () => {
    expect(orderBalance(400, [pay(150)])).toEqual({ totalPaid: 150, refundedNet: 0, balance: 250, overpaid: 0 });
  });

  it('los pagos anulados no bajan la deuda', () => {
    expect(orderBalance('400.00', [pay(150), pay(250, { voidedAt: new Date() })]))
      .toEqual({ totalPaid: 150, refundedNet: 0, balance: 250, overpaid: 0 });
  });

  it('una orden pagada de más no tiene saldo pendiente negativo', () => {
    expect(orderBalance(400, [pay(500)])).toEqual({ totalPaid: 500, refundedNet: 0, balance: 0, overpaid: 100 });
  });

  it('lo devuelto a saldo se descuenta de lo pagado', () => {
    // x3 de S/ 400 pagado, concluido con 2 sesiones a S/ 180: la orden baja a 360 y devolvió 40.
    expect(orderBalance(360, [pay(400)], 40)).toEqual({ totalPaid: 360, refundedNet: 40, balance: 0, overpaid: 0 });
  });

  it('si después el paquete vuelve a subir, la deuda reaparece', () => {
    expect(orderBalance(400, [pay(400)], 40)).toEqual({ totalPaid: 360, refundedNet: 40, balance: 40, overpaid: 0 });
  });
});
