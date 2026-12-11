import express from 'express';
import { Server } from 'http';
import { AddressInfo } from 'net';
import prisma from '../../config/database';
import { verifyAccessToken } from '../../utils/jwt';
import usersRoutes from '../users.routes';
import appointmentsRoutes from '../appointments.routes';
import servicesRoutes from '../services.routes';
import commissionsRoutes from '../commissions.routes';
import analyticsRoutes from '../analytics.routes';
import paymentsRoutes from '../payments.routes';
import patientsRoutes from '../patients.routes';
import rolesRoutes from '../roles.routes';
import settingsRoutes from '../settings.routes';
import serviceInstancesRoutes from '../serviceInstances.routes';
import balanceWithdrawalsRoutes from '../balanceWithdrawals.routes';
import debtsRoutes from '../debts.routes';
import leadsRoutes from '../leads.routes';

// El rol de PostgreSQL de cada empleado se prueba aparte; aquí sólo importa la
// autorización de la API.
jest.mock('../../services/employeeDbRoles.service', () => ({
  ensureEmployeeDbRole: jest.fn(async () => null),
}));
jest.mock('../../config/database', () => ({ __esModule: true, default: { user: { findUnique: jest.fn() }, appointment: { findUnique: jest.fn() } } }));
jest.mock('../../utils/jwt', () => ({ verifyAccessToken: jest.fn() }));
jest.mock('../../middlewares/rateLimiter', () => ({ uploadLimiter: (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('../../middlewares/upload', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { upload: { single: () => pass, array: () => pass }, receiptUpload: { array: () => pass }, processUpload: pass };
});

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/users.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/services.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/servicePackages.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/commissions.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/analytics.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/payments.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/patients.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/roles.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

// Sustituye solo la operación final; las rutas y los controles de acceso son reales.
jest.mock('../../controllers/settings.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

jest.mock('../../controllers/balanceWithdrawals.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

jest.mock('../../controllers/serviceInstances.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

jest.mock('../../controllers/debts.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

jest.mock('../../controllers/leads.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

jest.mock('../../controllers/appointments.controller', () => new Proxy({}, {
  get: (_target, key) => key === '__esModule' ? true : (_req: unknown, res: express.Response) => res.json({ executed: true }),
}));

let server: Server;
let base: string;
const findUser = prisma.user.findUnique as jest.Mock;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  for (const [name, routes] of Object.entries({ appointments: appointmentsRoutes, users: usersRoutes, services: servicesRoutes, commissions: commissionsRoutes,
    analytics: analyticsRoutes, payments: paymentsRoutes, patients: patientsRoutes, roles: rolesRoutes, settings: settingsRoutes,
    'service-instances': serviceInstancesRoutes, 'balance-withdrawals': balanceWithdrawalsRoutes, debts: debtsRoutes, leads: leadsRoutes })) {
    app.use(`/api/${name}`, routes);
  }
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
beforeEach(() => {
  jest.clearAllMocks();
  // Un token viejo de admin no debe prevalecer sobre el rol actual.
  (verifyAccessToken as jest.Mock).mockReturnValue({ id: 'self', roleName: 'admin' });
});
function asRole(role: string | null) {
  findUser.mockResolvedValue({ id: 'self', email: 'staff@example.test', isActive: true, roleId: role, role: role ? { name: role } : null });
}
async function call(method: string, path: string, authenticated = true) {
  return fetch(base + '/api' + path, { method, headers: authenticated ? { authorization: 'Bearer test' } : {} });
}
const adminActions = [
  ['GET', '/users'], ['GET', '/users/other'], ['GET', '/users/other/stats'],
  ['POST', '/users'], ['PUT', '/users/self'], ['POST', '/users/other/deactivate'], ['POST', '/users/other/activate'],
  ['GET', '/roles'], ['POST', '/services'], ['PUT', '/services/service'], ['DELETE', '/services/service'],
  ['POST', '/services/service/restore'], ['POST', '/services/service/packages'],
  ['PUT', '/services/packages/package'], ['DELETE', '/services/packages/package'], ['POST', '/services/packages/package/restore'],
  ['GET', '/commissions/summary'], ['POST', '/commissions/commission/approve'], ['POST', '/commissions/commission/reject'],
  ['POST', '/commissions/commission/pay'], ['POST', '/commissions/commission/cancel'],
  ['POST', '/commissions/batch/approve'], ['POST', '/commissions/batch/pay'],
  ['GET', '/analytics/financial'], ['GET', '/analytics/executive'], ['GET', '/analytics/operations'],
  ['GET', '/analytics/sales'], ['GET', '/analytics/customers'], ['GET', '/analytics/services'],
  ['GET', '/payments'], ['PUT', '/payments/payment'], ['POST', '/payments/payment/void'],
  ['POST', '/payments/payment/correct'], // corregir un pago es anularlo y registrar otro
  ['DELETE', '/appointments/appointment'], ['DELETE', '/patients/patient'], ['PATCH', '/settings'],
  // Deshacer una conclusión descuenta saldo y devuelve el precio: sólo administración.
  ['POST', '/service-instances/package/conclude/revert/preview'], ['POST', '/service-instances/package/conclude/revert'],
  // Anular un retiro de saldo reintegra el dinero: sólo administración.
  ['POST', '/balance-withdrawals/withdrawal/void'],
  // La lista de retiros de toda la clínica, igual que la de pagos.
  ['GET', '/balance-withdrawals'],
  // Deudas pendientes de toda la clínica: sólo administración.
  ['GET', '/debts'], ['GET', '/debts/export'],
  // Leads (datos de contacto de toda la clínica): sólo administración.
  ['GET', '/leads'], ['GET', '/leads/export'], ['GET', '/leads/export/pdf'], ['GET', '/leads/tiers'], ['PUT', '/leads/tiers'],
];
describe.each(['sales', 'medical_staff', 'assistant', 'accountant'])('peticiones directas como %s', role => {
  it.each(adminActions)('deniega %s %s', async (method, path) => {
    asRole(role);
    const res = await call(method, path);
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty('executed');
  });
});
it.each(adminActions)('permite al administrador %s %s', async (method, path) => {
  asRole('admin');
  const res = await call(method, path);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ executed: true });
});
it.each(['sales', 'medical_staff', 'assistant'])('conserva directorio y foto propia de %s', async role => {
  asRole(role);
  expect((await call('GET', '/users/staff')).status).toBe(200);
  expect((await call('POST', '/users/self/photo')).status).toBe(200);
  expect((await call('POST', '/users/other/photo')).status).toBe(403);
  expect((await call('GET', '/services')).status).toBe(200);
});
it.each(['sales', 'medical_staff', 'assistant'])('%s puede concluir un tratamiento (el monto lo calcula el servidor)', async role => {
  asRole(role);
  expect((await call('POST', '/service-instances/package/conclude/preview')).status).toBe(200);
  expect((await call('POST', '/service-instances/package/conclude')).status).toBe(200);
  expect((await call('GET', '/service-instances/package/change-package/options')).status).toBe(200);
  expect((await call('POST', '/service-instances/package/change-package/preview')).status).toBe(200);
  expect((await call('POST', '/service-instances/package/change-package')).status).toBe(200);
});
it('el personal médico registra retiros de saldo (decisión de la dueña)', async () => {
  asRole('medical_staff');
  expect((await call('POST', '/patients/patient/balance-withdrawals')).status).toBe(200);
});
it.each(['sales', 'assistant', 'accountant', 'inventory'])('%s no puede registrar retiros de saldo', async role => {
  asRole(role);
  const res = await call('POST', '/patients/patient/balance-withdrawals');
  expect(res.status).toBe(403);
  expect(await res.json()).not.toHaveProperty('executed');
});
it.each(['admin', 'medical_staff', 'sales'])('%s puede reagendar una cita (los mismos que la cancelan)', async role => {
  asRole(role);
  const res = await call('POST', '/appointments/appointment/reschedule');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ executed: true });
});
it.each(['assistant', 'accountant', 'inventory'])('%s no puede reagendar una cita', async role => {
  asRole(role);
  const res = await call('POST', '/appointments/appointment/reschedule');
  expect(res.status).toBe(403);
  expect(await res.json()).not.toHaveProperty('executed');
});
it.each(['accountant', 'inventory'])('%s no puede concluir tratamientos', async role => {
  asRole(role);
  expect((await call('POST', '/service-instances/package/conclude/preview')).status).toBe(403);
  expect((await call('POST', '/service-instances/package/conclude')).status).toBe(403);
  expect((await call('POST', '/service-instances/package/change-package')).status).toBe(403);
});
it('las rutas viejas de concluir y reabrir, sin control de rol, ya no existen', async () => {
  asRole('sales');
  expect((await call('PATCH', '/patients/patient/orders/package/conclude')).status).toBe(404);
  expect((await call('PATCH', '/patients/patient/orders/package/reopen')).status).toBe(404);
});
it.each([null, 'unknown'])('rechaza cuentas sin rol válido: %s', async role => {
  asRole(role);
  expect((await call('GET', '/users/staff')).status).toBe(403);
});
it('rechaza peticiones sin token', async () => {
  expect((await call('PUT', '/users/self', false)).status).toBe(401);
});
it('rechaza tokens del portal de pacientes', async () => {
  (verifyAccessToken as jest.Mock).mockReturnValue({ id: 'self', type: 'patient' });
  expect((await call('GET', '/users/staff')).status).toBe(401);
});

it.each([
  ['POST', '/appointments/appointment/upload-receipt', 'reserved', 'medical_staff'],
  ['POST', '/appointments/appointment/attendees', 'attended', 'medical_staff'],
  ['DELETE', '/appointments/appointment/attendees/user', 'attended', 'assistant'],
  ['POST', '/appointments/appointment/add-photos', 'cancelled', 'sales'],
  ['DELETE', '/appointments/appointment/photos', 'no_show', 'admin'],
  ['POST', '/appointments/appointment/attend', 'cancelled', 'assistant'],
])('protege %s %s según estado y rol', async (method, path, status, role) => {
  asRole(role);
  (prisma.appointment.findUnique as jest.Mock).mockResolvedValue({ status });
  expect((await call(method, path)).status).toBe(403);
});
