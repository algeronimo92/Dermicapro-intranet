import { Appointment, AppointmentStatus, Role } from '../../types';
import {
  applyFilters,
  canMarkNoShow,
  canMoveAppointment,
  canReschedule,
  daySummary,
  DEFAULT_FILTERS,
  filterOptions,
  hasActiveFilters,
  overlappingAppointments,
  staffConflicts,
  toActionTarget,
  treatmentSummary,
} from '../calendarAppointments';

const now = new Date(2026, 11, 3, 12, 0);

const appointment = (over: Partial<Appointment> = {}): Appointment =>
  ({
    id: 'a1',
    patientId: 'p1',
    scheduledDate: new Date(2026, 11, 3, 15, 0).toISOString(),
    durationMinutes: 60,
    status: AppointmentStatus.reserved,
    createdAt: now.toISOString(),
    patient: { id: 'p1', firstName: 'María', lastName: 'Peña', dni: '45678912' },
    createdBy: { id: 'u-ventas', firstName: 'Grecia', lastName: 'Ramos' },
    appointmentServices: [
      {
        id: 's1',
        appointmentId: 'a1',
        serviceInstanceId: 'si1',
        sessionNumber: 2,
        createdAt: now.toISOString(),
        serviceInstance: { totalSessions: 6, service: { id: 'svc-hifu', name: 'HIFU' } },
      },
    ],
    ...over,
  }) as unknown as Appointment;

const withStaff = (id: string, hour: number, staffId: string, status = AppointmentStatus.reserved) =>
  appointment({
    id,
    status,
    scheduledDate: new Date(2026, 11, 3, hour, 0).toISOString(),
    attendees: [{ user: { id: staffId, firstName: 'Diego', lastName: 'Luna' } }] as Appointment['attendees'],
  });

describe('lo que dice la cita', () => {
  it('resume el tratamiento con su número de sesión', () => {
    expect(treatmentSummary(appointment())).toBe('HIFU 2/6');
  });

  it('no cuenta los tratamientos quitados de la cita', () => {
    const removed = appointment();
    removed.appointmentServices![0].deletedAt = now.toISOString();
    expect(treatmentSummary(removed)).toBe('Sin tratamiento');
  });

  it('el resumen del día no cuenta las canceladas y señala las reservadas sin reserva', () => {
    const summary = daySummary([
      appointment({ id: '1' }),
      appointment({ id: '2', reservationPayment: { id: 'r', receiptUrl: null, receiptUrls: [], amountPaid: 50, paymentMethod: 'yape' } }),
      appointment({ id: '3', status: AppointmentStatus.cancelled }),
    ]);
    expect(summary).toEqual({ total: 2, withoutReservation: 1 });
  });
});

describe('quién puede mover una cita en la agenda', () => {
  it('ventas, médico y admin mueven una cita reservada de hoy en adelante', () => {
    expect(canMoveAppointment(appointment(), Role.sales, now)).toBe(true);
    expect(canMoveAppointment(appointment(), Role.medical_staff, now)).toBe(true);
    expect(canMoveAppointment(appointment(), Role.admin, now)).toBe(true);
  });

  it('un asistente no: el servidor le rechazaría el cambio', () => {
    expect(canMoveAppointment(appointment(), Role.assistant, now)).toBe(false);
  });

  it('nadie mueve una cita atendida, cancelada o de un día que ya pasó', () => {
    expect(canMoveAppointment(appointment({ status: AppointmentStatus.attended }), Role.admin, now)).toBe(false);
    expect(canMoveAppointment(appointment({ status: AppointmentStatus.cancelled }), Role.admin, now)).toBe(false);
    const yesterday = appointment({ scheduledDate: new Date(2026, 11, 2, 15, 0).toISOString() });
    expect(canMoveAppointment(yesterday, Role.admin, now)).toBe(false);
  });

  it('una cita de hoy cuya hora ya pasó todavía se puede acomodar', () => {
    const earlier = appointment({ scheduledDate: new Date(2026, 11, 3, 9, 0).toISOString() });
    expect(canMoveAppointment(earlier, Role.sales, now)).toBe(true);
  });

  it('«Reagendar» es para reservadas y no asistidas; «No asistió», sólo si la hora ya pasó', () => {
    expect(canReschedule(appointment(), Role.sales)).toBe(true);
    expect(canReschedule(appointment({ status: AppointmentStatus.no_show }), Role.sales)).toBe(true);
    expect(canReschedule(appointment({ status: AppointmentStatus.attended }), Role.admin)).toBe(false);
    expect(canReschedule(appointment(), Role.assistant)).toBe(false);
    expect(canMarkNoShow(appointment(), Role.sales, now)).toBe(false);
    const earlier = appointment({ scheduledDate: new Date(2026, 11, 3, 9, 0).toISOString() });
    expect(canMarkNoShow(earlier, Role.sales, now)).toBe(true);
  });

  it('prepara la cita para los modales sin inventar cuánto debe el paciente', () => {
    const target = toActionTarget(appointment(), now);
    expect(target).toMatchObject({ appointmentId: 'a1', patientName: 'María Peña', status: 'reserved', isPast: false });
    expect(target?.treatments[0]).toMatchObject({ serviceName: 'HIFU', sessionNumber: 2, totalSessions: 6 });
    expect(toActionTarget(appointment({ status: AppointmentStatus.attended }), now)).toBeNull();
  });
});

describe('filtros', () => {
  const list = [
    appointment({ id: '1' }),
    appointment({ id: '2', status: AppointmentStatus.cancelled }),
    appointment({ id: '3', patient: { id: 'p3', firstName: 'José', lastName: 'Núñez', dni: '11122233' } as Appointment['patient'] }),
  ];

  it('por defecto esconde las canceladas, y eso no cuenta como filtro puesto', () => {
    expect(applyFilters(list, DEFAULT_FILTERS).map((item) => item.id)).toEqual(['1', '3']);
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false);
  });

  it('busca por nombre sin importar tildes ni mayúsculas, y por DNI', () => {
    expect(applyFilters(list, { ...DEFAULT_FILTERS, search: 'nunez' }).map((item) => item.id)).toEqual(['3']);
    expect(applyFilters(list, { ...DEFAULT_FILTERS, search: '4567' }).map((item) => item.id)).toEqual(['1']);
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, search: 'nunez' })).toBe(true);
  });

  it('mostrar las canceladas es un filtro puesto', () => {
    const filters = { ...DEFAULT_FILTERS, hiddenStatuses: [] };
    expect(applyFilters(list, filters)).toHaveLength(3);
    expect(hasActiveFilters(filters)).toBe(true);
  });

  it('filtra por quién agendó, quién atiende y servicio', () => {
    const staffed = [withStaff('con', 10, 'u-diego'), appointment({ id: 'sin' })];
    expect(applyFilters(staffed, { ...DEFAULT_FILTERS, staffId: 'u-diego' }).map((item) => item.id)).toEqual(['con']);
    expect(applyFilters(staffed, { ...DEFAULT_FILTERS, sellerId: 'otra' })).toHaveLength(0);
    expect(applyFilters(staffed, { ...DEFAULT_FILTERS, serviceId: 'svc-hifu' })).toHaveLength(2);
    expect(filterOptions(staffed)).toEqual({
      staff: [{ id: 'u-diego', name: 'Diego Luna' }],
      sellers: [{ id: 'u-ventas', name: 'Grecia Ramos' }],
      services: [{ id: 'svc-hifu', name: 'HIFU' }],
    });
  });
});

describe('cruces de horario', () => {
  it('avisa cuando la misma persona figura en dos citas a la vez', () => {
    const conflicts = staffConflicts([withStaff('a', 10, 'u-diego'), withStaff('b', 10, 'u-diego'), withStaff('c', 12, 'u-diego')]);
    expect(conflicts.get('a')).toEqual(['Diego Luna']);
    expect(conflicts.get('b')).toEqual(['Diego Luna']);
    expect(conflicts.has('c')).toBe(false);
  });

  it('una cita cancelada no cruza con nada', () => {
    const conflicts = staffConflicts([withStaff('a', 10, 'u-diego'), withStaff('b', 10, 'u-diego', AppointmentStatus.cancelled)]);
    expect(conflicts.size).toBe(0);
  });

  it('cuenta las citas vigentes del horario al que se quiere mover, sin la propia', () => {
    const list = [
      appointment({ id: 'propia', scheduledDate: new Date(2026, 11, 3, 10, 0).toISOString() }),
      appointment({ id: 'otra', scheduledDate: new Date(2026, 11, 3, 10, 30).toISOString() }),
      appointment({ id: 'cancelada', status: AppointmentStatus.cancelled, scheduledDate: new Date(2026, 11, 3, 10, 0).toISOString() }),
      appointment({ id: 'despues', scheduledDate: new Date(2026, 11, 3, 11, 0).toISOString() }),
    ];
    const busy = overlappingAppointments(list, new Date(2026, 11, 3, 10, 0), 60, 'propia');
    expect(busy.map((item) => item.id)).toEqual(['otra']);
  });
});
