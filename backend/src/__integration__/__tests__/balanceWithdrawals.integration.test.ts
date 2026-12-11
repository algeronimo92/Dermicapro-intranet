import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppError } from '../../middlewares/errorHandler';
import {
  createBalanceWithdrawal,
  listBalanceWithdrawals,
  parseWithdrawalListFilters,
  voidBalanceWithdrawal,
  WithdrawalMethod,
} from '../../services/balanceWithdrawal.service';
import { CashBoxMetricsService } from '../../services/dashboard/cashBox.metrics';
import { getBalanceMovements } from '../../services/patientBalanceHistory.service';

/**
 * Retiro de saldo a favor contra PostgreSQL real: el saldo nunca queda en
 * negativo, un doble envío no saca dinero dos veces y anular reintegra una sola
 * vez.
 *
 * Necesitan DATABASE_URL de una base migrada. Los datos de apoyo se crean con
 * ids al azar y se borran al final. Sin conexión se saltan y lo dicen; en CI
 * (variable CI) fallan.
 */

let prisma: PrismaClient | null = null;
let skipReason: string | null = null;

jest.mock('../../config/database', () => ({
  __esModule: true,
  // Se resuelve en cada uso: el cliente se crea en beforeAll.
  default: new Proxy({}, { get: (_target, property) => (prisma as unknown as Record<string | symbol, unknown>)[property] }),
}));

async function connect(): Promise<PrismaClient | null> {
  const url = process.env.DATABASE_URL;
  const fail = (reason: string) => {
    if (process.env.CI) throw new Error(`Prueba de integración sin base en CI: ${reason}`);
    skipReason = reason;
    return null;
  };
  if (!url) return fail('no hay DATABASE_URL');
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, connectionTimeoutMillis: 3000 }) });
  try {
    await client.$queryRaw`SELECT 1`;
  } catch (error) {
    await client.$disconnect().catch(() => undefined);
    return fail(`no se pudo conectar (${(error as Error).message})`);
  }
  return client;
}

const dbIt = (name: string, fn: (db: PrismaClient) => Promise<void>, timeout = 20_000) =>
  it(name, async () => {
    if (!prisma) {
      console.warn(`[integración] SALTADA «${name}»: ${skipReason}`);
      return;
    }
    await fn(prisma);
  }, timeout);

const doctorId = randomUUID();
const adminId = randomUUID();
const patientIds: string[] = [];

async function patientWith(db: PrismaClient, balance: number): Promise<string> {
  const id = randomUUID();
  await db.patient.create({
    data: {
      id, firstName: 'Paciente', lastName: 'Retira', sex: 'F', accountBalance: balance,
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: doctorId,
    },
  });
  patientIds.push(id);
  return id;
}

const requestId = () => `req-${randomUUID()}`;

const withdraw = (
  patientId: string,
  amount: number,
  overrides: { method?: WithdrawalMethod; clientRequestId?: string; by?: string } = {},
) =>
  createBalanceWithdrawal(overrides.by ?? doctorId, patientId, {
    amount: new Prisma.Decimal(amount),
    method: overrides.method ?? 'yape',
    note: 'Entregado a la paciente en recepción',
    clientRequestId: overrides.clientRequestId ?? requestId(),
  });

async function rejection(run: () => Promise<unknown>): Promise<{ status: number; message: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { status: error.statusCode, message: error.message };
  }
}

const balanceOf = async (db: PrismaClient, patientId: string) =>
  (await db.patient.findUniqueOrThrow({ where: { id: patientId } })).accountBalance.toNumber();

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  await prisma.user.createMany({
    data: [
      { id: doctorId, email: `${doctorId}@integracion.test`, passwordHash: 'x', firstName: 'Diego', lastName: 'Médico' },
      { id: adminId, email: `${adminId}@integracion.test`, passwordHash: 'x', firstName: 'Ana', lastName: 'Admin' },
    ],
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  await prisma.balanceWithdrawal.deleteMany({ where: { patientId: { in: patientIds } } });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.user.deleteMany({ where: { id: { in: [doctorId, adminId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('registrar un retiro', () => {
  dbIt('descuenta el saldo y guarda quién, cuánto, cómo y el saldo que quedó', async (db) => {
    const patientId = await patientWith(db, 40);
    const result = await withdraw(patientId, 40);
    expect(result).toMatchObject({ amount: 40, method: 'yape', accountBalance: 0, voided: false, replayed: false });
    expect(await balanceOf(db, patientId)).toBe(0);

    const saved = await db.balanceWithdrawal.findUniqueOrThrow({ where: { id: result.id } });
    expect(saved).toMatchObject({ patientId, method: 'yape', note: 'Entregado a la paciente en recepción', createdById: doctorId, voidedAt: null });
    expect([saved.amount.toNumber(), saved.balanceAfter.toNumber()]).toEqual([40, 0]);
  });

  dbIt('se puede retirar una parte', async (db) => {
    const patientId = await patientWith(db, 100);
    expect((await withdraw(patientId, 30.5, { method: 'cash' })).accountBalance).toBe(69.5);
    expect(await balanceOf(db, patientId)).toBe(69.5);
  });

  dbIt('más que el saldo → 409 y no se guarda nada', async (db) => {
    const patientId = await patientWith(db, 40);
    expect(await rejection(() => withdraw(patientId, 40.01))).toEqual({ status: 409, message: 'El saldo disponible es S/ 40.00' });
    expect(await balanceOf(db, patientId)).toBe(40);
    expect(await db.balanceWithdrawal.count({ where: { patientId } })).toBe(0);
  });

  dbIt('un paciente que no existe → 404', async () => {
    expect((await rejection(() => withdraw(randomUUID(), 10)))?.status).toBe(404);
  });

  dbIt('la base no admite un retiro «con saldo» ni con tarjeta', async (db) => {
    const patientId = await patientWith(db, 40);
    for (const method of ['account_credit', 'card'] as const) {
      await expect(db.balanceWithdrawal.create({
        data: { patientId, amount: 10, method, balanceAfter: 30, note: 'x', createdById: doctorId, clientRequestId: requestId() },
      })).rejects.toThrow();
    }
  });
});

describe('reintentos y retiros simultáneos', () => {
  dbIt('un doble clic (mismo identificador) no saca dinero dos veces', async (db) => {
    const patientId = await patientWith(db, 100);
    const clientRequestId = requestId();
    const first = await withdraw(patientId, 40, { clientRequestId });
    const retry = await withdraw(patientId, 40, { clientRequestId });
    expect(retry).toEqual({ ...first, replayed: true });
    expect(await balanceOf(db, patientId)).toBe(60);
    expect(await db.balanceWithdrawal.count({ where: { patientId } })).toBe(1);
  });

  dbIt('el mismo identificador con otro monto no es un reintento', async (db) => {
    const patientId = await patientWith(db, 100);
    const clientRequestId = requestId();
    await withdraw(patientId, 40, { clientRequestId });
    expect(await rejection(() => withdraw(patientId, 50, { clientRequestId }))).toEqual({
      status: 409, message: 'Esta operación ya se registró con otros datos: recargue la página',
    });
    expect(await balanceOf(db, patientId)).toBe(60);
  });

  dbIt('dos envíos idénticos a la vez: un solo retiro', async (db) => {
    const patientId = await patientWith(db, 100);
    const clientRequestId = requestId();
    const results = await Promise.all([withdraw(patientId, 40, { clientRequestId }), withdraw(patientId, 40, { clientRequestId })]);
    expect(results.map((r) => r.id)[0]).toBe(results[1].id);
    expect(await balanceOf(db, patientId)).toBe(60);
    expect(await db.balanceWithdrawal.count({ where: { patientId } })).toBe(1);
  });

  dbIt('dos personas retiran a la vez más de lo que hay: entra una sola y el saldo no queda negativo', async (db) => {
    for (let round = 0; round < 3; round += 1) {
      const patientId = await patientWith(db, 50);
      const results = await Promise.allSettled([withdraw(patientId, 40), withdraw(patientId, 40, { by: adminId })]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ statusCode: 409, message: 'El saldo disponible es S/ 10.00' });
      expect(await balanceOf(db, patientId)).toBe(10);
    }
  }, 40_000);
});

describe('anular un retiro', () => {
  dbIt('el dinero vuelve al saldo y queda quién lo anuló y por qué', async (db) => {
    const patientId = await patientWith(db, 40);
    const { id } = await withdraw(patientId, 40);
    const result = await voidBalanceWithdrawal(adminId, id, '  Monto mal digitado  ');
    expect(result).toMatchObject({ id, voided: true, accountBalance: 40 });
    expect(await balanceOf(db, patientId)).toBe(40);
    const saved = await db.balanceWithdrawal.findUniqueOrThrow({ where: { id } });
    expect(saved).toMatchObject({ voidedById: adminId, voidReason: 'Monto mal digitado' });
    expect(saved.voidedAt).not.toBeNull();
    expect(saved.voidBalanceAfter?.toNumber()).toBe(40);
  });

  dbIt('no se anula dos veces ni sin motivo', async (db) => {
    const patientId = await patientWith(db, 40);
    const { id } = await withdraw(patientId, 40);
    expect(await rejection(() => voidBalanceWithdrawal(adminId, id, '   '))).toEqual({ status: 400, message: 'Indique por qué se anula el retiro' });
    await voidBalanceWithdrawal(adminId, id, 'Error');
    expect(await rejection(() => voidBalanceWithdrawal(adminId, id, 'Error'))).toEqual({ status: 409, message: 'Este retiro ya fue anulado' });
    expect(await balanceOf(db, patientId)).toBe(40);
    expect((await rejection(() => voidBalanceWithdrawal(adminId, randomUUID(), 'x')))?.status).toBe(404);
  });

  dbIt('dos anulaciones a la vez reintegran una sola vez', async (db) => {
    const patientId = await patientWith(db, 40);
    const { id } = await withdraw(patientId, 40);
    const results = await Promise.allSettled([voidBalanceWithdrawal(adminId, id, 'Error'), voidBalanceWithdrawal(adminId, id, 'Error')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await balanceOf(db, patientId)).toBe(40);
  });
});

describe('dónde se ve', () => {
  dbIt('en los movimientos del saldo: la salida y, si se anuló, su entrada', async (db) => {
    const patientId = await patientWith(db, 100);
    const kept = await withdraw(patientId, 30, { method: 'cash' });
    const mistaken = await withdraw(patientId, 20);
    await voidBalanceWithdrawal(adminId, mistaken.id, 'Monto equivocado');

    const movements = await getBalanceMovements(db, patientId);
    expect(movements.map((m) => [m.kind, m.direction, m.amount, m.voided]).sort()).toEqual([
      ['withdrawal', 'out', 20, true],
      ['withdrawal', 'out', 30, false],
      ['withdrawal_void', 'in', 20, true],
    ]);
    expect(movements.find((m) => m.withdrawalId === kept.id)).toMatchObject({
      label: 'Dinero devuelto al paciente (Efectivo)', balanceAfter: 70,
      createdBy: expect.objectContaining({ firstName: 'Diego' }),
    });
    expect(await balanceOf(db, patientId)).toBe(70);
  });

  dbIt('en la caja de hoy: suma como retiro, con su autor; anulado no suma', async (db) => {
    const patientId = await patientWith(db, 500);
    const before = await new CashBoxMetricsService(db).getToday();
    const kept = await withdraw(patientId, 120, { method: 'cash' });
    const mistaken = await withdraw(patientId, 80, { method: 'plin' });
    await voidBalanceWithdrawal(adminId, mistaken.id, 'Error');

    const after = await new CashBoxMetricsService(db).getToday();
    expect(Math.round((after.withdrawn - before.withdrawn) * 100)).toBe(12000);
    expect(Math.round((before.net - after.net) * 100)).toBe(12000);
    expect(after.withdrawals.find((w) => w.id === kept.id)).toMatchObject({
      amount: 120, method: 'cash', voided: false, patientName: 'Paciente Retira', createdByName: 'Diego Médico',
    });
    expect(after.withdrawals.find((w) => w.id === mistaken.id)).toMatchObject({ voided: true });
  });
});

describe('la lista de retiros de toda la clínica (Pagos)', () => {
  const dniOf = async (db: PrismaClient, patientId: string) =>
    (await db.patient.findUniqueOrThrow({ where: { id: patientId } })).dni;
  const list = (query: Record<string, string>) => listBalanceWithdrawals(parseWithdrawalListFilters(query));

  dbIt('del más reciente al más antiguo, con paciente, autor y saldo que quedó; los anulados no salen', async (db) => {
    const patientId = await patientWith(db, 300);
    const first = await withdraw(patientId, 100, { method: 'cash' });
    const second = await withdraw(patientId, 50, { method: 'yape' });
    const mistaken = await withdraw(patientId, 30, { method: 'plin' });
    await voidBalanceWithdrawal(adminId, mistaken.id, 'Monto mal digitado');

    const result = await list({ search: await dniOf(db, patientId) });
    expect(result.data.map((w) => w.id)).toEqual([second.id, first.id]);
    expect(result.data[1]).toMatchObject({
      amount: 100, method: 'cash', note: 'Entregado a la paciente en recepción', balanceAfter: 200, voided: false,
      patient: { id: patientId, firstName: 'Paciente', lastName: 'Retira' },
      createdBy: { id: doctorId, firstName: 'Diego', lastName: 'Médico' },
      voidedBy: null, voidReason: null,
    });
    expect(result.pagination).toEqual({ page: 1, limit: 15, total: 2, totalPages: 1 });
    // Los totales son de todo lo filtrado: lo vigente suma, lo anulado sólo se cuenta.
    expect(result.totals).toEqual({ activeCount: 2, activeAmount: 150, voidedCount: 1 });
  });

  dbIt('con «ver anulados» salen también, con quién los anuló y por qué, sin sumar', async (db) => {
    const patientId = await patientWith(db, 300);
    const kept = await withdraw(patientId, 100);
    const mistaken = await withdraw(patientId, 30);
    await voidBalanceWithdrawal(adminId, mistaken.id, 'Monto mal digitado');

    const result = await list({ search: await dniOf(db, patientId), includeVoided: 'true' });
    expect(result.data.map((w) => w.id).sort()).toEqual([kept.id, mistaken.id].sort());
    expect(result.data.find((w) => w.id === mistaken.id)).toMatchObject({
      voided: true, voidReason: 'Monto mal digitado', voidedBy: { id: adminId, firstName: 'Ana' },
    });
    expect(result.totals).toEqual({ activeCount: 1, activeAmount: 100, voidedCount: 1 });
  });

  dbIt('filtra por método y pagina', async (db) => {
    const patientId = await patientWith(db, 300);
    await withdraw(patientId, 10, { method: 'cash' });
    await withdraw(patientId, 20, { method: 'cash' });
    await withdraw(patientId, 40, { method: 'transfer' });
    const search = await dniOf(db, patientId);

    const cash = await list({ search, method: 'cash', limit: '1', page: '2' });
    expect(cash.data.map((w) => w.amount)).toEqual([10]);
    expect(cash.pagination).toEqual({ page: 2, limit: 1, total: 2, totalPages: 2 });
    expect(cash.totals).toEqual({ activeCount: 2, activeAmount: 30, voidedCount: 0 });
    // Más allá de la última página se responde con la última.
    const beyond = await list({ search, method: 'cash', limit: '1', page: '9' });
    expect(beyond.data.map((w) => w.amount)).toEqual([10]);
    expect(beyond.pagination).toEqual({ page: 2, limit: 1, total: 2, totalPages: 2 });
  });

  dbIt('busca por nombre y apellido del paciente', async (db) => {
    const patientId = await patientWith(db, 100);
    const surname = `Zeta${randomUUID().slice(0, 8)}`;
    await db.patient.update({ where: { id: patientId }, data: { lastName: surname } });
    const { id } = await withdraw(patientId, 25);
    expect((await list({ search: `paciente ${surname.toLowerCase()}` })).data.map((w) => w.id)).toEqual([id]);
    expect((await list({ search: `${surname} noexiste` })).data).toEqual([]);
  });
});

