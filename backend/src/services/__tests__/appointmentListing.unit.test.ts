import { AppError } from '../../middlewares/errorHandler';
import { clinicDayRange } from '../../utils/dateUtils';
import {
  MAX_APPOINTMENTS_PER_PAGE,
  parseAppointmentSchedule,
  parseListPaging,
  visibleSessions,
} from '../appointmentListing';

describe('clinicDayRange', () => {
  it('toma las fechas como días de la clínica (UTC-5), los dos incluidos', () => {
    const range = clinicDayRange('2026-12-01', '2026-12-31');
    expect(range?.gte?.toISOString()).toBe('2026-12-01T05:00:00.000Z');
    expect(range?.lt?.toISOString()).toBe('2027-01-01T05:00:00.000Z');
  });

  it('incluye la cita de las 8 p. m. del último día y deja fuera la de la noche anterior al primero', () => {
    const { gte, lt } = clinicDayRange('2026-12-31', '2026-12-31')!;
    const eightPmLastDay = new Date('2027-01-01T01:00:00.000Z'); // 31 dic, 8:00 p. m. en Lima
    const eightPmDayBefore = new Date('2026-12-31T01:00:00.000Z'); // 30 dic, 8:00 p. m. en Lima
    expect(eightPmLastDay >= gte! && eightPmLastDay < lt!).toBe(true);
    expect(eightPmDayBefore >= gte!).toBe(false);
  });

  it('acepta sólo un extremo', () => {
    expect(clinicDayRange('2026-12-01')).toEqual({ gte: new Date('2026-12-01T05:00:00.000Z') });
    expect(clinicDayRange(undefined, '2026-12-01')).toEqual({ lt: new Date('2026-12-02T05:00:00.000Z') });
    expect(clinicDayRange()).toEqual({});
  });

  it('devuelve null con una fecha ilegible', () => {
    expect(clinicDayRange('ayer')).toBeNull();
    expect(clinicDayRange('2026-12-01', '2026-13-45')).toBeNull();
  });
});

describe('parseListPaging', () => {
  it('usa página 1 y 10 por página cuando no llegan', () => {
    expect(parseListPaging({})).toEqual({ page: 1, take: 10 });
  });

  it('pone tope al tamaño de página', () => {
    expect(parseListPaging({ page: '2', limit: '50000' })).toEqual({ page: 2, take: MAX_APPOINTMENTS_PER_PAGE });
  });

  it.each([{ page: '0' }, { page: 'x' }, { limit: '-5' }, { limit: '1.5' }])('rechaza %p', (query) => {
    expect(() => parseListPaging(query)).toThrow(AppError);
  });
});

describe('parseAppointmentSchedule', () => {
  it('no devuelve nada cuando la petición no cambia fecha ni duración', () => {
    expect(parseAppointmentSchedule({ status: 'cancelled' })).toEqual({});
    expect(parseAppointmentSchedule(undefined)).toEqual({});
  });

  it('lee la fecha ISO y la duración', () => {
    expect(parseAppointmentSchedule({ scheduledDate: '2026-12-10T15:00:00.000Z', durationMinutes: '45' })).toEqual({
      scheduledDate: new Date('2026-12-10T15:00:00.000Z'),
      durationMinutes: 45,
    });
  });

  it.each([
    { scheduledDate: 'mañana' },
    { scheduledDate: 12345 },
    { durationMinutes: 0 },
    { durationMinutes: -30 },
    { durationMinutes: 10 },
    { durationMinutes: 5000 },
    { durationMinutes: 'media hora' },
    { durationMinutes: 45.5 },
  ])('rechaza %p con 400', (body) => {
    try {
      parseAppointmentSchedule(body);
      throw new Error('debió rechazar');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(400);
    }
  });
});

describe('visibleSessions', () => {
  const session = (over: Partial<{ serviceInstanceId: string; sessionNumber: number | null; deletedAt: Date | null; deleteReason: string | null }>) => ({
    serviceInstanceId: 'a',
    sessionNumber: 1,
    deletedAt: null,
    deleteReason: null,
    ...over,
  });
  const earlier = new Date('2026-12-01T15:00:00.000Z');
  const later = new Date('2026-12-02T15:00:00.000Z');

  it('deja fuera los tratamientos quitados de una cita vigente', () => {
    const kept = session({ serviceInstanceId: 'a' });
    const removed = session({ serviceInstanceId: 'b', deletedAt: earlier, deleteReason: 'Cambio de paquete' });
    expect(visibleSessions('reserved', [kept, removed])).toEqual([kept]);
  });

  it('en una cita cancelada muestra lo que retiró su última cancelación, sin repetir', () => {
    const old = session({ serviceInstanceId: 'old', deletedAt: earlier, deleteReason: 'Cita cancelada' });
    const last = session({ serviceInstanceId: 'a', deletedAt: later, deleteReason: 'Cita cancelada' });
    const twin = session({ serviceInstanceId: 'a', deletedAt: later, deleteReason: 'Cita cancelada' });
    const edited = session({ serviceInstanceId: 'c', deletedAt: later, deleteReason: 'Editado' });
    expect(visibleSessions('cancelled', [old, last, twin, edited])).toEqual([last]);
  });

  it('una cita cancelada antes de que cancelar retirara las sesiones muestra las que conserva', () => {
    const live = session({});
    expect(visibleSessions('cancelled', [live])).toEqual([live]);
  });
});
