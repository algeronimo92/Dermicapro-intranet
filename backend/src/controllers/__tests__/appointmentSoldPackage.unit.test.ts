import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { addAppointmentInterests, removeAppointmentInterests } from '../../services/appointmentInterest.service';
import { createAppointment, updateAppointment } from '../appointments.controller';

/**
 * Un paquete vendido nunca queda sin la foto del precio por sesión sin
 * descuento. Los paquetes vendidos nacen en dos sitios, los dos al guardar una
 * cita: al crearla (tempPackageId) y al editarla (sessionOperations.newOrders).
 */

const tx = {
  $queryRaw: jest.fn(),
  appointment: { create: jest.fn(), findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), update: jest.fn() },
  patient: { findUnique: jest.fn() },
  servicePackage: { findUnique: jest.fn() },
  serviceInstance: { create: jest.fn() },
  session: { create: jest.fn() },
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
  ensureInterestCommissions: jest.fn(),
}));

// x3 de S/ 400 del catálogo; la sesión suelta cuesta S/ 180.
const catalogPackage = {
  id: 'pkg-x3',
  serviceId: 'svc1',
  sessions: 3,
  label: 'x3',
  service: { name: 'Hollywood Peel' },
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
  // La cita la separó quien hace la petición (ver request()).
  tx.appointment.findUniqueOrThrow.mockResolvedValue({ createdById: 'u1' });
  tx.appointment.update.mockResolvedValue({ id: 'apt1' });
  tx.patient.findUnique.mockResolvedValue({ id: 'pat1' });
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

  it('no agenda la sesión 4 de un paquete nuevo de 3, ni dos veces la misma', async () => {
    const over = await run(createAppointment, body({ sessionNumber: 4 }));
    expect(over.status).toHaveBeenCalledWith(400);

    const twice = await run(createAppointment, {
      ...body(),
      services: [
        { servicePackageId: 'pkg-x3', sessionNumber: 1, tempPackageId: 'tmp1' },
        { servicePackageId: 'pkg-x3', sessionNumber: 1, tempPackageId: 'tmp1' },
      ],
    });
    expect(twice.status).toHaveBeenCalledWith(400);
    expect(tx.serviceInstance.create).not.toHaveBeenCalled();
  });

  it('un precio pactado a mano rebaja el paquete, no la sesión suelta', async () => {
    await run(createAppointment, body({ customPrice: 360 }));

    expect(soldPackage()).toMatchObject({
      finalPrice: new Prisma.Decimal(360),
      discount: new Prisma.Decimal(40),
      unitSessionPrice: catalogPackage.unitPrice,
      unitSessionPriceSource: 'sale',
    });
  });

  it('el precio pactado puede superar el de lista (se trabajó más): el descuento queda negativo', async () => {
    await run(createAppointment, body({ customPrice: 900 }));

    expect(soldPackage()).toMatchObject({
      finalPrice: new Prisma.Decimal(900),
      discount: new Prisma.Decimal(400).minus(900),
    });
  });

  it('paciente inexistente: 404 sin crear nada', async () => {
    tx.patient.findUnique.mockResolvedValue(null);
    const res = await run(createAppointment, body());
    expect(res.status).toHaveBeenCalledWith(404);
    expect(tx.appointment.create).not.toHaveBeenCalled();
  });

  it('separación pagada «con saldo»: 400 antes de abrir la transacción', async () => {
    const res = await run(createAppointment, { ...body(), reservationAmount: 40, reservationPaymentMethod: 'account_credit' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('PUT /appointments/:id: vender un paquete al editar la cita', () => {
  it('el paquete vendido guarda el precio por sesión del catálogo, tomado en la venta', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'reserved', patient_id: 'pat1' }]);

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

  it('el tamaño del paquete sale del catálogo, no de lo que diga la petición', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'reserved', patient_id: 'pat1' }]);

    await run(updateAppointment, {
      sessionOperations: {
        newOrders: [{ tempPackageId: 'tmp1', servicePackageId: 'pkg-x3', totalSessions: 10 }],
        toCreate: [{ tempPackageId: 'tmp1', sessionNumber: 1 }],
      },
    }, { id: 'apt1' });

    expect(soldPackage().totalSessions).toBe(3);
  });

  it('no vende un paquete que no trae ninguna sesión para la cita', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'reserved', patient_id: 'pat1' }]);

    const res = await run(updateAppointment, {
      sessionOperations: { newOrders: [{ tempPackageId: 'tmp1', servicePackageId: 'pkg-x3' }] },
    }, { id: 'apt1' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(tx.serviceInstance.create).not.toHaveBeenCalled();
  });

  it('no agenda la sesión 4 de un paquete nuevo de 3', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'reserved', patient_id: 'pat1' }]);

    const res = await run(updateAppointment, {
      sessionOperations: {
        newOrders: [{ tempPackageId: 'tmp1', servicePackageId: 'pkg-x3' }],
        toCreate: [{ tempPackageId: 'tmp1', sessionNumber: 4 }],
      },
    }, { id: 'apt1' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: '«Hollywood Peel x3» es de 3 sesiones: no se puede agendar la sesión 4',
    });
    expect(tx.serviceInstance.create).not.toHaveBeenCalled();
  });
});

/**
 * Servicio de interés y venta en cabina: lo que se separa queda anotado como
 * el motivo de la cita; lo que agrega el personal de cabina a una cita ajena es
 * una venta en cabina (sin comisión automática) y no cambia ese motivo.
 */
describe('servicio de interés y venta en cabina', () => {
  const addInterests = addAppointmentInterests as jest.Mock;
  const removeInterests = removeAppointmentInterests as jest.Mock;
  const sellWhileEditing = {
    sessionOperations: {
      newOrders: [{ tempPackageId: 'tmp1', servicePackageId: 'pkg-x3', totalSessions: 3 }],
      toCreate: [{ tempPackageId: 'tmp1', sessionNumber: 1 }],
    },
  };

  it('al separar la cita, sus tratamientos quedan como servicio de interés', async () => {
    await run(createAppointment, {
      patientId: 'pat1',
      scheduledDate: '2026-12-10T15:00:00.000Z',
      services: [{ servicePackageId: 'pkg-x3', sessionNumber: 1, tempPackageId: 'tmp1' }],
    });

    expect(addInterests).toHaveBeenCalledWith(tx, 'apt1', ['si1']);
    // Lo vendió quien separa: venta normal, con su comisión automática.
    expect(soldPackage().saleOrigin).toBeUndefined();
  });

  it('quien separó la cita agrega un tratamiento: es parte de lo que separó', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'in_progress', patient_id: 'pat1' }]);

    await run(updateAppointment, sellWhileEditing, { id: 'apt1' });

    expect(soldPackage().saleOrigin).toBe('booking');
    expect(addInterests).toHaveBeenCalledWith(tx, 'apt1', ['si1']);
  });

  it('administración corrige una cita ajena mientras sigue agendada', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'reserved', patient_id: 'pat1' }]);
    tx.appointment.findUniqueOrThrow.mockResolvedValue({ createdById: 'vendedora' });

    await run(updateAppointment, sellWhileEditing, { id: 'apt1' });

    expect(soldPackage().saleOrigin).toBe('booking');
    expect(addInterests).toHaveBeenCalled();
  });

  it('con el paciente ya en atención, lo que se agrega a una cita ajena es venta en cabina', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'in_progress', patient_id: 'pat1' }]);
    tx.appointment.findUniqueOrThrow.mockResolvedValue({ createdById: 'vendedora' });

    await run(updateAppointment, sellWhileEditing, { id: 'apt1' });

    expect(soldPackage().saleOrigin).toBe('upsell');
    // El motivo por el que vino el paciente no se toca.
    expect(addInterests).not.toHaveBeenCalled();
    expect(removeInterests).not.toHaveBeenCalled();
  });
});
