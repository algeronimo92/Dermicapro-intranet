import type { ConclusionSummary } from '../../services/serviceInstances.service';
import {
  cancelledAppointments,
  confirmLabel,
  isCancellation,
  needsSecondConfirmation,
  noCreditExplanation,
  removedSessionLine,
  soles,
} from '../conclusionSummary';

/**
 * Los textos del resumen de «Concluir tratamiento». Los montos vienen del
 * servidor; aquí sólo se comprueba que se explican bien.
 */

const summary = (overrides: Partial<ConclusionSummary> = {}): ConclusionSummary => ({
  serviceInstanceId: 'si1',
  patientId: 'pat1',
  serviceName: 'Hollywood Peel',
  packageLabel: 'x3',
  totalSessions: 3,
  attendedSessions: 2,
  unitPrice: 180,
  unitPriceSource: 'sale',
  consumedValue: 360,
  finalPriceBefore: 400,
  finalPriceAfter: 360,
  paymentOrder: {
    id: 'po1', totalBefore: 400, totalAfter: 360, statusBefore: 'paid', statusAfter: 'paid',
    paidNet: 400, debtBefore: 0, debtAfter: 0, otherPackages: 0,
  },
  creditAmount: 40,
  noCreditReason: null,
  balanceBefore: 0,
  balanceAfter: 40,
  removedSessions: [],
  hasCommission: true,
  blockers: [],
  ...overrides,
});

const removed = (overrides: Partial<ConclusionSummary['removedSessions'][number]> = {}) => ({
  sessionNumber: 3,
  appointmentId: 'apt3',
  scheduledDate: '2026-12-12T15:00:00.000Z',
  appointmentStatus: 'reserved',
  cancelsAppointment: true,
  ...overrides,
});

describe('por qué no hay nada que devolver', () => {
  it('con devolución no hay nada que explicar', () => {
    expect(noCreditExplanation(summary())).toBeNull();
  });

  it('las sesiones hechas igualan el precio', () => {
    expect(noCreditExplanation(summary({ creditAmount: 0, noCreditReason: 'sessions_cover_price' }))).toBe(
      'Las 2 sesiones realizadas, a precio de sesión suelta, igualan o superan el precio del tratamiento.',
    );
    expect(noCreditExplanation(summary({ creditAmount: 0, attendedSessions: 1, noCreditReason: 'sessions_cover_price' }))).toMatch(
      /^La sesión realizada, a precio de sesión suelta, iguala/,
    );
  });

  it('lo pagado cubre primero el otro tratamiento de la orden', () => {
    const one = summary({ creditAmount: 0, noCreditReason: 'other_packages_first' });
    expect(noCreditExplanation({ ...one, paymentOrder: { ...one.paymentOrder!, otherPackages: 1 } })).toBe(
      'Lo pagado cubre primero el otro tratamiento de la misma orden.',
    );
    expect(noCreditExplanation({ ...one, paymentOrder: { ...one.paymentOrder!, otherPackages: 2 } })).toBe(
      'Lo pagado cubre primero los otros tratamientos de la misma orden.',
    );
  });

  it('lo pagado no supera lo ya hecho', () => {
    const partial = summary({ creditAmount: 0, noCreditReason: 'debt_remains' });
    expect(noCreditExplanation({ ...partial, paymentOrder: { ...partial.paymentOrder!, paidNet: 300 } })).toBe(
      'Lo pagado (S/. 300.00) no supera el valor de las 2 sesiones realizadas.',
    );
  });

  it.each([
    ['no_payment_order', /no está en ninguna orden de pago/],
    ['order_cancelled', /ya estaba cancelada/],
    ['nothing_paid', /no se ha pagado nada/],
  ] as const)('%s', (noCreditReason, expected) => {
    expect(noCreditExplanation(summary({ creditAmount: 0, noCreditReason }))).toMatch(expected);
  });
});

describe('qué pasa con las sesiones que quedaban', () => {
  it('una cita reservada que queda vacía se cancela', () => {
    expect(removedSessionLine(removed())).toMatch(/^Se cancelará la cita del \d{2}\/12\/2026 \(sesión 3\)\.$/);
  });

  it('una cita con otros tratamientos sigue en pie', () => {
    expect(removedSessionLine(removed({ cancelsAppointment: false }))).toMatch(/la cita sigue con sus otros tratamientos/);
  });

  it('una inasistencia sigue siendo inasistencia', () => {
    expect(removedSessionLine(removed({ appointmentStatus: 'no_show', cancelsAppointment: false }))).toMatch(/sigue como «no asistió»/);
  });

  it('cuenta cada cita cancelada una sola vez', () => {
    const sessions = [removed(), removed({ sessionNumber: 4 }), removed({ appointmentId: 'apt5', cancelsAppointment: false })];
    expect(cancelledAppointments(summary({ removedSessions: sessions }))).toBe(1);
  });
});

describe('confirmar', () => {
  it('con devolución, el botón dice el monto y se pide una segunda confirmación', () => {
    expect(confirmLabel(summary())).toBe('Confirmar y pasar S/. 40.00 a saldo');
    expect(needsSecondConfirmation(summary())).toBe(true);
  });

  it('sin devolución ni citas afectadas basta un clic', () => {
    const none = summary({ creditAmount: 0, noCreditReason: 'sessions_cover_price' });
    expect(confirmLabel(none)).toBe('Concluir tratamiento');
    expect(needsSecondConfirmation(none)).toBe(false);
  });

  it('si se cancela una cita también se confirma dos veces', () => {
    expect(needsSecondConfirmation(summary({ creditAmount: 0, removedSessions: [removed()] }))).toBe(true);
  });

  it('sin ninguna sesión hecha es una cancelación', () => {
    const cancellation = summary({ attendedSessions: 0, creditAmount: 0, noCreditReason: 'nothing_paid' });
    expect(isCancellation(cancellation)).toBe(true);
    expect(confirmLabel(cancellation)).toBe('Cancelar tratamiento');
  });

  it('los soles llevan siempre dos decimales', () => {
    expect(soles(40)).toBe('S/. 40.00');
    expect(soles(133.3)).toBe('S/. 133.30');
  });
});
