import { AppError } from '../../middlewares/errorHandler';
import { parseAmount, parseVoidReason, validateNewPayment, voidBalanceDelta } from '../payments.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const base = { patientId: 'pat1', amountPaid: 100, paymentMethod: 'yape', paymentType: 'payment_order_payment', paymentOrderId: 'po1' };

describe('validateNewPayment: qué acepta «Registrar pago»', () => {
  it('un pago de orden, que es lo único que envía la pantalla', () => {
    const payment = validateNewPayment(base);
    expect(payment).toMatchObject({ patientId: 'pat1', paymentOrderId: 'po1', appointmentId: null, paymentMethod: 'yape' });
    expect(payment.amount.toFixed(2)).toBe('100.00');
  });

  it('un pago de orden con saldo a favor', () => {
    expect(validateNewPayment({ ...base, paymentMethod: 'account_credit' }).paymentMethod).toBe('account_credit');
  });

  it('una penalidad u otro cobro, sin orden', () => {
    expect(validateNewPayment({ ...base, paymentOrderId: null, paymentType: 'penalty' }).paymentType).toBe('penalty');
    expect(validateNewPayment({ ...base, paymentOrderId: undefined, paymentType: 'other', paymentMethod: 'cash' }).paymentType).toBe('other');
  });

  it('un pago de servicio ligado a su cita', () => {
    expect(validateNewPayment({ ...base, paymentOrderId: null, paymentType: 'service_payment', appointmentId: 'apt1' }).appointmentId)
      .toBe('apt1');
  });

  it.each([
    ['un abono de saldo (el único camino es «Agregar saldo»)',
      { paymentType: 'account_credit', paymentOrderId: null }, /Agregar saldo/],
    ['un abono de saldo colgado de una orden: contaría como saldo y como pagado',
      { paymentType: 'account_credit' }, /Agregar saldo/],
    ['una reserva (el único camino es la cita)',
      { paymentType: 'reservation', paymentOrderId: null, appointmentId: 'apt1' }, /desde la cita/],
    ['un pago de orden sin orden', { paymentOrderId: null }, /paymentOrderId es requerido/],
    ['otro tipo de cobro colgado de una orden', { paymentType: 'other' }, /debe ser de tipo «pago de orden»/],
    ['una penalidad colgada de una orden', { paymentType: 'penalty' }, /debe ser de tipo «pago de orden»/],
    ['una penalidad pagada con saldo: saldo que sale sin decir a qué se aplicó',
      { paymentType: 'penalty', paymentOrderId: null, paymentMethod: 'account_credit' }, /no se puede pagar con saldo a favor/],
    ['otro cobro pagado con saldo',
      { paymentType: 'other', paymentOrderId: null, paymentMethod: 'account_credit' }, /no se puede pagar con saldo a favor/],
    ['un pago de servicio sin cita', { paymentType: 'service_payment', paymentOrderId: null }, /appointmentId/],
    ['un tipo que no existe', { paymentType: 'refund' }, /Tipo de pago inválido/],
    ['un método que no existe', { paymentMethod: 'bitcoin' }, /Método de pago inválido/],
    ['monto cero', { amountPaid: 0 }, /Faltan campos requeridos/],
    ['monto negativo', { amountPaid: -5 }, /mayor a 0/],
    ['monto que no es número', { amountPaid: 'abc' }, /mayor a 0/],
    ['monto con milésimas', { amountPaid: 10.005 }, /dos decimales/],
    ['sin paciente', { patientId: '' }, /Faltan campos requeridos/],
  ])('rechaza %s', (_what, change, message) => {
    expect(() => validateNewPayment({ ...base, ...change })).toThrow(message);
    expect(() => validateNewPayment({ ...base, ...change })).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('parseAmount', () => {
  it('acepta números y texto con hasta dos decimales', () => {
    expect(parseAmount('150.50').toFixed(2)).toBe('150.50');
    expect(parseAmount(0.01).toFixed(2)).toBe('0.01');
  });

  it.each([0, -1, 'x', NaN, Infinity, null, undefined, {}])('rechaza %p', (value) => {
    expect(() => parseAmount(value)).toThrow();
  });
});

describe('voidBalanceDelta: qué le pasa al saldo a favor al anular un pago', () => {
  it('pago de orden en efectivo: el saldo no cambia', () => {
    expect(voidBalanceDelta({ paymentType: 'payment_order_payment', paymentMethod: 'cash', amountPaid: 100 }).toNumber()).toBe(0);
  });

  it('pago de orden hecho con saldo: el saldo vuelve', () => {
    expect(voidBalanceDelta({ paymentType: 'payment_order_payment', paymentMethod: 'account_credit', amountPaid: 100 }).toNumber()).toBe(100);
  });

  it('reserva: el saldo que acreditó se descuenta', () => {
    expect(voidBalanceDelta({ paymentType: 'reservation', paymentMethod: 'yape', amountPaid: 50 }).toNumber()).toBe(-50);
  });

  it('abono de saldo: el saldo que acreditó se descuenta (antes se quedaba y se podía retirar)', () => {
    expect(voidBalanceDelta({ paymentType: 'account_credit', paymentMethod: 'cash', amountPaid: 500 }).toNumber()).toBe(-500);
  });

  it('reserva pagada con saldo: entró y salió, no cambia nada', () => {
    expect(voidBalanceDelta({ paymentType: 'reservation', paymentMethod: 'account_credit', amountPaid: 50 }).toNumber()).toBe(0);
  });
});

describe('parseVoidReason: el motivo de anular o corregir un pago', () => {
  const rejection = (...args: Parameters<typeof parseVoidReason>) => {
    try {
      parseVoidReason(...args);
      return null;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { status: error.statusCode, message: error.message };
    }
  };

  it('devuelve el motivo sin espacios alrededor, por corto que sea', () => {
    expect(parseVoidReason('  Monto equivocado  ')).toBe('Monto equivocado');
    expect(parseVoidReason('x')).toBe('x');
    expect(parseVoidReason('x'.repeat(500))).toHaveLength(500);
  });

  it.each([undefined, null, '', '   ', 5, {}, ['motivo']])('es obligatorio: %p', (raw) => {
    expect(rejection(raw)).toEqual({ status: 400, message: 'Indique por qué se anula el pago' });
  });

  it('el mensaje cambia según para qué se pide', () => {
    expect(rejection('', 'Indique por qué se corrige el pago')).toEqual({ status: 400, message: 'Indique por qué se corrige el pago' });
  });

  it('no pasa de 500 caracteres', () => {
    expect(rejection('x'.repeat(501))).toEqual({ status: 400, message: 'El motivo no puede pasar de 500 caracteres' });
  });
});
