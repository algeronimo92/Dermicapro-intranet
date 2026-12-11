import { Prisma } from '@prisma/client';
import { parseChangeReason, recordReschedule, recordStatusChange } from '../appointmentChanges.service';
import {
  APPOINTMENT_CHANGED_MESSAGE,
  assertAppointmentAsExpected,
  parseExpectedAppointment,
  type ExpectedAppointment,
} from '../appointmentExpectation';
import { parseRescheduleDate, rescheduleAppointment } from '../appointmentReschedule.service';
import { lockPackageCommissions } from '../commission.service';

/**
 * Reagendar una cita y el historial que deja, sin base de datos: qué se valida,
 * qué se escribe y en qué casos se crea una cita nueva. Lo que depende de la
 * base (bloqueos, números ocupados de verdad) está en
 * __integration__/appointmentReschedule.integration.test.ts.
 */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../commission.service', () => ({
  BINDING_COMMISSIONS: {},
  lockPackageCommissions: jest.fn(),
}));
jest.mock('../appointmentInterest.service', () => ({
  carryAppointmentInterests: jest.fn(),
}));

const NOW = new Date('2026-12-01T15:00:00Z');
const OLD_DATE = new Date('2026-11-20T15:00:00Z');
const NEW_DATE = new Date('2026-12-10T15:00:00Z');

const tx = {
  $queryRaw: jest.fn(),
  appointment: { update: jest.fn(), create: jest.fn(), findUniqueOrThrow: jest.fn() },
  appointmentChange: { create: jest.fn() },
  session: { findMany: jest.fn(), create: jest.fn(), count: jest.fn() },
  serviceInstance: { findMany: jest.fn() },
};
const client = tx as unknown as Prisma.TransactionClient;

/** La cita tal como está guardada. */
const stored = (status: string | null) =>
  tx.$queryRaw.mockResolvedValue(status ? [{ status, patient_id: 'pat1', scheduled_date: OLD_DATE }] : []);

/** El paquete del paciente, con sus sesiones ocupadas en otras citas. */
const packageRow = (extra: Record<string, unknown> = {}) => ({
  id: 'si1', patientId: 'pat1', serviceId: 'svc1', totalSessions: 3, concludedAt: null, paymentOrderId: null,
  service: { name: 'Hollywood Peel' }, servicePackage: { label: 'x3' }, commissions: [], appointmentServices: [],
  ...extra,
});

const reschedule = (reason: string | null = null, expected?: ExpectedAppointment) =>
  rescheduleAppointment(client, { appointmentId: 'apt1', scheduledDate: NEW_DATE, reason, userId: 'u1', expected });

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode: number; message: string };
  }
  throw new Error('Se esperaba un rechazo');
};

beforeEach(() => {
  jest.resetAllMocks();
  tx.appointment.update.mockResolvedValue({ id: 'apt1', scheduledDate: NEW_DATE, status: 'reserved' });
  tx.appointment.create.mockResolvedValue({ id: 'apt2', scheduledDate: NEW_DATE, status: 'reserved' });
  tx.appointment.findUniqueOrThrow.mockResolvedValue({ durationMinutes: 45, createdById: 'seller' });
  tx.session.findMany.mockResolvedValue([{ serviceInstanceId: 'si1', sessionNumber: 2 }]);
  tx.session.count.mockResolvedValue(1);
  tx.serviceInstance.findMany.mockResolvedValue([packageRow()]);
});

describe('parseRescheduleDate', () => {
  it('acepta una fecha ISO futura', () => {
    expect(parseRescheduleDate('2026-12-10T15:00:00.000Z', NOW)).toEqual(NEW_DATE);
  });

  it.each([
    [undefined, /Indique la nueva fecha/],
    ['', /Indique la nueva fecha/],
    [1765378800000, /Indique la nueva fecha/],
    ['mañana', /no es válida/],
    ['2026-11-30T15:00:00.000Z', /posterior a este momento/],
    ['2026-12-01T15:00:00.000Z', /posterior a este momento/], // ahora mismo tampoco
  ])('rechaza %p con 400', (value, message) => {
    expect(() => parseRescheduleDate(value, NOW)).toThrow(message);
    expect(() => parseRescheduleDate(value, NOW)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('parseChangeReason', () => {
  it('es opcional: ausente o vacío es «sin motivo»', () => {
    expect(parseChangeReason(undefined)).toBeNull();
    expect(parseChangeReason(null)).toBeNull();
    expect(parseChangeReason('   ')).toBeNull();
  });

  it('quita los espacios de los extremos', () => {
    expect(parseChangeReason('  Pidió otro día  ')).toBe('Pidió otro día');
  });

  it('rechaza lo que no es texto y lo que pasa de 500 caracteres', () => {
    expect(() => parseChangeReason(5)).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => parseChangeReason('x'.repeat(501))).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(parseChangeReason('x'.repeat(500))).toHaveLength(500);
  });
});

describe('historial de la cita', () => {
  it('un cambio de estado deja una fila; el mismo estado, ninguna', async () => {
    expect(await recordStatusChange(client, { appointmentId: 'apt1', fromStatus: 'reserved', toStatus: 'cancelled', reason: 'Viajó', userId: 'u1' })).toBe(true);
    expect(tx.appointmentChange.create).toHaveBeenCalledWith({
      data: { appointmentId: 'apt1', kind: 'status_changed', fromStatus: 'reserved', toStatus: 'cancelled', reason: 'Viajó', createdById: 'u1' },
    });

    expect(await recordStatusChange(client, { appointmentId: 'apt1', fromStatus: 'attended', toStatus: 'attended', userId: 'u1' })).toBe(false);
    expect(tx.appointmentChange.create).toHaveBeenCalledTimes(1);
  });

  it('un estado que no existe no se escribe', async () => {
    expect(await recordStatusChange(client, { appointmentId: 'apt1', fromStatus: 'reserved', toStatus: 'borrada', userId: 'u1' })).toBe(false);
    expect(tx.appointmentChange.create).not.toHaveBeenCalled();
  });

  it('un cambio de fecha deja una fila con la fecha anterior y la nueva; la misma fecha, ninguna', async () => {
    expect(await recordReschedule(client, { appointmentId: 'apt1', fromDate: OLD_DATE, toDate: NEW_DATE, userId: 'u1' })).toBe(true);
    expect(tx.appointmentChange.create.mock.calls[0][0].data).toMatchObject({
      appointmentId: 'apt1', kind: 'rescheduled', fromDate: OLD_DATE, toDate: NEW_DATE,
      fromStatus: null, toStatus: null, replacedAppointmentId: null, reason: null, createdById: 'u1',
    });

    expect(await recordReschedule(client, { appointmentId: 'apt1', fromDate: OLD_DATE, toDate: new Date(OLD_DATE), userId: 'u1' })).toBe(false);
    expect(tx.appointmentChange.create).toHaveBeenCalledTimes(1);
  });
});

describe('reagendar una cita reservada', () => {
  it('le cambia la fecha a la misma cita y lo deja en el historial', async () => {
    stored('reserved');
    const result = await reschedule('Pidió otro día');

    expect(result).toEqual({
      appointment: { id: 'apt1', scheduledDate: NEW_DATE, status: 'reserved' }, created: false,
      carriedSessions: 1, skippedSessions: 0,
    });
    expect(tx.appointment.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'apt1' }, data: { scheduledDate: NEW_DATE } }));
    expect(tx.appointmentChange.create.mock.calls[0][0].data).toMatchObject({
      appointmentId: 'apt1', kind: 'rescheduled', fromDate: OLD_DATE, toDate: NEW_DATE,
      replacedAppointmentId: null, reason: 'Pidió otro día', createdById: 'u1',
    });
    expect(tx.appointment.create).not.toHaveBeenCalled();
    expect(tx.session.create).not.toHaveBeenCalled();
  });

  it('con la misma fecha no hay nada que reagendar', async () => {
    stored('reserved');
    const error = await rejection(
      rescheduleAppointment(client, { appointmentId: 'apt1', scheduledDate: new Date(OLD_DATE), reason: null, userId: 'u1' }),
    );
    expect(error.statusCode).toBe(400);
    expect(tx.appointment.update).not.toHaveBeenCalled();
  });
});

describe('reagendar una cita a la que el paciente no asistió', () => {
  it('crea una cita nueva con los mismos tratamientos y deja la anterior como estaba', async () => {
    stored('no_show');
    const result = await reschedule();

    expect(result).toEqual({
      appointment: { id: 'apt2', scheduledDate: NEW_DATE, status: 'reserved' }, created: true,
      carriedSessions: 1, skippedSessions: 0,
    });
    expect(tx.appointment.create.mock.calls[0][0].data).toEqual({
      patientId: 'pat1', scheduledDate: NEW_DATE, durationMinutes: 45, createdById: 'seller', status: 'reserved',
    });
    expect(tx.session.create).toHaveBeenCalledWith({ data: { appointmentId: 'apt2', serviceInstanceId: 'si1', sessionNumber: 2 } });
    expect(tx.appointment.update).not.toHaveBeenCalled(); // la falta sigue contando
    expect(tx.appointmentChange.create.mock.calls[0][0].data).toMatchObject({
      appointmentId: 'apt2', kind: 'rescheduled', replacedAppointmentId: 'apt1',
      fromDate: OLD_DATE, toDate: NEW_DATE, fromStatus: 'no_show', toStatus: 'reserved', createdById: 'u1',
    });
  });

  it('bloquea los paquetes antes de mirar si el número está libre', async () => {
    stored('no_show');
    await reschedule();
    expect(lockPackageCommissions).toHaveBeenCalledWith(client, ['si1']);
  });

  it('si esa sesión ya está en otra cita, responde 409 y no crea nada', async () => {
    stored('no_show');
    tx.serviceInstance.findMany.mockResolvedValue([packageRow({
      appointmentServices: [{ id: 's9', appointmentId: 'apt9', sessionNumber: 2, appointment: { status: 'reserved' } }],
    })]);
    const error = await rejection(reschedule());

    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('La sesión 2 de «Hollywood Peel x3» ya está agendada o realizada en otra cita');
    expect(tx.appointment.create).not.toHaveBeenCalled();
    expect(tx.appointmentChange.create).not.toHaveBeenCalled();
  });

  it('si el tratamiento ya fue concluido, responde 409', async () => {
    stored('no_show');
    tx.serviceInstance.findMany.mockResolvedValue([packageRow({ concludedAt: new Date('2026-11-25T15:00:00Z') })]);
    const error = await rejection(reschedule());

    expect(error.statusCode).toBe(409);
    expect(error.message).toMatch(/ya fue concluido/);
    expect(tx.appointment.create).not.toHaveBeenCalled();
  });

  it('sin tratamientos, o con una sesión sin número, pide crear una cita nueva', async () => {
    stored('no_show');
    tx.session.findMany.mockResolvedValue([]);
    expect(await rejection(reschedule())).toMatchObject({ statusCode: 409, message: 'Esta cita ya no tiene tratamientos; cree una nueva' });

    tx.session.findMany.mockResolvedValue([{ serviceInstanceId: 'si1', sessionNumber: null }]);
    expect((await rejection(reschedule())).statusCode).toBe(409);
    expect(tx.appointment.create).not.toHaveBeenCalled();
  });
});

describe('reagendar una falta con varios tratamientos', () => {
  const laser = (extra: Record<string, unknown> = {}) =>
    packageRow({ id: 'si2', serviceId: 'svc2', service: { name: 'Láser' }, servicePackage: { label: null }, ...extra });
  const taken = { id: 's9', appointmentId: 'apt9', sessionNumber: 2, appointment: { status: 'reserved' } };

  beforeEach(() => {
    stored('no_show');
    tx.session.findMany.mockResolvedValue([
      { serviceInstanceId: 'si1', sessionNumber: 2 },
      { serviceInstanceId: 'si2', sessionNumber: 1 },
    ]);
  });

  it('pasa a la cita nueva sólo la sesión que todavía no tiene otra fecha', async () => {
    tx.serviceInstance.findMany.mockResolvedValue([packageRow({ appointmentServices: [taken] }), laser()]);
    const result = await reschedule();

    expect(result).toMatchObject({ created: true, carriedSessions: 1, skippedSessions: 1 });
    expect(tx.session.create).toHaveBeenCalledTimes(1);
    expect(tx.session.create).toHaveBeenCalledWith({ data: { appointmentId: 'apt2', serviceInstanceId: 'si2', sessionNumber: 1 } });
    expect(tx.appointmentChange.create).toHaveBeenCalledTimes(1);
  });

  it('deja fuera la de un tratamiento concluido', async () => {
    tx.serviceInstance.findMany.mockResolvedValue([packageRow(), laser({ concludedAt: new Date('2026-11-25T15:00:00Z') })]);
    const result = await reschedule();

    expect(result).toMatchObject({ created: true, carriedSessions: 1, skippedSessions: 1 });
    expect(tx.session.create).toHaveBeenCalledWith({ data: { appointmentId: 'apt2', serviceInstanceId: 'si1', sessionNumber: 2 } });
  });

  it('otro número del mismo paquete en otra cita no impide pasar este', async () => {
    tx.serviceInstance.findMany.mockResolvedValue([packageRow({ appointmentServices: [{ ...taken, sessionNumber: 1 }] }), laser()]);
    expect(await reschedule()).toMatchObject({ carriedSessions: 2, skippedSessions: 0 });
    expect(tx.session.create).toHaveBeenCalledTimes(2);
  });

  it('si ninguna queda por reagendar, responde 409 y no crea nada', async () => {
    tx.serviceInstance.findMany.mockResolvedValue([
      packageRow({ appointmentServices: [taken] }),
      laser({ concludedAt: new Date('2026-11-25T15:00:00Z') }),
    ]);
    const error = await rejection(reschedule());

    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('La sesión 2 de «Hollywood Peel x3» ya está agendada o realizada en otra cita');
    expect(tx.appointment.create).not.toHaveBeenCalled();
    expect(tx.session.create).not.toHaveBeenCalled();
  });
});

describe('la cita ya no está como se veía en la lista', () => {
  it('lee los dos campos opcionales de la petición', () => {
    expect(parseExpectedAppointment(undefined)).toEqual({ status: null, scheduledDate: null });
    expect(parseExpectedAppointment({ expectedStatus: '', expectedScheduledDate: null })).toEqual({ status: null, scheduledDate: null });
    expect(parseExpectedAppointment({ expectedStatus: 'reserved', expectedScheduledDate: OLD_DATE.toISOString() }))
      .toEqual({ status: 'reserved', scheduledDate: OLD_DATE });
    expect(() => parseExpectedAppointment({ expectedStatus: 5 })).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => parseExpectedAppointment({ expectedScheduledDate: 'ayer' })).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => parseExpectedAppointment({ expectedScheduledDate: 1765378800000 })).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('sin nada esperado, o si coincide, no rechaza', () => {
    const current = { status: 'reserved', scheduledDate: OLD_DATE };
    expect(() => assertAppointmentAsExpected(current, undefined)).not.toThrow();
    expect(() => assertAppointmentAsExpected(current, { status: null, scheduledDate: null })).not.toThrow();
    expect(() => assertAppointmentAsExpected(current, { status: 'reserved', scheduledDate: new Date(OLD_DATE) })).not.toThrow();
  });

  it.each<[string, ExpectedAppointment]>([
    ['otro estado', { status: 'no_show', scheduledDate: null }],
    ['otra fecha', { status: null, scheduledDate: NEW_DATE }],
    ['otra fecha con el mismo estado', { status: 'reserved', scheduledDate: NEW_DATE }],
  ])('con %s responde 409 con el mensaje de «ya fue cambiada»', (_name, expected) => {
    expect(() => assertAppointmentAsExpected({ status: 'reserved', scheduledDate: OLD_DATE }, expected))
      .toThrow(expect.objectContaining({ statusCode: 409, message: APPOINTMENT_CHANGED_MESSAGE }));
  });

  it('el mensaje es el que la pantalla reconoce', () => {
    expect(APPOINTMENT_CHANGED_MESSAGE).toBe('La cita ya fue cambiada por otra persona. Actualice la lista y revise cómo quedó.');
  });

  it('reagendar una reservada que otra persona ya movió: 409 y no cambia nada', async () => {
    stored('reserved');
    const error = await rejection(reschedule(null, { status: 'reserved', scheduledDate: new Date('2026-11-19T15:00:00Z') }));

    expect(error).toMatchObject({ statusCode: 409, message: APPOINTMENT_CHANGED_MESSAGE });
    expect(tx.appointment.update).not.toHaveBeenCalled();
    expect(tx.appointmentChange.create).not.toHaveBeenCalled();
  });

  it('reagendar una falta que otra persona ya reactivó: 409 y no crea la cita', async () => {
    stored('reserved');
    const error = await rejection(reschedule(null, { status: 'no_show', scheduledDate: OLD_DATE }));

    expect(error).toMatchObject({ statusCode: 409, message: APPOINTMENT_CHANGED_MESSAGE });
    expect(tx.appointment.update).not.toHaveBeenCalled();
    expect(tx.appointment.create).not.toHaveBeenCalled();
  });

  it('si la cita está como se veía, se reagenda', async () => {
    stored('reserved');
    expect(await reschedule(null, { status: 'reserved', scheduledDate: new Date(OLD_DATE) })).toMatchObject({ created: false });
  });
});

describe('citas que no se reagendan', () => {
  it.each(['in_progress', 'attended', 'cancelled'])('una cita %s responde 409', async (status) => {
    stored(status);
    const error = await rejection(reschedule());

    expect(error.statusCode).toBe(409);
    expect(tx.appointment.update).not.toHaveBeenCalled();
    expect(tx.appointment.create).not.toHaveBeenCalled();
  });

  it('una cita que no existe responde 404', async () => {
    stored(null);
    expect((await rejection(reschedule())).statusCode).toBe(404);
  });
});
