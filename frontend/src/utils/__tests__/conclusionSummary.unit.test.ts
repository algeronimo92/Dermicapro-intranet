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

describe('por qué no se suma nada a su saldo a favor', () => {
  it('si se suma algo no hay nada que explicar', () => {
    expect(noCreditExplanation(summary())).toBeNull();
  });

  it('las sesiones hechas igualan el precio', () => {
    expect(noCreditExplanation(summary({
      creditAmount: 0, noCreditReason: 'sessions_cover_price', consumedValue: 400, finalPriceAfter: 400,
    }))).toBe(
      'Las 2 sesiones hechas, a precio de sesión suelta, valen S/. 400.00: igual o más que el precio del tratamiento '
      + '(S/. 400.00). No se le cobra más, pero tampoco sobra nada.',
    );
    expect(noCreditExplanation(summary({
      creditAmount: 0, attendedSessions: 1, noCreditReason: 'sessions_cover_price', consumedValue: 400, finalPriceAfter: 400,
    }))).toMatch(/^La sesión hecha, a precio de sesión suelta, vale S\/\. 400\.00: igual o más/);
  });

  it('lo pagado se usa primero para el otro tratamiento de la orden', () => {
    const one = summary({ creditAmount: 0, noCreditReason: 'other_packages_first' });
    expect(noCreditExplanation({ ...one, paymentOrder: { ...one.paymentOrder!, otherPackages: 1 } })).toBe(
      'Lo que pagó (S/. 400.00) se usa primero para el otro tratamiento que se cobra junto con este, y no sobra nada.',
    );
    expect(noCreditExplanation({ ...one, paymentOrder: { ...one.paymentOrder!, otherPackages: 2 } })).toBe(
      'Lo que pagó (S/. 400.00) se usa primero para los otros tratamientos que se cobran junto con este, y no sobra nada.',
    );
  });

  it('lo pagado no supera lo ya hecho', () => {
    const partial = summary({ creditAmount: 0, noCreditReason: 'debt_remains' });
    expect(noCreditExplanation({ ...partial, paymentOrder: { ...partial.paymentOrder!, paidNet: 300 } })).toBe(
      'Ya pagó S/. 300.00, y las 2 sesiones hechas a precio de sesión suelta valen S/. 360.00: no sobra nada.',
    );
    expect(noCreditExplanation({
      ...partial, attendedSessions: 1, consumedValue: 180, finalPriceAfter: 180,
      paymentOrder: { ...partial.paymentOrder!, paidNet: 100 },
    })).toBe('Ya pagó S/. 100.00, y la sesión hecha a precio de sesión suelta vale S/. 180.00: no sobra nada.');
  });

  it('sin orden de pago: qué queda por cobrar', () => {
    const base = { creditAmount: 0, noCreditReason: 'no_payment_order' as const, paymentOrder: null };
    expect(noCreditExplanation(summary({ ...base, attendedSessions: 0, consumedValue: 0, finalPriceAfter: 0 }))).toBe(
      'Todavía no se le ha cobrado este tratamiento. Al cancelarlo, ya no se le cobrará nada.',
    );
    expect(noCreditExplanation(summary(base))).toBe(
      'Todavía no se le ha cobrado este tratamiento. Se le cobrará solo lo hecho: S/. 360.00.',
    );
    expect(noCreditExplanation(summary({ ...base, consumedValue: 400, finalPriceAfter: 400 }))).toBe(
      'Todavía no se le ha cobrado este tratamiento. Queda por cobrar S/. 400.00.',
    );
  });

  it('sin nada pagado: qué debe de este tratamiento', () => {
    const base = { creditAmount: 0, noCreditReason: 'nothing_paid' as const };
    expect(noCreditExplanation(summary({ ...base, attendedSessions: 0, consumedValue: 0, finalPriceAfter: 0 }))).toBe(
      'Todavía no ha pagado nada. Al cancelar el tratamiento, ya no lo debe.',
    );
    expect(noCreditExplanation(summary(base))).toBe(
      'Todavía no ha pagado nada. De este tratamiento solo debe lo hecho: S/. 360.00.',
    );
    expect(noCreditExplanation(summary({ ...base, consumedValue: 400, finalPriceAfter: 400 }))).toBe(
      'Todavía no ha pagado nada. De este tratamiento debe S/. 400.00.',
    );
  });

  it('la orden ya estaba cancelada', () => {
    expect(noCreditExplanation(summary({ creditAmount: 0, noCreditReason: 'order_cancelled' }))).toBe(
      'El cobro de este tratamiento ya se había cancelado antes, así que no hay dinero que sumar a su saldo a favor.',
    );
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
    expect(removedSessionLine(removed({ appointmentStatus: 'no_show', cancelsAppointment: false }))).toMatch(/Esa cita sigue marcada como «no asistió»\./);
  });

  it('cuenta cada cita cancelada una sola vez', () => {
    const sessions = [removed(), removed({ sessionNumber: 4 }), removed({ appointmentId: 'apt5', cancelsAppointment: false })];
    expect(cancelledAppointments(summary({ removedSessions: sessions }))).toBe(1);
  });
});

describe('confirmar', () => {
  it('si se suma a su saldo a favor, el botón dice el monto y se pide una segunda confirmación', () => {
    expect(confirmLabel(summary())).toBe('Concluir y sumar S/. 40.00 a su saldo a favor');
    expect(confirmLabel(summary({ attendedSessions: 0, consumedValue: 0, finalPriceAfter: 0, creditAmount: 400 })))
      .toBe('Cancelar y sumar S/. 400.00 a su saldo a favor');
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
