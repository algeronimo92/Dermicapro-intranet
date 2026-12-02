import { Request, Response } from 'express';
import prisma from '../../config/database';
import { AppError } from '../../middlewares/errorHandler';
import { deleteAppointment, markAsAttended, updateAppointment } from '../appointments.controller';
import {
  ensurePackageCommission,
  lockPackageCommissions,
  releasePackageCommissions,
} from '../../services/commission.service';
import { ensureInterestCommissions, findUnperformedInterests } from '../../services/interestCommission.service';

/**
 * Qué hace el controlador de citas con la comisión del paquete: cuándo la pide,
 * cuándo la suelta y qué caminos cierra. La regla en sí (una por paquete) se
 * prueba contra la base en __integration__/commissions.integration.test.ts.
 */

const tx = {
  $queryRaw: jest.fn(),
  appointment: { findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), update: jest.fn() },
  appointmentChange: { create: jest.fn() },
  appointmentAttendee: { count: jest.fn() },
  session: { findMany: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  serviceInstance: { findUnique: jest.fn(), findMany: jest.fn(), delete: jest.fn() },
};

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: { $transaction: jest.fn() },
}));
jest.mock('../../services/commission.service', () => ({
  BINDING_COMMISSIONS: {},
  ensurePackageCommission: jest.fn(),
  lockPackageCommissions: jest.fn(),
  releasePackageCommissions: jest.fn(),
}));
jest.mock('../../services/appointmentInterest.service', () => ({
  ...jest.requireActual('../../services/appointmentInterest.service'),
  addAppointmentInterests: jest.fn(),
  removeAppointmentInterests: jest.fn(),
}));
jest.mock('../../services/interestCommission.service', () => ({
  ...jest.requireActual('../../services/interestCommission.service'),
  ensureInterestCommissions: jest.fn(),
  findUnperformedInterests: jest.fn().mockResolvedValue([]),
}));

const ensure = ensurePackageCommission as jest.Mock;
const lock = lockPackageCommissions as jest.Mock;
const release = releasePackageCommissions as jest.Mock;

function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
}

const request = (body: Record<string, unknown> = {}) =>
  ({ params: { id: 'apt1' }, body, user: { id: 'u1', roleName: 'admin' }, headers: {} }) as unknown as Request;

const run = async (handler: (req: Request, res: Response) => Promise<void>, body?: Record<string, unknown>) => {
  const res = response();
  await handler(request(body), res);
  return res;
};

/** Estado de la cita tal como está guardado en la base. */
const storedStatus = (status: string | null) => tx.$queryRaw.mockResolvedValue(status ? [{ status }] : []);

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (prisma.$transaction as jest.Mock).mockImplementation((fn: (client: typeof tx) => unknown) => fn(tx));
  tx.appointment.update.mockResolvedValue({ id: 'apt1' });
  tx.appointment.findUniqueOrThrow.mockResolvedValue({ createdById: 'u1' });
  tx.session.findMany.mockResolvedValue([]);
  (findUnperformedInterests as jest.Mock).mockResolvedValue([]);
  tx.serviceInstance.findMany.mockResolvedValue([]);
});

describe('PUT /appointments/:id', () => {
  it('no marca la cita como atendida: ese camino no genera comisión ni valida profesionales', async () => {
    storedStatus('in_progress');
    const res = await run(updateAppointment, { status: 'attended' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Para marcar la cita como atendida use el botón Atender' });
    expect(tx.appointment.update).not.toHaveBeenCalled();
  });

  it('una cita ya atendida puede guardarse con su mismo estado sin tocar la comisión', async () => {
    storedStatus('attended');
    const res = await run(updateAppointment, { status: 'attended', durationMinutes: '45' });

    expect(res.status).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(tx.appointment.update).toHaveBeenCalled();
  });

  it('no quita tratamientos de una cita atendida', async () => {
    storedStatus('attended');
    const res = await run(updateAppointment, { sessionOperations: { toDelete: ['s1'] } });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toMatch(/Primero deshaga la atención/);
    expect(tx.session.updateMany).not.toHaveBeenCalled();
  });

  it('no borra físicamente un paquete que quedó sin sesiones si tiene comisión', async () => {
    // Cita «no asistió» con dos tratamientos: sus sesiones no ocupaban nada, así
    // que quitar una se permite; el paquete con comisión se queda.
    storedStatus('no_show');
    tx.session.findMany.mockResolvedValue([
      { id: 's1', serviceInstanceId: 'si1' },
      { id: 's2', serviceInstanceId: 'si2' },
    ]);
    tx.serviceInstance.findUnique.mockResolvedValue({
      id: 'si1', appointmentServices: [], paymentOrderId: null, concludedAt: null,
      _count: { commissions: 1, adjustments: 0 },
    });
    await run(updateAppointment, { sessionOperations: { toDelete: ['s1'] } });

    expect(tx.session.updateMany).toHaveBeenCalled(); // la sesión sí se da de baja
    expect(tx.serviceInstance.delete).not.toHaveBeenCalled();
    expect(tx.session.deleteMany).not.toHaveBeenCalled();
  });

  it.each(['in_progress', 'cancelled'])('al deshacer la atención (→ %s) suelta la comisión antes de guardar', async (status) => {
    storedStatus('attended');
    const order: string[] = [];
    release.mockImplementation(async () => { order.push('release'); return 1; });
    tx.appointment.update.mockImplementation(async () => { order.push('update'); return { id: 'apt1' }; });
    const res = await run(updateAppointment, { status });

    expect(res.status).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(tx, 'apt1');
    expect(order).toEqual(['release', 'update']);
  });

  it('si la comisión ya fue aprobada o pagada, la cita sigue atendida', async () => {
    storedStatus('attended');
    release.mockRejectedValue(new AppError('La comisión de esta cita ya fue aprobada o pagada', 409));
    const res = await run(updateAppointment, { status: 'in_progress' });

    expect(res.status).toHaveBeenCalledWith(409);
    expect(tx.appointment.update).not.toHaveBeenCalled();
  });

  it('un cambio de estado que no parte de atendida no toca comisiones', async () => {
    storedStatus('reserved');
    await run(updateAppointment, { status: 'cancelled' });

    expect(release).not.toHaveBeenCalled();
    expect(tx.appointment.update).toHaveBeenCalled();
  });

  it('responde 404 si la cita no existe', async () => {
    storedStatus(null);
    const res = await run(updateAppointment, { status: 'cancelled' });

    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe('DELETE /appointments/:id (cancelar)', () => {
  it('cancelar una cita atendida suelta su comisión', async () => {
    storedStatus('attended');
    const res = await run(deleteAppointment);

    expect(release).toHaveBeenCalledWith(tx, 'apt1');
    expect(tx.appointment.update).toHaveBeenCalledWith({ where: { id: 'apt1' }, data: { status: 'cancelled' } });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('con la comisión aprobada o pagada no se cancela', async () => {
    storedStatus('attended');
    release.mockRejectedValue(new AppError('La comisión de esta cita ya fue aprobada o pagada', 409));
    const res = await run(deleteAppointment);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(tx.appointment.update).not.toHaveBeenCalled();
  });

  it('cancelar una cita no atendida no toca comisiones', async () => {
    storedStatus('reserved');
    await run(deleteAppointment);

    expect(release).not.toHaveBeenCalled();
  });
});

describe('POST /appointments/:id/attend', () => {
  const pkg = (id: string) => ({ id, createdById: 'seller', finalPrice: 400 });

  it('pide una comisión por paquete de la cita, no por sesión, con los paquetes bloqueados antes', async () => {
    storedStatus('in_progress');
    tx.appointment.findUnique.mockResolvedValue({
      id: 'apt1', status: 'in_progress',
      appointmentServices: [
        { serviceInstanceId: 'si-b', serviceInstance: pkg('si-b') },
        { serviceInstanceId: 'si-a', serviceInstance: pkg('si-a') },
        { serviceInstanceId: 'si-b', serviceInstance: pkg('si-b') }, // dos sesiones del mismo paquete
      ],
    });
    tx.appointmentAttendee.count.mockResolvedValue(1);
    const order: string[] = [];
    lock.mockImplementation(async () => { order.push('lock'); });
    ensure.mockImplementation(async (_tx, instance) => { order.push(instance.id); return null; });

    const res = await run(markAsAttended);

    expect(res.status).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledWith(tx, ['si-a', 'si-b']);
    expect(order).toEqual(['lock', 'si-a', 'si-b']);
    expect(ensure).toHaveBeenCalledWith(tx, pkg('si-a'), 'apt1', { replacedInterest: false });
  });

  it('también pide la de quien separó la cita por un servicio de interés que se cambió en cabina', async () => {
    storedStatus('in_progress');
    const sold = { ...pkg('si-a'), saleOrigin: 'upsell' };
    tx.appointment.findUnique.mockResolvedValue({
      id: 'apt1', status: 'in_progress',
      appointmentServices: [{ serviceInstanceId: 'si-a', serviceInstance: sold }],
    });
    tx.appointmentAttendee.count.mockResolvedValue(1);

    await run(markAsAttended);

    expect(ensureInterestCommissions).toHaveBeenCalledWith(tx, 'apt1', [sold], []);
  });

  it('lo vendido en cabina que ocupó el lugar de un servicio de interés se pide como cambio; lo demás, como venta', async () => {
    storedStatus('in_progress');
    const change = { ...pkg('si-a'), saleOrigin: 'upsell', createdAt: new Date('2026-12-02T10:00:00Z') };
    const extra = { ...pkg('si-b'), saleOrigin: 'upsell', createdAt: new Date('2026-12-02T10:05:00Z') };
    tx.appointment.findUnique.mockResolvedValue({
      id: 'apt1', status: 'in_progress',
      appointmentServices: [
        { serviceInstanceId: 'si-b', serviceInstance: extra },
        { serviceInstanceId: 'si-a', serviceInstance: change },
      ],
    });
    tx.appointmentAttendee.count.mockResolvedValue(1);
    const unperformed = [{ id: 'interest-1', commissions: [] }];
    (findUnperformedInterests as jest.Mock).mockResolvedValueOnce(unperformed);

    await run(markAsAttended);

    expect(ensure).toHaveBeenCalledWith(tx, change, 'apt1', { replacedInterest: true });
    expect(ensure).toHaveBeenCalledWith(tx, extra, 'apt1', { replacedInterest: false });
    expect(ensureInterestCommissions).toHaveBeenCalledWith(tx, 'apt1', expect.any(Array), unperformed);
  });

  it('una cita ya atendida no vuelve a pedir comisión', async () => {
    storedStatus('attended');
    tx.appointment.findUnique.mockResolvedValue({ id: 'apt1', status: 'attended', appointmentServices: [] });
    const res = await run(markAsAttended);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(ensure).not.toHaveBeenCalled();
  });
});
