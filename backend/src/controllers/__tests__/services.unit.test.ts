import { Request, Response } from 'express';
import prisma from '../../config/database';
import { createService, getServices, updateService } from '../services.controller';

/**
 * El servicio guarda el precio de una sesión suelta, sin descuento. No tiene
 * comisión: esa es de cada paquete.
 */

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    service: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    servicePackage: { findMany: jest.fn(), updateMany: jest.fn() },
  },
}));

const db = prisma as unknown as {
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  service: { findUnique: jest.Mock; findMany: jest.Mock; create: jest.Mock; update: jest.Mock };
  servicePackage: { findMany: jest.Mock; updateMany: jest.Mock };
};

function response() {
  const res = { status: jest.fn(), json: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
}

const call = async (
  handler: (req: Request, res: Response) => Promise<unknown>,
  params: Record<string, string>,
  body: Record<string, unknown> = {},
) => {
  const res = response();
  await handler({ params, body, query: {}, headers: {} } as unknown as Request, res);
  return res;
};

const OBSOLETE = { commissionType: true, commissionRate: true, commissionFixedAmount: true, commissionNotes: true };

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => Promise<unknown>) => work(db));
  db.$queryRaw.mockResolvedValue([]);
  db.service.findUnique.mockResolvedValue({ id: 'svc1' });
  db.service.create.mockImplementation(async ({ data }) => ({ id: 'svc1', ...data, packages: [] }));
  db.service.update.mockImplementation(async ({ data }) => ({ id: 'svc1', ...data, packages: [] }));
  db.servicePackage.findMany.mockResolvedValue([
    { label: 'Individual', sessions: 1, price: '180.00' },
    { label: 'x3', sessions: 3, price: '400.00' },
  ]);
});

describe('POST /services', () => {
  it('guarda el precio por sesión sin descuento', async () => {
    const res = await call(createService, {}, { name: 'Peel', unitPrice: 180 });

    expect(res.status).toHaveBeenCalledWith(201);
    expect(db.service.create.mock.calls[0][0].data).toEqual({
      name: 'Peel', description: undefined, icon: undefined, isActive: true, unitPrice: 180,
    });
  });

  it('sin precio por sesión no se crea', async () => {
    const res = await call(createService, {}, { name: 'Peel' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: 'El precio por sesión sin descuento es requerido' });
    expect(db.service.create).not.toHaveBeenCalled();
  });

  it('la comisión ya no es del servicio: si llega, no se guarda', async () => {
    await call(createService, {}, { name: 'Peel', unitPrice: 180, commissionType: 'percentage', commissionRate: 0.1, commissionNotes: 'x' });

    const { data } = db.service.create.mock.calls[0][0];
    for (const field of Object.keys(OBSOLETE)) expect(data).not.toHaveProperty(field);
  });
});

describe('PUT /services/:id', () => {
  it('subir el precio por sesión lo copia a sus paquetes vigentes', async () => {
    const res = await call(updateService, { id: 'svc1' }, { unitPrice: 200 });

    expect(res.status).not.toHaveBeenCalled();
    expect(db.servicePackage.updateMany).toHaveBeenCalledWith({
      where: { serviceId: 'svc1', deletedAt: null },
      data: { unitPrice: 200 },
    });
    expect(db.service.update.mock.calls[0][0].data).toMatchObject({ unitPrice: 200 });
    // Con el turno tomado antes de mirar los paquetes.
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.servicePackage.findMany.mock.invocationCallOrder[0]);
  });

  it('bajarlo se rechaza si un paquete quedaría más caro que sus sesiones sueltas', async () => {
    const res = await call(updateService, { id: 'svc1' }, { unitPrice: 120 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/el paquete «Individual» \(S\/ 180\.00\) costaría más que una sesión suelta/);
    expect(db.servicePackage.updateMany).not.toHaveBeenCalled();
    expect(db.service.update).not.toHaveBeenCalled();
  });

  it('activar o renombrar no toca el precio ni los paquetes', async () => {
    await call(updateService, { id: 'svc1' }, { isActive: false, name: 'Peel químico' });

    expect(db.servicePackage.findMany).not.toHaveBeenCalled();
    expect(db.servicePackage.updateMany).not.toHaveBeenCalled();
    expect(db.service.update.mock.calls[0][0].data).toEqual({
      name: 'Peel químico', description: undefined, icon: undefined, isActive: false, unitPrice: undefined,
    });
  });

  it('no se puede dejar el servicio sin precio por sesión', async () => {
    const res = await call(updateService, { id: 'svc1' }, { unitPrice: '' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.service.update).not.toHaveBeenCalled();
  });

  it('responde 404 si el servicio no existe', async () => {
    db.service.findUnique.mockResolvedValue(null);
    const res = await call(updateService, { id: 'nope' }, { unitPrice: 10 });

    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe('GET /services', () => {
  it('no devuelve las columnas de comisión del servicio, que ya no se usan', async () => {
    db.service.findMany.mockResolvedValue([]);
    await call(getServices, {});

    expect(db.service.findMany.mock.calls[0][0].omit).toEqual(OBSOLETE);
  });
});
