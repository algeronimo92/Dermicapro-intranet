import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { createAppointment, updateAppointment } from '../appointments.controller';

/**
 * Un paquete vendido nunca queda sin la foto del precio por sesión sin
 * descuento. Los paquetes vendidos nacen en dos sitios, los dos al guardar una
 * cita: al crearla (tempPackageId) y al editarla (sessionOperations.newOrders).
 */

const tx = {
  $queryRaw: jest.fn(),
  appointment: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  servicePackage: { findUnique: jest.fn() },
  serviceInstance: { create: jest.fn() },
  session: { create: jest.fn() },
};

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: { $transaction: jest.fn() },
}));
jest.mock('../../services/commission.service', () => ({
  ensurePackageCommission: jest.fn(),
  lockPackageCommissions: jest.fn(),
  releasePackageCommissions: jest.fn(),
}));

// x3 de S/ 400 del catálogo; la sesión suelta cuesta S/ 180.
const catalogPackage = {
  id: 'pkg-x3',
  serviceId: 'svc1',
  sessions: 3,
  price: new Prisma.Decimal('400.00'),
  unitPrice: new Prisma.Decimal('180.00'),
};

function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
}

const run = async (
  handler: (req: Request, res: Response) => Promise<void>,
  body: Record<string, unknown>,
  params: Record<string, string> = {},
) => {
  const res = response();
  await handler({ params, body, user: { id: 'u1', roleName: 'admin' }, headers: {} } as unknown as Request, res);
  return res;
};

const soldPackage = () => tx.serviceInstance.create.mock.calls[0][0].data;

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (prisma.$transaction as jest.Mock).mockImplementation((fn: (client: typeof tx) => unknown) => fn(tx));
  tx.appointment.create.mockResolvedValue({ id: 'apt1' });
  tx.appointment.findUnique.mockResolvedValue({ id: 'apt1', patientId: 'pat1', payments: [] });
  tx.appointment.update.mockResolvedValue({ id: 'apt1' });
  tx.servicePackage.findUnique.mockResolvedValue(catalogPackage);
  tx.serviceInstance.create.mockResolvedValue({ id: 'si1' });
});

describe('POST /appointments: vender un paquete al crear la cita', () => {
  const body = (session: Record<string, unknown> = {}) => ({
    patientId: 'pat1',
    scheduledDate: '2026-12-10T15:00:00.000Z',
    services: [{ servicePackageId: 'pkg-x3', sessionNumber: 1, tempPackageId: 'tmp1', ...session }],
  });

  it('el paquete vendido guarda el precio por sesión del catálogo, tomado en la venta', async () => {
    const res = await run(createAppointment, body());

    expect(res.status).toHaveBeenCalledWith(201);
    expect(soldPackage()).toMatchObject({
      servicePackageId: 'pkg-x3',
      totalSessions: 3,
      unitSessionPrice: catalogPackage.unitPrice,
      unitSessionPriceSource: 'sale',
    });
  });

  it('un precio pactado a mano rebaja el paquete, no la sesión suelta', async () => {
    await run(createAppointment, body({ customPrice: 360 }));

    expect(soldPackage()).toMatchObject({
      finalPrice: 360,
      discount: 40,
      unitSessionPrice: catalogPackage.unitPrice,
      unitSessionPriceSource: 'sale',
    });
  });
});

describe('PUT /appointments/:id: vender un paquete al editar la cita', () => {
  it('el paquete vendido guarda el precio por sesión del catálogo, tomado en la venta', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'reserved' }]);

    const res = await run(updateAppointment, {
      sessionOperations: {
        newOrders: [{ tempPackageId: 'tmp1', servicePackageId: 'pkg-x3', totalSessions: 3 }],
        toCreate: [{ tempPackageId: 'tmp1', sessionNumber: 1 }],
      },
    }, { id: 'apt1' });

    expect(res.status).not.toHaveBeenCalled();
    expect(soldPackage()).toMatchObject({
      patientId: 'pat1',
      servicePackageId: 'pkg-x3',
      unitSessionPrice: catalogPackage.unitPrice,
      unitSessionPriceSource: 'sale',
    });
  });
});
