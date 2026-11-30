import { Request, Response } from 'express';
import prisma from '../../config/database';
import { createPackage, updatePackage } from '../servicePackages.controller';

/**
 * Un paquete del catálogo nunca queda sin precio por sesión sin descuento: el
 * API lo exige al crear y lo mantiene coherente al editar.
 */

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    service: { findUnique: jest.fn() },
    servicePackage: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  },
}));

const db = prisma as unknown as {
  service: { findUnique: jest.Mock };
  servicePackage: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock };
};

function response() {
  const res = { status: jest.fn(), json: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
}

const call = async (
  handler: (req: Request, res: Response) => Promise<unknown>,
  params: Record<string, string>,
  body: Record<string, unknown>,
) => {
  const res = response();
  await handler({ params, body, headers: {} } as unknown as Request, res);
  return res;
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db.service.findUnique.mockResolvedValue({ id: 'svc1' });
  db.servicePackage.create.mockImplementation(async ({ data }) => ({ id: 'pkg1', ...data }));
  db.servicePackage.update.mockImplementation(async ({ data }) => ({ id: 'pkg1', ...data }));
});

describe('POST /services/:serviceId/packages', () => {
  it('guarda el precio por sesión sin descuento del paquete', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, unitPrice: 180, label: 'x3' });

    expect(res.status).toHaveBeenCalledWith(201);
    expect(db.servicePackage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ serviceId: 'svc1', sessions: 3, price: 400, unitPrice: 180, label: 'x3' }),
    });
  });

  it('un paquete de varias sesiones sin precio por sesión no se crea', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: 'El precio por sesión sin descuento es requerido' });
    expect(db.servicePackage.create).not.toHaveBeenCalled();
  });

  it('en un paquete de 1 sesión el precio por sesión es su precio', async () => {
    await call(createPackage, { serviceId: 'svc1' }, { price: 180 });

    expect(db.servicePackage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ sessions: 1, price: 180, unitPrice: 180 }),
    });
  });

  it('un paquete más caro que sus sesiones sueltas no se crea', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, unitPrice: 100 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/no puede costar más que sus 3 sesiones sueltas/);
    expect(db.servicePackage.create).not.toHaveBeenCalled();
  });

  it('sigue exigiendo el precio', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 1 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: 'El precio es requerido' });
  });
});

describe('PUT /services/packages/:id', () => {
  const stored = { id: 'pkg1', sessions: 3, price: '400.00', unitPrice: '180.00' };

  it('cambiar el precio por sesión lo guarda', async () => {
    db.servicePackage.findUnique.mockResolvedValue(stored);
    const res = await call(updatePackage, { id: 'pkg1' }, { unitPrice: 200 });

    expect(res.status).not.toHaveBeenCalled();
    expect(db.servicePackage.update).toHaveBeenCalledWith({
      where: { id: 'pkg1' },
      data: expect.objectContaining({ sessions: 3, price: 400, unitPrice: 200 }),
    });
  });

  it('subir el precio del paquete por encima de sus sesiones sueltas se rechaza', async () => {
    db.servicePackage.findUnique.mockResolvedValue(stored);
    const res = await call(updatePackage, { id: 'pkg1' }, { price: 600 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.servicePackage.update).not.toHaveBeenCalled();
  });

  it('desactivar o renombrar no toca los precios', async () => {
    db.servicePackage.findUnique.mockResolvedValue(stored);
    await call(updatePackage, { id: 'pkg1' }, { isActive: false, label: 'x3 promo' });

    const { data } = db.servicePackage.update.mock.calls[0][0];
    expect(data).toMatchObject({ isActive: false, label: 'x3 promo' });
    expect(data).not.toHaveProperty('price');
    expect(data).not.toHaveProperty('sessions');
    expect(data).not.toHaveProperty('unitPrice');
  });

  it('responde 404 si el paquete no existe', async () => {
    db.servicePackage.findUnique.mockResolvedValue(null);
    const res = await call(updatePackage, { id: 'nope' }, { price: 10 });

    expect(res.status).toHaveBeenCalledWith(404);
  });
});
