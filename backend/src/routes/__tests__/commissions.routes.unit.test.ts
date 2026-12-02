import express from 'express';
import { Server } from 'http';
import { AddressInfo } from 'net';
import prisma from '../../config/database';
import { verifyAccessToken } from '../../utils/jwt';
import commissionsRoutes from '../commissions.routes';

/**
 * A qué operación llega cada ruta de comisiones. Las rutas y el control de
 * acceso son los reales; cada operación sólo responde su nombre.
 *
 * Existe porque el orden importa: «/batch/approve» y «/batch/pay» estaban
 * declaradas después de «/:id/approve» y «/:id/pay», Express las tomaba por una
 * comisión de id "batch" y aprobar o pagar en lote respondía 404.
 */

jest.mock('../../services/employeeDbRoles.service', () => ({
  ensureEmployeeDbRole: jest.fn(async () => null),
}));
jest.mock('../../config/database', () => ({ __esModule: true, default: { user: { findUnique: jest.fn() } } }));
jest.mock('../../utils/jwt', () => ({ verifyAccessToken: jest.fn() }));
jest.mock('../../controllers/commissions.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule'
    ? true
    : (req: express.Request, res: express.Response) => res.json({ handler: key, id: req.params.id ?? null }),
}));

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/commissions', commissionsRoutes);
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/commissions`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))); });

function asRole(role: string) {
  (verifyAccessToken as jest.Mock).mockReturnValue({ id: 'self', roleName: role });
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({
    id: 'self', email: 'staff@example.test', isActive: true, roleId: role, role: { name: role },
  });
}

const call = async (method: string, path: string) => {
  const res = await fetch(base + path, { method, headers: { authorization: 'Bearer test' } });
  return { status: res.status, body: await res.json() };
};

describe('rutas de comisiones', () => {
  it.each([
    ['POST', '/batch/approve', 'batchApprove'],
    ['POST', '/batch/pay', 'batchMarkAsPaid'],
  ])('%s %s llega a la operación en lote, no a la de una comisión', async (method, path, handler) => {
    asRole('admin');
    expect(await call(method, path)).toEqual({ status: 200, body: { handler, id: null } });
  });

  it.each([
    ['GET', '', 'getAllCommissions', null],
    ['GET', '/summary', 'getCommissionsSummaryBySales', null],
    ['GET', '/c1', 'getCommissionById', 'c1'],
    ['POST', '/c1/approve', 'approveCommission', 'c1'],
    ['POST', '/c1/reject', 'rejectCommission', 'c1'],
    ['POST', '/c1/pay', 'markAsPaid', 'c1'],
    ['POST', '/c1/cancel', 'cancelCommission', 'c1'],
  ])('%s %s sigue llegando a su operación', async (method, path, handler, id) => {
    asRole('admin');
    expect(await call(method, path)).toEqual({ status: 200, body: { handler, id } });
  });

  it.each(['/batch/approve', '/batch/pay'])('ventas no puede usar %s', async (path) => {
    asRole('sales');
    const res = await call('POST', path);
    expect(res.status).toBe(403);
    expect(res.body).not.toHaveProperty('handler');
  });
});
