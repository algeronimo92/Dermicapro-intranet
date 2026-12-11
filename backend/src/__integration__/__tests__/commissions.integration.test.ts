import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  CommissionableServiceInstance,
  SYSTEM_CANCEL_REASON,
  ensurePackageCommission,
  lockPackageCommissions,
  releasePackageCommissions,
} from '../../services/commission.service';

/**
 * Una comisión por paquete vendido, contra PostgreSQL real: el índice único
 * parcial, el CHECK de system_cancel_reason, el turno que ordena dos
 * "Atender" simultáneos y la limpieza de duplicadas de la migración. Con
 * dobles nada de esto se ve: lo hace la base.
 *
 * Necesitan DATABASE_URL de una base migrada (`prisma migrate deploy`). Los
 * datos de apoyo (usuarios, paciente, paquetes, citas) se crean con ids al azar
 * y se borran al final; la prueba de la limpieza corre en una transacción que
 * se deshace, porque quita el índice único para poder sembrar duplicadas.
 *
 * Sin conexión se saltan y lo dicen; en CI (variable CI) fallan, para que una
 * base caída no pase por una prueba en verde.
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

/** Corre la prueba sólo si hay base; si no, deja constancia en la salida. */
const dbIt = (name: string, fn: (db: PrismaClient) => Promise<void>, timeout = 20_000) =>
  it(name, async () => {
    if (!prisma) {
      console.warn(`[integración] SALTADA «${name}»: ${skipReason}`);
      return;
    }
    await fn(prisma);
  }, timeout);

const sellerId = randomUUID(); // quien vendió (creó) el paquete
const schedulerId = randomUUID(); // quien agendó las citas
const adminId = randomUUID();
const patientId = randomUUID();
const serviceId = randomUUID();
const packageId = randomUUID();
const instanceIds: string[] = [];
const appointmentIds: string[] = [];

const PACKAGE_INCLUDE = { service: true, servicePackage: true } as const;

/** Un x3 de S/ 400 recién vendido, con comisión del 5 % (S/ 20). */
async function sellPackage(db: PrismaClient): Promise<CommissionableServiceInstance> {
  const instance = await db.serviceInstance.create({
    data: {
      patientId, serviceId, servicePackageId: packageId,
      totalSessions: 3, originalPrice: 400, finalPrice: 400, createdById: sellerId,
    },
    include: PACKAGE_INCLUDE,
  });
  instanceIds.push(instance.id);
  return instance;
}

async function bookAppointment(db: PrismaClient): Promise<string> {
  const appointment = await db.appointment.create({
    data: { patientId, scheduledDate: new Date(), createdById: schedulerId, status: 'attended' },
  });
  appointmentIds.push(appointment.id);
  return appointment.id;
}

/** Lo que hace markAsAttended con cada paquete de la cita. */
const attend = (db: PrismaClient, instance: CommissionableServiceInstance, appointmentId: string) =>
  db.$transaction(async (tx) => {
    await lockPackageCommissions(tx, [instance.id]);
    return ensurePackageCommission(tx, instance, appointmentId);
  });

const commissionsOf = (db: PrismaClient, serviceInstanceId: string) =>
  db.commission.findMany({ where: { serviceInstanceId }, orderBy: { createdAt: 'asc' } });

const rawCommission = (instanceId: string | null, appointmentId: string, extra: Partial<Prisma.CommissionUncheckedCreateInput> = {}) => ({
  salesPersonId: sellerId, appointmentId, serviceInstanceId: instanceId, serviceId, servicePackageId: packageId,
  commissionRate: 0.05, baseAmount: 400, commissionAmount: 20, ...extra,
});

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  // Vendedores: su comisión sale del cuadro de vendedores del paquete (el de
  // siempre). El personal de cabina tiene sus propios cuadros (interestCommissions).
  const sales = await prisma.role.upsert({
    where: { name: 'sales' }, update: {}, create: { name: 'sales', displayName: 'Ventas' },
  });
  for (const [id, name] of [[sellerId, 'Vendedora'], [schedulerId, 'Recepción'], [adminId, 'Administración']]) {
    await prisma.user.create({
      data: { id, email: `${id}@integracion.test`, passwordHash: 'x', firstName: name, lastName: 'Prueba', roleId: sales.id },
    });
  }
  await prisma.patient.create({
    data: {
      id: patientId, firstName: 'Paciente', lastName: 'Prueba', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: sellerId,
    },
  });
  await prisma.service.create({
    data: { id: serviceId, name: `Servicio de prueba ${serviceId}`, unitPrice: 180 },
  });
  await prisma.servicePackage.create({ data: { id: packageId, serviceId, sessions: 3, price: 400, unitPrice: 180, label: 'x3', commissionType: 'percentage', commissionRate: 0.05 } });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  await prisma.commission.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await prisma.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await prisma.serviceInstance.deleteMany({ where: { id: { in: instanceIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: packageId } });
  await prisma.service.deleteMany({ where: { id: serviceId } });
  await prisma.patient.deleteMany({ where: { id: patientId } });
  await prisma.user.deleteMany({ where: { id: { in: [sellerId, schedulerId, adminId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('una comisión por paquete vendido', () => {
  dbIt('un x3 atendido en tres citas genera una sola, de quien vendió el paquete', async (db) => {
    const instance = await sellPackage(db);
    const first = await bookAppointment(db);

    const created = await attend(db, instance, first);
    expect(await attend(db, instance, await bookAppointment(db))).toBeNull();
    expect(await attend(db, instance, await bookAppointment(db))).toBeNull();

    const all = await commissionsOf(db, instance.id);
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(created!.id);
    expect(all[0]).toMatchObject({
      salesPersonId: sellerId, // no quien agendó la cita
      appointmentId: first, // la cita de la primera sesión atendida
      status: 'pending',
      systemCancelReason: null,
    });
    expect(Number(all[0].baseAmount)).toBe(400);
    expect(Number(all[0].commissionAmount)).toBe(20);
  });

  dbIt('dos "Atender" simultáneos sobre el mismo paquete crean una sola', async (db) => {
    const instance = await sellPackage(db);
    const [a, b] = [await bookAppointment(db), await bookAppointment(db)];
    const slowAttend = (appointmentId: string, holdMs: number) =>
      db.$transaction(async (tx) => {
        await lockPackageCommissions(tx, [instance.id]);
        await new Promise((resolve) => setTimeout(resolve, holdMs)); // el otro espera el bloqueo
        return ensurePackageCommission(tx, instance, appointmentId);
      });

    const results = await Promise.all([slowAttend(a, 400), slowAttend(b, 400)]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await commissionsOf(db, instance.id)).toHaveLength(1);
  });

  it.each([
    ['rechazada', { status: 'rejected' as const }],
    ['cancelada por administración', { status: 'cancelled' as const }],
    ['cancelada por duplicada', { status: 'cancelled' as const, systemCancelReason: SYSTEM_CANCEL_REASON.DUPLICATE_PER_SESSION }],
    ['pagada', { status: 'paid' as const, approvedAt: new Date(), approvedById: adminId, paidAt: new Date(), paidById: adminId }],
  ])('una comisión %s no renace en la sesión siguiente', async (_label, state) => {
    if (!prisma) return console.warn(`[integración] SALTADA: ${skipReason}`);
    const instance = await sellPackage(prisma);
    await prisma.commission.create({ data: rawCommission(instance.id, await bookAppointment(prisma), state) });

    expect(await attend(prisma, instance, await bookAppointment(prisma))).toBeNull();
    expect(await commissionsOf(prisma, instance.id)).toHaveLength(1);
  }, 20_000);
});

describe('se deshace la atención de la cita que generó la comisión', () => {
  dbIt('pendiente: la cancela el sistema y renace en la siguiente sesión atendida', async (db) => {
    const instance = await sellPackage(db);
    const first = await bookAppointment(db);
    const original = await attend(db, instance, first);

    expect(await db.$transaction((tx) => releasePackageCommissions(tx, first))).toBe(1);
    expect(await db.commission.findUnique({ where: { id: original!.id } })).toMatchObject({
      status: 'cancelled', systemCancelReason: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED,
    });

    const second = await bookAppointment(db);
    const reborn = await attend(db, instance, second);
    expect(reborn).toMatchObject({ status: 'pending', appointmentId: second, salesPersonId: sellerId });
    expect(await commissionsOf(db, instance.id)).toHaveLength(2);
  });

  it.each([
    ['aprobada', { status: 'approved' as const, approvedAt: new Date(), approvedById: adminId }],
    ['pagada', { status: 'paid' as const, approvedAt: new Date(), approvedById: adminId, paidAt: new Date(), paidById: adminId }],
  ])('%s: no se puede deshacer la atención y la comisión queda igual', async (_label, state) => {
    if (!prisma) return console.warn(`[integración] SALTADA: ${skipReason}`);
    const instance = await sellPackage(prisma);
    const appointmentId = await bookAppointment(prisma);
    const commission = await prisma.commission.create({ data: rawCommission(instance.id, appointmentId, state) });

    await expect(prisma.$transaction((tx) => releasePackageCommissions(tx, appointmentId)))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('ya fue aprobada o pagada') });
    expect(await prisma.commission.findUnique({ where: { id: commission.id } }))
      .toMatchObject({ status: state.status, systemCancelReason: null });
  }, 20_000);

  dbIt('una cita que no generó la comisión del paquete no cancela nada', async (db) => {
    const instance = await sellPackage(db);
    const commission = await attend(db, instance, await bookAppointment(db));
    const secondSession = await bookAppointment(db);
    await attend(db, instance, secondSession);

    expect(await db.$transaction((tx) => releasePackageCommissions(tx, secondSession))).toBe(0);
    expect(await db.commission.findUnique({ where: { id: commission!.id } })).toMatchObject({ status: 'pending' });
  });
});

describe('integridad en la base', () => {
  dbIt('no admite dos comisiones vivas del mismo paquete; una pagada no choca', async (db) => {
    const instance = await sellPackage(db);
    const appointmentId = await bookAppointment(db);
    const paid = { status: 'paid' as const, approvedAt: new Date(), approvedById: adminId, paidAt: new Date(), paidById: adminId };
    await db.commission.create({ data: rawCommission(instance.id, appointmentId, paid) });
    await db.commission.create({ data: rawCommission(instance.id, appointmentId, paid) });
    await db.commission.create({ data: rawCommission(instance.id, appointmentId) });

    await expect(db.commission.create({ data: rawCommission(instance.id, appointmentId) }))
      .rejects.toMatchObject({ code: 'P2002' });
    await expect(db.commission.create({
      data: rawCommission(instance.id, appointmentId, { status: 'approved', approvedAt: new Date(), approvedById: adminId }),
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  dbIt('system_cancel_reason sólo vale en una comisión cancelada y con un motivo conocido', async (db) => {
    const instance = await sellPackage(db);
    const appointmentId = await bookAppointment(db);
    const create = (extra: Partial<Prisma.CommissionUncheckedCreateInput>) =>
      db.commission.create({ data: rawCommission(instance.id, appointmentId, extra) });

    await expect(create({ status: 'pending', systemCancelReason: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED }))
      .rejects.toThrow(/commissions_system_cancel_reason_check/);
    await expect(create({ status: 'cancelled', systemCancelReason: 'otro_motivo' }))
      .rejects.toThrow(/commissions_system_cancel_reason_check/);
  });
});

describe('limpieza de duplicadas de la migración', () => {
  const migration = fs.readFileSync(
    path.join(__dirname, '../../../prisma/migrations/20261201000000_commissions_one_per_package/migration.sql'),
    'utf8',
  );
  const start = migration.indexOf('WITH vivas AS (');
  const cleanupSql = migration.slice(start, migration.indexOf(';', start));

  class Rollback extends Error {}

  dbIt('por paquete sobrevive una; las pagadas y las comisiones sin paquete no se tocan', async (db) => {
    expect(start).toBeGreaterThan(0);
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute));
    const approved = { status: 'approved' as const, approvedAt: new Date(), approvedById: adminId };
    const paid = { ...approved, status: 'paid' as const, paidAt: new Date(), paidById: adminId };
    const appointmentId = await bookAppointment(db);
    const packages = { pending: '', mixed: '', twoPaid: '', rejected: '', adminCancelled: '', single: '' };
    for (const key of Object.keys(packages) as (keyof typeof packages)[]) {
      packages[key] = (await sellPackage(db)).id;
    }
    const statusOf = async (tx: Prisma.TransactionClient, tag: string) => {
      const row = await tx.commission.findFirstOrThrow({ where: { paymentReference: tag } });
      return { status: row.status, reason: row.systemCancelReason, notes: row.notes };
    };

    await db.$transaction(async (tx) => {
      // Sin el índice, como estaba la base antes de la migración.
      await tx.$executeRawUnsafe('DROP INDEX "commissions_one_live_per_instance"');
      const seed = (tag: string, instanceId: string | null, minute: number, extra: Partial<Prisma.CommissionUncheckedCreateInput> = {}) =>
        tx.commission.create({
          data: rawCommission(instanceId, appointmentId, { paymentReference: tag, createdAt: at(minute), ...extra }),
        });
      // x3 con las tres sesiones atendidas: tres pendientes.
      await seed('pending-2', packages.pending, 2, { notes: 'Comisión por asistencia' });
      await seed('pending-1', packages.pending, 1);
      await seed('pending-3', packages.pending, 3, { notes: '' });
      // Pagada + aprobada + pendiente: gana la pagada aunque sea la más nueva.
      await seed('mixed-pending', packages.mixed, 1);
      await seed('mixed-approved', packages.mixed, 2, approved);
      await seed('mixed-paid', packages.mixed, 3, paid);
      // Dos pagadas: es dinero entregado, no se tocan.
      await seed('twoPaid-a', packages.twoPaid, 1, paid);
      await seed('twoPaid-b', packages.twoPaid, 2, paid);
      await seed('twoPaid-pending', packages.twoPaid, 3);
      // Administración ya rechazó la comisión del paquete: no sobrevive ninguna viva.
      await seed('rejected-old', packages.rejected, 1, { status: 'rejected', rejectionReason: 'No corresponde' });
      await seed('rejected-pending', packages.rejected, 2);
      // Una cancelada a mano no impide que sobreviva la pendiente.
      await seed('adminCancelled-old', packages.adminCancelled, 1, { status: 'cancelled' });
      await seed('adminCancelled-pending', packages.adminCancelled, 2);
      // Una sola: no hay nada que limpiar.
      await seed('single', packages.single, 1, { notes: 'Intacta' });
      // Sin paquete: fuera de la regla.
      await seed('orphan-a', null, 1);
      await seed('orphan-b', null, 2);

      await tx.$executeRawUnsafe(cleanupSql);

      const duplicated = 'Duplicada: la comisión es por paquete, no por sesión';
      const cancelledAs = (notes: string) => ({ status: 'cancelled', reason: 'duplicate_per_session', notes });
      expect(await statusOf(tx, 'pending-1')).toEqual({ status: 'pending', reason: null, notes: null });
      expect(await statusOf(tx, 'pending-2')).toEqual(cancelledAs(`Comisión por asistencia\n${duplicated}`));
      expect(await statusOf(tx, 'pending-3')).toEqual(cancelledAs(duplicated));
      expect(await statusOf(tx, 'mixed-paid')).toMatchObject({ status: 'paid', reason: null });
      expect(await statusOf(tx, 'mixed-approved')).toEqual(cancelledAs(duplicated));
      expect(await statusOf(tx, 'mixed-pending')).toEqual(cancelledAs(duplicated));
      expect(await statusOf(tx, 'twoPaid-a')).toMatchObject({ status: 'paid', reason: null });
      expect(await statusOf(tx, 'twoPaid-b')).toMatchObject({ status: 'paid', reason: null });
      expect(await statusOf(tx, 'twoPaid-pending')).toEqual(cancelledAs(duplicated));
      expect(await statusOf(tx, 'rejected-old')).toMatchObject({ status: 'rejected', reason: null });
      expect(await statusOf(tx, 'rejected-pending'))
        .toEqual(cancelledAs('Cancelada: el paquete ya tenía una comisión rechazada'));
      expect(await statusOf(tx, 'adminCancelled-old')).toMatchObject({ status: 'cancelled', reason: null });
      expect(await statusOf(tx, 'adminCancelled-pending')).toMatchObject({ status: 'pending', reason: null });
      expect(await statusOf(tx, 'single')).toEqual({ status: 'pending', reason: null, notes: 'Intacta' });
      expect(await statusOf(tx, 'orphan-a')).toMatchObject({ status: 'pending', reason: null });
      expect(await statusOf(tx, 'orphan-b')).toMatchObject({ status: 'pending', reason: null });

      // Tras la limpieza el índice de la migración entra sin choques.
      const createIndex = migration.slice(migration.indexOf('CREATE UNIQUE INDEX'));
      await tx.$executeRawUnsafe(createIndex.slice(0, createIndex.indexOf(';')));

      throw new Rollback();
    }, { timeout: 15_000 }).catch((error) => {
      if (!(error instanceof Rollback)) throw error;
    });

    // Nada de lo sembrado quedó en la base y el índice sigue en su sitio.
    expect(await db.commission.count({ where: { appointmentId } })).toBe(0);
    const index = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'commissions_one_live_per_instance'`;
    expect(index).toHaveLength(1);
    expect(index[0].indexdef).toMatch(/UNIQUE.*service_instance_id.*WHERE/);
  }, 40_000);
});
