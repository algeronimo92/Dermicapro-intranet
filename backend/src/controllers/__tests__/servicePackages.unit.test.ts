import { Request, Response } from 'express';
import prisma from '../../config/database';
import { createPackage, restorePackage, updatePackage } from '../servicePackages.controller';

/**
 * Un paquete del catálogo se guarda con su precio y su propia comisión. El
 * precio de una sesión suelta no es suyo: es el de su servicio, y el paquete
 * sólo lleva la copia.
 */

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    service: { findUnique: jest.fn() },
    servicePackage: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  },
}));

const db = prisma as unknown as {
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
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
  body: Record<string, unknown> = {},
) => {
  const res = response();
  await handler({ params, body, headers: {} } as unknown as Request, res);
  return res;
};

const TEN_PERCENT = { commissionType: 'percentage', commissionRate: 0.1 };

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db.$transaction.mockImplementation(async (work: (tx: typeof db) => Promise<unknown>) => work(db));
  db.$queryRaw.mockResolvedValue([]);
  // La sesión suelta del servicio cuesta S/ 180.
  db.service.findUnique.mockResolvedValue({ unitPrice: '180.00' });
  db.servicePackage.create.mockImplementation(async ({ data }) => ({ id: 'pkg1', ...data }));
  db.servicePackage.update.mockImplementation(async ({ data }) => ({ id: 'pkg1', ...data }));
});

describe('POST /services/:serviceId/packages', () => {
  it('guarda precio y comisión propios, con la copia del precio por sesión del servicio', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, label: 'x3', ...TEN_PERCENT });

    expect(res.status).toHaveBeenCalledWith(201);
    expect(db.servicePackage.create).toHaveBeenCalledWith({
      data: {
        serviceId: 'svc1', sessions: 3, price: 400, unitPrice: 180, label: 'x3', isActive: true,
        commissionType: 'percentage', commissionRate: 0.1, commissionFixedAmount: null,
      },
    });
  });

  it('toma el turno del servicio antes de leer su precio por sesión', async () => {
    await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, ...TEN_PERCENT });

    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.service.findUnique.mock.invocationCallOrder[0]);
  });

  it('el precio por sesión que venga en la petición se ignora: es del servicio', async () => {
    await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, unitPrice: 999, ...TEN_PERCENT });

    expect(db.servicePackage.create.mock.calls[0][0].data.unitPrice).toBe(180);
  });

  it('cada paquete puede tener una comisión distinta (x1 fija de S/ 8, x3 fija de S/ 18)', async () => {
    await call(createPackage, { serviceId: 'svc1' }, { sessions: 1, price: 180, commissionType: 'fixed', commissionFixedAmount: 8 });
    await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, commissionType: 'fixed', commissionFixedAmount: 18 });

    expect(db.servicePackage.create.mock.calls.map(([{ data }]) => [data.sessions, data.commissionFixedAmount]))
      .toEqual([[1, 8], [3, 18]]);
  });

  it('sin comisión no se crea: ya no se hereda la del servicio', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: 'Indique la comisión del paquete: porcentaje o monto fijo' });
    expect(db.servicePackage.create).not.toHaveBeenCalled();
  });

  it('un paquete más caro que sus sesiones sueltas no se crea', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 600, ...TEN_PERCENT });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/no puede costar más que sus 3 sesiones sueltas \(3 × S\/ 180\.00 = S\/ 540\.00\)/);
    expect(db.servicePackage.create).not.toHaveBeenCalled();
  });

  it('un servicio sin precio por sesión no admite paquetes', async () => {
    db.service.findUnique.mockResolvedValue({ unitPrice: null });
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 3, price: 400, ...TEN_PERCENT });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/El servicio todavía no tiene precio por sesión sin descuento/);
    expect(db.servicePackage.create).not.toHaveBeenCalled();
  });

  it('sigue exigiendo el precio', async () => {
    const res = await call(createPackage, { serviceId: 'svc1' }, { sessions: 1, ...TEN_PERCENT });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: 'El precio es requerido' });
  });

  it('responde 404 si el servicio no existe', async () => {
    db.service.findUnique.mockResolvedValue(null);
    const res = await call(createPackage, { serviceId: 'nope' }, { sessions: 1, price: 10, ...TEN_PERCENT });

    expect(res.status).toHaveBeenCalledWith(404);
    expect(db.servicePackage.create).not.toHaveBeenCalled();
  });
});

describe('PUT /services/packages/:id', () => {
  const stored = { id: 'pkg1', serviceId: 'svc1', sessions: 3, price: '400.00', unitPrice: '180.00' };

  beforeEach(() => db.servicePackage.findUnique.mockResolvedValue(stored));

  it('cambiar el precio lo revisa contra el precio por sesión del servicio', async () => {
    const res = await call(updatePackage, { id: 'pkg1' }, { price: 450 });

    expect(res.status).not.toHaveBeenCalled();
    expect(db.servicePackage.update).toHaveBeenCalledWith({
      where: { id: 'pkg1' },
      data: expect.objectContaining({ sessions: 3, price: 450, unitPrice: 180 }),
    });
  });

  it('subir el precio del paquete por encima de sus sesiones sueltas se rechaza', async () => {
    const res = await call(updatePackage, { id: 'pkg1' }, { price: 600 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.servicePackage.update).not.toHaveBeenCalled();
  });

  it('cambiar la comisión la guarda completa', async () => {
    await call(updatePackage, { id: 'pkg1' }, { commissionType: 'fixed', commissionFixedAmount: 18 });

    expect(db.servicePackage.update.mock.calls[0][0].data).toMatchObject({
      commissionType: 'fixed', commissionRate: null, commissionFixedAmount: 18,
    });
  });

  it('quitarle la comisión para «heredar» ya no existe', async () => {
    const res = await call(updatePackage, { id: 'pkg1' }, { commissionType: null, commissionRate: null, commissionFixedAmount: null });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.servicePackage.update).not.toHaveBeenCalled();
  });

  it('desactivar o renombrar no toca los precios ni la comisión', async () => {
    await call(updatePackage, { id: 'pkg1' }, { isActive: false, label: 'x3 promo' });

    const { data } = db.servicePackage.update.mock.calls[0][0];
    expect(data).toMatchObject({ isActive: false, label: 'x3 promo' });
    for (const field of ['price', 'sessions', 'unitPrice', 'commissionType', 'commissionRate', 'commissionFixedAmount']) {
      expect(data).not.toHaveProperty(field);
    }
    expect(db.service.findUnique).not.toHaveBeenCalled();
  });

  it('responde 404 si el paquete no existe', async () => {
    db.servicePackage.findUnique.mockResolvedValue(null);
    const res = await call(updatePackage, { id: 'nope' }, { price: 10 });

    expect(res.status).toHaveBeenCalledWith(404);
    expect(db.servicePackage.update).not.toHaveBeenCalled();
  });
});

describe('POST /services/packages/:id/restore', () => {
  const deleted = { id: 'pkg1', serviceId: 'svc1', sessions: 3, price: '400.00', unitPrice: '150.00', deletedAt: new Date() };

  it('vuelve con el precio por sesión que el servicio tiene hoy', async () => {
    db.servicePackage.findUnique.mockResolvedValue(deleted);
    await call(restorePackage, { id: 'pkg1' });

    expect(db.servicePackage.update).toHaveBeenCalledWith({
      where: { id: 'pkg1' },
      data: { sessions: 3, price: 400, unitPrice: 180, deletedAt: null },
    });
  });

  it('no vuelve si hoy costaría más que sus sesiones sueltas', async () => {
    db.servicePackage.findUnique.mockResolvedValue(deleted);
    db.service.findUnique.mockResolvedValue({ unitPrice: '100.00' });
    const res = await call(restorePackage, { id: 'pkg1' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/no puede costar más que sus 3 sesiones sueltas/);
    expect(db.servicePackage.update).not.toHaveBeenCalled();
  });

  it('un paquete que no está eliminado no se restaura', async () => {
    db.servicePackage.findUnique.mockResolvedValue({ ...deleted, deletedAt: null });
    const res = await call(restorePackage, { id: 'pkg1' });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.servicePackage.update).not.toHaveBeenCalled();
  });
});
