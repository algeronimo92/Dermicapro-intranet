import {
  parseAppointmentStatus,
  parseNegotiatedPrice,
  parseReservation,
} from '../appointmentInput';

const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { statusCode?: number }).statusCode;
  }
  return 'ok';
};

describe('separación de la cita', () => {
  it.each([undefined, null, '', 0, '0'])('sin monto (%p) no hay separación', (amount) => {
    expect(parseReservation(amount, undefined)).toBeNull();
  });

  it.each(['cash', 'card', 'transfer', 'yape', 'plin'])('acepta %s', (method) => {
    expect(parseReservation('30', method)).toEqual({ amount: 30, method });
  });

  it('pagarla «con saldo» crearía saldo de la nada: 400', () => {
    expect(status(() => parseReservation(40, 'account_credit'))).toBe(400);
  });

  it.each([[30, 'bitcoin'], [30, undefined], [-20, 'cash'], ['abc', 'cash'], [10.555, 'cash'], [Infinity, 'cash']])(
    'rechaza %p con %p',
    (amount, method) => {
      expect(status(() => parseReservation(amount, method))).toBe(400);
    },
  );
});

describe('estado', () => {
  it('estado de la lista o 400', () => {
    expect(parseAppointmentStatus(undefined)).toBeUndefined();
    expect(parseAppointmentStatus('no_show')).toBe('no_show');
    expect(status(() => parseAppointmentStatus('foo'))).toBe(400);
  });
});

describe('precio pactado', () => {
  it('de 0 en adelante, también por encima del de lista', () => {
    expect(parseNegotiatedPrice(1000).toNumber()).toBe(1000);
    expect(parseNegotiatedPrice('0').toNumber()).toBe(0);
    expect(parseNegotiatedPrice(1200).toNumber()).toBe(1200);
    expect(parseNegotiatedPrice(1700).toNumber()).toBe(1700);
  });

  it.each([100000, -50, 'abc', 10.555])('rechaza %p', (price) => {
    expect(status(() => parseNegotiatedPrice(price))).toBe(400);
  });
});
