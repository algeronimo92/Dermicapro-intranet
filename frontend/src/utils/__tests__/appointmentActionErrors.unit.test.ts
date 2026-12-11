import { appointmentActionError } from '../appointmentActionErrors';

/** Cómo se le dice a quien atiende que no se pudo marcar, reagendar o cancelar una cita. */

const serverError = (status: number, error: string) =>
  ({ isAxiosError: true, response: { status, data: { error } } });

const FALLBACK = 'No se pudo reagendar la cita. Vuelve a intentar.';

describe('appointmentActionError', () => {
  it('una cita que ya cambió pide cerrar y actualizar', () => {
    const stale = { text: 'Esta cita ya fue cambiada por otra persona. Cierra y revisa cómo quedó.', stale: true };
    expect(appointmentActionError(serverError(409, 'La cita ya fue atendida: no se puede reagendar'), FALLBACK)).toEqual(stale);
    expect(appointmentActionError(serverError(409, 'La cita está cancelada: cree una cita nueva'), FALLBACK)).toEqual(stale);
    expect(appointmentActionError(serverError(404, 'Cita no encontrada'), FALLBACK)).toEqual(stale);
  });

  it('si el estado o la fecha ya no son los que se veían, pide cerrar y actualizar', () => {
    const stale = { text: 'Esta cita ya fue cambiada por otra persona. Cierra y revisa cómo quedó.', stale: true };
    const changed = 'La cita ya fue cambiada por otra persona. Actualice la lista y revise cómo quedó.';
    expect(appointmentActionError(serverError(409, changed), FALLBACK)).toEqual(stale);
    // El servidor rechaza la acción porque la cita ya está en otro estado: no es falta de permiso.
    const rejected = 'No tienes permiso para esta acción en el estado actual de la cita';
    expect(appointmentActionError(serverError(403, rejected), FALLBACK)).toEqual(stale);
    // Un 403 por otra razón se muestra tal cual.
    expect(appointmentActionError(serverError(403, 'No tienes permiso para ver esta cita'), FALLBACK))
      .toEqual({ text: 'No tienes permiso para ver esta cita', stale: false });
  });

  it('un número de sesión ya ocupado se dice con su número', () => {
    const error = serverError(409, 'La sesión 2 de «HIFU facial x4» ya está agendada o realizada en otra cita');
    expect(appointmentActionError(error, FALLBACK)).toEqual({
      text: 'La sesión 2 ya tiene otra cita agendada. Cierra y actualiza la lista para ver qué queda por reagendar.',
      stale: true,
    });
  });

  it('un tratamiento concluido no recibe más citas', () => {
    const error = serverError(409, '«HIFU facial x4» ya fue concluido: no recibe más sesiones. Si fue un error, administración puede deshacer la conclusión');
    expect(appointmentActionError(error, FALLBACK).text)
      .toBe('Este tratamiento ya fue concluido; no se le pueden dar más citas.');
  });

  it('sin respuesta del servidor es un problema de conexión', () => {
    const offline = { isAxiosError: true, code: 'ERR_NETWORK' };
    expect(appointmentActionError(offline, FALLBACK)).toEqual({
      text: 'No se pudo guardar. Revisa tu conexión y vuelve a intentar.',
      stale: false,
    });
  });

  it('lo que no se conoce se muestra tal como lo dijo el servidor', () => {
    expect(appointmentActionError(serverError(400, 'La nueva fecha debe ser posterior a este momento'), FALLBACK))
      .toEqual({ text: 'La nueva fecha debe ser posterior a este momento', stale: false });
    expect(appointmentActionError(new Error('x'), FALLBACK)).toEqual({ text: FALLBACK, stale: false });
  });
});
