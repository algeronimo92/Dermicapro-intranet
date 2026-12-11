import { isBookingEdit } from '../appointmentInterest.service';
import { assertReleasable } from '../commissionRelease.service';
import { parseManualAmount, parseManualCommission } from '../manualCommission.service';

/**
 * Venta en cabina y comisión manual: quién corrige una separación, qué se
 * acepta al registrar una comisión a mano y cuándo se puede aprobar.
 */

describe('isBookingEdit: ¿corrección de la separación o cambio en cabina?', () => {
  const base = { appointmentCreatedById: 'vendedora', appointmentStatus: 'reserved' };

  it('quien separó la cita siempre corrige lo suyo, también con el paciente en atención', () => {
    expect(isBookingEdit({ ...base, editorId: 'vendedora', editorIsAdmin: false })).toBe(true);
    expect(isBookingEdit({ ...base, appointmentStatus: 'in_progress', editorId: 'vendedora', editorIsAdmin: false })).toBe(true);
  });

  it('administración corrige mientras la cita sigue agendada', () => {
    expect(isBookingEdit({ ...base, editorId: 'admin', editorIsAdmin: true })).toBe(true);
    expect(isBookingEdit({ ...base, appointmentStatus: 'in_progress', editorId: 'admin', editorIsAdmin: true })).toBe(false);
  });

  it('el personal de cabina nunca: lo que agrega es una venta en cabina', () => {
    expect(isBookingEdit({ ...base, editorId: 'cabina', editorIsAdmin: false })).toBe(false);
    expect(isBookingEdit({ ...base, appointmentStatus: 'in_progress', editorId: 'cabina', editorIsAdmin: false })).toBe(false);
  });
});

describe('parseManualCommission', () => {
  const body = { appointmentId: 'cita', serviceInstanceId: 'tratamiento', commissionAmount: '60.5', notes: '  Cambió HIFU por bioestimulador  ' };
  const cabin = { id: 'cabina', isAdmin: false };
  const admin = { id: 'admin', isAdmin: true };

  it('el personal registra la suya', () => {
    expect(parseManualCommission(body, cabin)).toEqual({
      appointmentId: 'cita', serviceInstanceId: 'tratamiento', salesPersonId: 'cabina',
      commissionAmount: 60.5, notes: 'Cambió HIFU por bioestimulador', createdById: 'cabina',
    });
    expect(parseManualCommission({ ...body, salesPersonId: 'cabina' }, cabin).salesPersonId).toBe('cabina');
  });

  it('sólo administración la registra para otra persona', () => {
    expect(parseManualCommission({ ...body, salesPersonId: 'cabina' }, admin))
      .toMatchObject({ salesPersonId: 'cabina', createdById: 'admin' });
    expect(() => parseManualCommission({ ...body, salesPersonId: 'otra' }, cabin))
      .toThrow(expect.objectContaining({ statusCode: 403 }));
    expect(() => parseManualCommission(body, admin)).toThrow('Elija a quién se le paga la comisión');
  });

  it.each([
    [{ appointmentId: '' }, 'Elija la cita de la comisión'],
    [{ serviceInstanceId: undefined }, 'Elija el tratamiento de la cita que se comisiona'],
    [{ notes: '   ' }, 'Explique el cambio que se hizo en cabina'],
    [{ notes: 'x'.repeat(501) }, 'La explicación no puede pasar de 500 caracteres'],
    [{ commissionAmount: '' }, 'Indique el monto de la comisión'],
    [{ commissionAmount: 0 }, 'El monto de la comisión debe ser mayor que 0'],
    [{ commissionAmount: -5 }, 'El monto de la comisión debe ser mayor que 0'],
    [{ commissionAmount: 'abc' }, 'El monto de la comisión debe ser mayor que 0'],
  ])('rechaza %j', (change, message) => {
    expect(() => parseManualCommission({ ...body, ...change }, cabin)).toThrow(message);
    expect(() => parseManualCommission({ ...body, ...change }, cabin)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('el monto se guarda al céntimo', () => {
    expect(parseManualAmount(60.555)).toBe(60.56);
    expect(parseManualAmount('18')).toBe(18);
  });
});

describe('assertReleasable: cuándo se puede aprobar', () => {
  it('con la cita atendida y algo pagado, pasa', () => {
    expect(() => assertReleasable({ releasable: true, waitingFor: null, paid: 100 })).not.toThrow();
  });

  it('sin asistencia no (400, el mensaje de siempre)', () => {
    expect(() => assertReleasable({ releasable: false, waitingFor: 'attendance', paid: 0 }))
      .toThrow(expect.objectContaining({ statusCode: 400, message: 'No se puede aprobar la comisión: la cita no ha sido atendida' }));
    expect(() => assertReleasable(undefined)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('atendida pero sin ningún pago, todavía no (409)', () => {
    expect(() => assertReleasable({ releasable: false, waitingFor: 'payment', paid: 0 }))
      .toThrow(expect.objectContaining({
        statusCode: 409,
        message: 'No se puede aprobar la comisión todavía: el paciente aún no ha pagado nada de este tratamiento',
      }));
  });
});
