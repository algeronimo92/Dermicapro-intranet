import { orderFigures } from '../paymentOrderBalance';

const pay = (amountPaid: number, extra: Record<string, unknown> = {}) =>
  ({ amountPaid, paymentType: 'payment_order_payment', voidedAt: null, ...extra });

describe('orderFigures', () => {
  it('usa las cifras del backend cuando la orden las trae', () => {
    expect(orderFigures({ totalAmount: 400, totalPaid: 150, balance: 250, payments: [pay(999)] }))
      .toEqual({ totalPaid: 150, balance: 250 });
  });

  it('sin cifras del backend suma los pagos de la orden', () => {
    expect(orderFigures({ totalAmount: 400, payments: [pay(100), pay(50.5)] })).toEqual({ totalPaid: 150.5, balance: 249.5 });
  });

  it('un pago anulado no cuenta', () => {
    expect(orderFigures({ totalAmount: 400, payments: [pay(100), pay(300, { voidedAt: '2026-11-30T10:00:00Z' })] }))
      .toEqual({ totalPaid: 100, balance: 300 });
  });

  it('un abono de saldo o una reserva no pagan la orden', () => {
    expect(orderFigures({
      totalAmount: 400,
      payments: [pay(100), pay(200, { paymentType: 'account_credit' }), pay(50, { paymentType: 'reservation' })],
    })).toEqual({ totalPaid: 100, balance: 300 });
  });

  it('lo devuelto a saldo se descuenta de lo pagado', () => {
    expect(orderFigures({ totalAmount: 360, refundedNet: 40, payments: [pay(400)] })).toEqual({ totalPaid: 360, balance: 0 });
  });

  it('una orden pagada de más no muestra saldo negativo', () => {
    expect(orderFigures({ totalAmount: 400, payments: [pay(500)] })).toEqual({ totalPaid: 500, balance: 0 });
  });

  it('acepta montos como texto (así llegan los decimales del backend) y órdenes sin pagos', () => {
    expect(orderFigures({ totalAmount: '400.00', payments: [{ amountPaid: '100.10' }] })).toEqual({ totalPaid: 100.1, balance: 299.9 });
    expect(orderFigures({ totalAmount: 400 })).toEqual({ totalPaid: 0, balance: 400 });
    expect(orderFigures(undefined)).toEqual({ totalPaid: 0, balance: 0 });
  });
});
