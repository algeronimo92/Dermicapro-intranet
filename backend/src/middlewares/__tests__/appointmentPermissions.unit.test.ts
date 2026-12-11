import { Request, Response } from 'express';
import prisma from '../../config/database';
import { authorizeAppointment } from '../appointmentPermissions';

jest.mock('../../config/database', () => ({ __esModule: true, default: { appointment: { findUnique: jest.fn() } } }));
const find = prisma.appointment.findUnique as jest.Mock;
function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response;
}
beforeEach(() => jest.clearAllMocks());
it.each([
  ['sales', 'reserved', 'edit', { scheduledDate: '2026-12-01' }, true],
  ['medical_staff', 'in_progress', 'edit', { sessionOperations: {} }, true],
  ['sales', 'attended', 'edit', { scheduledDate: '2026-12-01', status: 'reserved' }, false],
  ['medical_staff', 'cancelled', 'edit', { durationMinutes: 60 }, false],
  ['assistant', 'reserved', 'edit', { status: 'in_progress' }, true],
  ['assistant', 'reserved', 'edit', { status: 'in_progress', sessionOperations: {} }, false],
  ['assistant', 'reserved', 'edit', { scheduledDate: '2026-12-01' }, false],
  ['admin', 'attended', 'edit', { sessionOperations: {} }, true],
  ['medical_staff', 'attended', 'attendees', {}, false],
  ['assistant', 'attended', 'attendees', {}, false],
  ['sales', 'attended', 'attendees', {}, true],
  ['assistant', 'in_progress', 'attendees', {}, true],
  ['sales', 'cancelled', 'attendees', {}, false],
  ['assistant', 'reserved', 'edit', { status: 'cancelled' }, false],
  ['assistant', 'reserved', 'edit', { status: 'no_show' }, false],
  ['sales', 'attended', 'edit', { status: 'in_progress' }, false],
  ['medical_staff', 'attended', 'edit', { status: 'in_progress' }, true],
  ['sales', 'cancelled', 'edit', { status: 'reserved' }, true],
  ['sales', 'no_show', 'edit', { status: 'in_progress' }, false],
  ['admin', 'no_show', 'edit', { status: 'in_progress' }, true],
  ['admin', 'reserved', 'edit', { status: 'invalid' }, false],
  ['assistant', 'reserved', 'receipt', {}, false],
  ['medical_staff', 'reserved', 'receipt', {}, false],
  ['sales', 'attended', 'receipt', {}, true],
  ['admin', 'cancelled', 'receipt', {}, false],
  ['medical_staff', 'in_progress', 'photos', {}, true],
  ['assistant', 'attended', 'photos', {}, true],
  ['admin', 'no_show', 'photos', {}, false],
  ['assistant', 'in_progress', 'attend', {}, true],
  ['sales', 'cancelled', 'attend', {}, false],
] as const)('%s: %s / %s', async (role, status, action, body, allowed) => {
  find.mockResolvedValue({ status });
  const req = { params: { id: 'appointment' }, user: { id: 'self', roleName: role }, body } as unknown as Request;
  const res = response();
  const next = jest.fn();
  await authorizeAppointment(action)(req, res, next);
  expect(find).toHaveBeenCalledWith({ where: { id: 'appointment' }, select: { status: true } });
  if (allowed) expect(next).toHaveBeenCalledTimes(1);
  else {
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  }
});
it('responde 404 sin ejecutar la operación si la cita no existe', async () => {
  find.mockResolvedValue(null);
  const res = response();
  const next = jest.fn();
  await authorizeAppointment('edit')({ params: { id: 'missing' }, user: { id: 'self', roleName: 'admin' } } as unknown as Request, res, next);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(next).not.toHaveBeenCalled();
});
it('si la cita ya no está en el estado que se veía en pantalla responde 409, no 403', async () => {
  find.mockResolvedValue({ status: 'attended' });
  const res = response();
  const next = jest.fn();
  const body = { status: 'no_show', expectedStatus: 'reserved' };
  await authorizeAppointment('edit')({ params: { id: 'appointment' }, user: { id: 'self', roleName: 'admin' }, body } as unknown as Request, res, next);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json).toHaveBeenCalledWith({ error: 'La cita ya fue cambiada por otra persona. Actualice la lista y revise cómo quedó.' });
  expect(next).not.toHaveBeenCalled();
});
it('con el estado esperado correcto decide igual que siempre', async () => {
  find.mockResolvedValue({ status: 'reserved' });
  const res = response();
  const next = jest.fn();
  const body = { status: 'no_show', expectedStatus: 'reserved' };
  await authorizeAppointment('edit')({ params: { id: 'appointment' }, user: { id: 'self', roleName: 'admin' }, body } as unknown as Request, res, next);
  expect(next).toHaveBeenCalledTimes(1);
});

describe('asistente y golden offer: puede venderla, y nada más', () => {
  const sale = { goldenOfferId: 'offer', reservationAmount: 500, reservationPaymentMethod: 'cash' };
  const allowed = async (body: unknown, status = 'in_progress', role = 'assistant') => {
    find.mockResolvedValue({ status });
    const req = { params: { id: 'appointment' }, user: { id: 'self', roleName: role }, body } as unknown as Request;
    const next = jest.fn();
    await authorizeAppointment('edit')(req, response(), next);
    return next.mock.calls.length === 1;
  };

  it('vende la oferta además de lo que vino a hacerse', async () => {
    expect(await allowed({ sessionOperations: { goldenOffer: { ...sale, scheduleToday: false } } })).toBe(true);
  });

  it('la vende como cambio: quita un tratamiento sólo si la oferta ocupa su lugar', async () => {
    expect(await allowed({ sessionOperations: { toDelete: ['s1'], goldenOffer: { ...sale, scheduleToday: true } } })).toBe(true);
    expect(await allowed({ sessionOperations: { toDelete: ['s1'], goldenOffer: { ...sale, scheduleToday: false } } })).toBe(false);
    expect(await allowed({ sessionOperations: { toDelete: ['s1', 's2'], goldenOffer: { ...sale, scheduleToday: true } } })).toBe(false);
  });

  it('sin una venta de verdad no puede quitar tratamientos', async () => {
    expect(await allowed({ sessionOperations: { goldenOffer: null, toDelete: ['s1'] } })).toBe(false);
    expect(await allowed({ sessionOperations: { goldenOffer: {}, toDelete: ['s1'] } })).toBe(false);
    expect(await allowed({ sessionOperations: { toDelete: ['s1'] } })).toBe(false);
  });

  it('no puede colar otros cambios junto con la venta, ni vender fuera de la atención', async () => {
    expect(await allowed({ sessionOperations: { goldenOffer: { ...sale, scheduleToday: false }, toCreate: [{}] } })).toBe(false);
    expect(await allowed({ scheduledDate: '2026-12-10', sessionOperations: { goldenOffer: { ...sale, scheduleToday: false } } })).toBe(false);
    expect(await allowed({ sessionOperations: { goldenOffer: { ...sale, scheduleToday: false } } }, 'reserved')).toBe(false);
  });
});
it('atender una cita ya atendida responde 409 «ya fue atendida», no 403', async () => {
  find.mockResolvedValue({ status: 'attended' });
  const req = { params: { id: 'appointment' }, user: { id: 'self', roleName: 'assistant' }, body: {} } as unknown as Request;
  const res = response();
  const next = jest.fn();
  await authorizeAppointment('attend')(req, res, next);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json).toHaveBeenCalledWith({ error: 'La cita ya fue atendida' });
  expect(next).not.toHaveBeenCalled();
});
