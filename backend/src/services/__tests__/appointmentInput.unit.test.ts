import { Prisma } from '@prisma/client';
import {
  parseAppointmentDate,
  parseAppointmentStatus,
  parseDurationMinutes,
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

describe('fecha, duración y estado', () => {
  it('fecha inválida o vacía: 400', () => {
    expect(status(() => parseAppointmentDate('no-es-fecha'))).toBe(400);
    expect(status(() => parseAppointmentDate(''))).toBe(400);
    expect(status(() => parseAppointmentDate(123))).toBe(400);
    expect(parseAppointmentDate('2026-12-10T15:00:00.000Z').toISOString()).toBe('2026-12-10T15:00:00.000Z');
  });

  it('duración entera entre 1 y 1440', () => {
    expect(parseDurationMinutes(undefined)).toBeUndefined();
    expect(parseDurationMinutes('45')).toBe(45);
    for (const bad of [0, -30, 1.5, 'abc', 1441]) expect(status(() => parseDurationMinutes(bad))).toBe(400);
  });

  it('estado de la lista o 400', () => {
    expect(parseAppointmentStatus(undefined)).toBeUndefined();
    expect(parseAppointmentStatus('no_show')).toBe('no_show');
    expect(status(() => parseAppointmentStatus('foo'))).toBe(400);
  });
});

describe('precio pactado', () => {
  const list = new Prisma.Decimal(1200);

  it('de 0 al precio de lista', () => {
    expect(parseNegotiatedPrice(1000, list).toNumber()).toBe(1000);
    expect(parseNegotiatedPrice('0', list).toNumber()).toBe(0);
    expect(parseNegotiatedPrice(1200, list).toNumber()).toBe(1200);
  });

  it.each([1700, -50, 'abc', 10.555])('rechaza %p', (price) => {
    expect(status(() => parseNegotiatedPrice(price, list))).toBe(400);
  });
});
