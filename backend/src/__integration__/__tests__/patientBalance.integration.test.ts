import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { adjustPatientBalance } from '../../services/patientBalance.service';

/**
 * El saldo a favor contra PostgreSQL real: lo que importa es el bloqueo de la
 * fila del paciente, que con dobles no existe. Dos descuentos simultáneos que
 * juntos superan el saldo no pueden pasar los dos.
 *
 * Necesitan DATABASE_URL de una base migrada. El paciente de apoyo se crea con
 * id al azar y se borra al final. Sin conexión se saltan y lo dicen; en CI
 * (variable CI) fallan.
 */

let prisma: PrismaClient | null = null;
let skipReason: string | null = null;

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

const userId = randomUUID();
const patientId = randomUUID();

const adjust = (db: PrismaClient, delta: number | string) =>
  db.$transaction((tx) => adjustPatientBalance(tx, patientId, delta));

const setBalance = (db: PrismaClient, accountBalance: number) =>
  db.patient.update({ where: { id: patientId }, data: { accountBalance } });

const balance = async (db: PrismaClient) =>
  (await db.patient.findUniqueOrThrow({ where: { id: patientId } })).accountBalance.toFixed(2);

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  await prisma.user.create({
    data: { id: userId, email: `${userId}@integracion.test`, passwordHash: 'x', firstName: 'Saldo', lastName: 'Prueba' },
  });
  await prisma.patient.create({
    data: {
      id: patientId, firstName: 'Paciente', lastName: 'Saldo', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: userId,
    },
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  await prisma.patient.deleteMany({ where: { id: patientId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('adjustPatientBalance', () => {
  dbIt('acredita y devuelve el saldo que queda', async (db) => {
    await setBalance(db, 0);
    expect((await adjust(db, 40)).toFixed(2)).toBe('40.00');
    expect((await adjust(db, '10.50')).toFixed(2)).toBe('50.50');
    expect(await balance(db)).toBe('50.50');
  });

  dbIt('descuenta hasta dejar el saldo en cero', async (db) => {
    await setBalance(db, 100);
    expect((await adjust(db, -60)).toFixed(2)).toBe('40.00');
    expect((await adjust(db, -40)).toFixed(2)).toBe('0.00');
    expect(await balance(db)).toBe('0.00');
  });

  dbIt('si el saldo no alcanza responde 409 con el saldo disponible y no cambia nada', async (db) => {
    await setBalance(db, 40);
    await expect(adjust(db, -40.01)).rejects.toMatchObject({
      statusCode: 409,
      message: 'El saldo disponible es S/ 40.00',
    });
    expect(await balance(db)).toBe('40.00');
  });

  dbIt('con cero no cambia nada y devuelve el saldo actual', async (db) => {
    await setBalance(db, 25);
    expect((await adjust(db, 0)).toFixed(2)).toBe('25.00');
  });

  dbIt('rechaza montos que no son dinero', async (db) => {
    await setBalance(db, 25);
    await expect(adjust(db, 10.005)).rejects.toMatchObject({ statusCode: 400 });
    await expect(adjust(db, 'abc')).rejects.toMatchObject({ statusCode: 400 });
    await expect(adjust(db, Infinity)).rejects.toMatchObject({ statusCode: 400 });
    expect(await balance(db)).toBe('25.00');
  });

  dbIt('responde 404 si el paciente no existe', async (db) => {
    await expect(db.$transaction((tx) => adjustPatientBalance(tx, randomUUID(), 10)))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  dbIt('dos descuentos simultáneos que juntos superan el saldo: pasa uno y el otro recibe 409', async (db) => {
    await setBalance(db, 100);
    const results = await Promise.allSettled([adjust(db, -60), adjust(db, -60)]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    // 409 explicado, no el CHECK de la base (que sería un 500).
    expect(failed[0].reason).toMatchObject({ statusCode: 409, message: 'El saldo disponible es S/ 40.00' });
    expect(await balance(db)).toBe('40.00');
  });

  dbIt('diez acreditaciones simultáneas no se pisan', async (db) => {
    await setBalance(db, 0);
    await Promise.all(Array.from({ length: 10 }, () => adjust(db, 7.5)));
    expect(await balance(db)).toBe('75.00');
  });
});
