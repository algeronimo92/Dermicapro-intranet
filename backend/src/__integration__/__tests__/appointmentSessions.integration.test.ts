import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { AppointmentStatus, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createAppointment,
  deleteAppointment,
  markAsAttended,
  updateAppointment,
} from '../../controllers/appointments.controller';
import { countAttendedSessions } from '../../services/appointmentSessions.service';
import { paymentOrderService } from '../../services/paymentOrder.service';

/**
 * Crear y editar citas contra PostgreSQL real: qué sesiones se pueden agendar,
 * qué tratamientos se pueden quitar y qué cambios de estado se permiten. Se
 * llama a los controladores tal cual, sin la capa HTTP, porque lo que importa
 * es lo que queda guardado y que dos citas no se queden con la misma sesión.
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

const userId = randomUUID();
const peelId = randomUUID(); // servicio «Peel»
const laserId = randomUUID(); // otro servicio
const x3Id = randomUUID(); // Peel x3, S/ 400
const x1Id = randomUUID(); // Peel x1, S/ 180
const laserX1Id = randomUUID();
const patientIds: string[] = [];

async function newPatient(db: PrismaClient): Promise<string> {
  const id = randomUUID();
  await db.patient.create({
    data: {
      id, firstName: 'Paciente', lastName: 'Citas', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: userId,
    },
  });
  patientIds.push(id);
  return id;
}

type Handler = (req: Request, res: Response) => Promise<void>;

/** Llama a un controlador como lo haría la ruta y devuelve lo que respondió. */
async function call(handler: Handler, input: { params?: Record<string, string>; body?: unknown }) {
  const result: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status: (code: number) => { result.status = code; return res; },
    json: (body: unknown) => { result.body = body; return res; },
  };
  const req = { params: input.params ?? {}, body: input.body ?? {}, user: { id: userId, roleName: 'admin' }, headers: {} };
  await handler(req as unknown as Request, res as unknown as Response);
  return result;
}

interface SessionRequest { servicePackageId: string; sessionNumber: unknown; tempPackageId?: string; orderId?: string }

const book = (patientId: string, services: SessionRequest[]) =>
  call(createAppointment, { body: { patientId, scheduledDate: '2026-12-10T15:00:00.000Z', services } });
const edit = (appointmentId: string, body: unknown) => call(updateAppointment, { params: { id: appointmentId }, body });

/** Primera sesión de un paquete nuevo (se vende al guardar la cita). */
const firstOf = (servicePackageId: string, tempPackageId = 'tmp1'): SessionRequest =>
  ({ servicePackageId, sessionNumber: 1, tempPackageId });
/** Sesión de un paquete que el paciente ya tiene. */
const sessionOf = (serviceInstanceId: string, sessionNumber: unknown): SessionRequest =>
  ({ servicePackageId: x3Id, orderId: serviceInstanceId, sessionNumber });

const setStatus = (db: PrismaClient, appointmentId: string, status: AppointmentStatus) =>
  db.appointment.update({ where: { id: appointmentId }, data: { status } });

/** Paciente con un x3 recién vendido y su sesión 1 reservada. */
async function patientWithX3(db: PrismaClient) {
  const patientId = await newPatient(db);
  const created = await book(patientId, [firstOf(x3Id)]);
  expect(created.status).toBe(201);
  const pkg = await db.serviceInstance.findFirstOrThrow({ where: { patientId } });
  const [session] = await db.session.findMany({ where: { appointmentId: created.body.id } });
  return { patientId, appointmentId: created.body.id as string, packageId: pkg.id, sessionId: session.id };
}

/** La sesión 1 ya se hizo y la 2 está reservada en otra cita. */
async function startedX3(db: PrismaClient) {
  const first = await patientWithX3(db);
  await setStatus(db, first.appointmentId, 'attended');
  const second = await book(first.patientId, [sessionOf(first.packageId, 2)]);
  expect(second.status).toBe(201);
  const [session2] = await db.session.findMany({ where: { appointmentId: second.body.id } });
  return { ...first, secondAppointmentId: second.body.id as string, session2Id: session2.id };
}

const activeSessions = (db: PrismaClient, where: { appointmentId?: string; serviceInstanceId?: string }) =>
  db.session.findMany({ where: { ...where, deletedAt: null }, orderBy: { sessionNumber: 'asc' } });

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await prisma.user.create({
    data: { id: userId, email: `${userId}@integracion.test`, passwordHash: 'x', firstName: 'Recepción', lastName: 'Prueba' },
  });
  await prisma.service.createMany({
    data: [
      { id: peelId, name: `Peel de prueba ${peelId}`, unitPrice: 180 },
      { id: laserId, name: `Láser de prueba ${laserId}`, unitPrice: 250 },
    ],
  });
  await prisma.servicePackage.createMany({
    data: [
      { id: x3Id, serviceId: peelId, sessions: 3, price: 400, unitPrice: 180, label: 'x3', commissionType: 'percentage', commissionRate: 0.05 },
      { id: x1Id, serviceId: peelId, sessions: 1, price: 180, unitPrice: 180, label: 'x1', commissionType: 'percentage', commissionRate: 0.05 },
      { id: laserX1Id, serviceId: laserId, sessions: 1, price: 250, unitPrice: 250, label: 'x1', commissionType: 'percentage', commissionRate: 0.05 },
    ],
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  await prisma.commission.deleteMany({ where: { serviceInstance: patients } });
  await prisma.payment.deleteMany({ where: patients });
  await prisma.session.deleteMany({ where: { serviceInstance: patients } });
  await prisma.appointmentAttendee.deleteMany({ where: { appointment: patients } });
  await prisma.appointment.deleteMany({ where: patients });
  await prisma.serviceInstanceAdjustment.deleteMany({ where: patients });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.paymentOrder.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: { in: [x3Id, x1Id, laserX1Id] } } });
  await prisma.service.deleteMany({ where: { id: { in: [peelId, laserId] } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
}, 30_000);

describe('agendar sesiones al crear la cita', () => {
  dbIt('un paquete nuevo nace con el tamaño del catálogo y su sesión 1', async (db) => {
    const { packageId, appointmentId } = await patientWithX3(db);
    const pkg = await db.serviceInstance.findUniqueOrThrow({ where: { id: packageId } });
    expect(pkg.totalSessions).toBe(3);
    expect((await activeSessions(db, { appointmentId })).map((s) => s.sessionNumber)).toEqual([1]);
  });

  dbIt('la sesión siguiente de un paquete que ya tiene se agenda en otra cita', async (db) => {
    const { patientId, packageId } = await patientWithX3(db);
    expect((await book(patientId, [sessionOf(packageId, 2)])).status).toBe(201);
    expect((await activeSessions(db, { serviceInstanceId: packageId })).map((s) => s.sessionNumber)).toEqual([1, 2]);
  });

  dbIt('no agenda una sesión que ya está ocupada', async (db) => {
    const { patientId, packageId } = await patientWithX3(db);
    const result = await book(patientId, [sessionOf(packageId, 1)]);
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/La sesión 1 de «Peel de prueba .* x3» ya está agendada o realizada en otra cita/);
    expect(await db.appointment.count({ where: { patientId } })).toBe(1); // no quedó una cita a medias
  });

  dbIt('no agenda la sesión 4 de un paquete de 3', async (db) => {
    const { patientId, packageId } = await patientWithX3(db);
    const result = await book(patientId, [sessionOf(packageId, 4)]);
    expect(result.status).toBe(400);
    expect(result.body.error).toMatch(/es de 3 sesiones: no se puede agendar la sesión 4/);
  });

  dbIt('rechaza un número de sesión que no es un entero de 1 en adelante', async (db) => {
    const { patientId, packageId } = await patientWithX3(db);
    for (const sessionNumber of [0, -2, 1.5, 'dos', null]) {
      const result = await book(patientId, [sessionOf(packageId, sessionNumber)]);
      expect([sessionNumber, result.status, result.body.error]).toEqual([sessionNumber, 400, 'Número de sesión inválido']);
    }
  });

  dbIt('no agenda sobre el paquete de otro paciente', async (db) => {
    const { packageId } = await patientWithX3(db);
    const other = await newPatient(db);
    const result = await book(other, [sessionOf(packageId, 2)]);
    expect([result.status, result.body.error]).toEqual([400, 'El tratamiento no es de este paciente']);
  });

  dbIt('no agenda sobre un tratamiento concluido', async (db) => {
    const { patientId, packageId } = await patientWithX3(db);
    await db.serviceInstance.update({ where: { id: packageId }, data: { concludedAt: new Date(), concludedById: userId } });
    const result = await book(patientId, [sessionOf(packageId, 2)]);
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/ya fue concluido: no recibe más sesiones/);
  });

  dbIt('dos citas a la vez por la misma sesión: se queda con ella una sola', async (db) => {
    const { patientId, packageId } = await patientWithX3(db);
    const results = await Promise.all([
      book(patientId, [sessionOf(packageId, 2)]),
      book(patientId, [sessionOf(packageId, 2)]),
      book(patientId, [sessionOf(packageId, 2)]),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await activeSessions(db, { serviceInstanceId: packageId })).map((s) => s.sessionNumber)).toEqual([1, 2]);
  });
});

describe('reagendar tras una inasistencia', () => {
  dbIt('la cita «no asistió» libera su número y la misma sesión se agenda en otra cita', async (db) => {
    const { patientId, packageId, appointmentId } = await patientWithX3(db);
    expect((await edit(appointmentId, { status: 'no_show' })).status).toBe(200);

    const again = await book(patientId, [sessionOf(packageId, 1)]);
    expect(again.status).toBe(201);
  });

  dbIt('la cita de la inasistencia ya no se reactiva si su sesión se reagendó en otra', async (db) => {
    const { patientId, packageId, appointmentId } = await patientWithX3(db);
    await edit(appointmentId, { status: 'no_show' });
    await book(patientId, [sessionOf(packageId, 1)]);

    const back = await edit(appointmentId, { status: 'reserved' });
    expect(back.status).toBe(409);
    expect(back.body.error).toMatch(/La sesión 1 de .* ya se agendó en otra cita\. Cree una cita nueva/);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('no_show');
  });

  dbIt('si nadie reagendó la sesión, la cita «no asistió» vuelve a reservada', async (db) => {
    const { appointmentId } = await patientWithX3(db);
    await edit(appointmentId, { status: 'no_show' });
    expect((await edit(appointmentId, { status: 'reserved' })).status).toBe(200);
  });

  dbIt('una cita «no asistió» que se quedó sin tratamientos no se reactiva', async (db) => {
    const { appointmentId, sessionId } = await patientWithX3(db);
    await setStatus(db, appointmentId, 'no_show');
    await db.session.update({ where: { id: sessionId }, data: { deletedAt: new Date(), deletedById: userId } });

    const back = await edit(appointmentId, { status: 'reserved' });
    expect([back.status, back.body.error]).toEqual([409, 'Esta cita ya no tiene tratamientos; cree una nueva']);
  });
});

describe('quitar y agregar tratamientos en «Editar cita»', () => {
  dbIt('la cita no puede quedar sin tratamientos', async (db) => {
    const { appointmentId, sessionId } = await patientWithX3(db);
    const result = await edit(appointmentId, { sessionOperations: { toDelete: [sessionId] } });
    expect(result.status).toBe(400);
    expect(result.body.error).toMatch(/La cita debe quedar con al menos un tratamiento/);
    expect(await activeSessions(db, { appointmentId })).toHaveLength(1);
  });

  dbIt('un tratamiento recién vendido, sin orden de pago, se quita y desaparece', async (db) => {
    const patientId = await newPatient(db);
    const created = await book(patientId, [firstOf(x3Id, 'a'), firstOf(laserX1Id, 'b')]);
    const laser = await db.serviceInstance.findFirstOrThrow({ where: { patientId, serviceId: laserId } });
    const [laserSession] = await db.session.findMany({ where: { serviceInstanceId: laser.id } });

    const result = await edit(created.body.id, { sessionOperations: { toDelete: [laserSession.id] } });
    expect(result.status).toBe(200);
    expect(await db.serviceInstance.findUnique({ where: { id: laser.id } })).toBeNull();
    expect(await activeSessions(db, { appointmentId: created.body.id })).toHaveLength(1);
  });

  dbIt('un tratamiento con orden de pago no se quita de la cita', async (db) => {
    const patientId = await newPatient(db);
    const created = await book(patientId, [firstOf(x3Id, 'a'), firstOf(laserX1Id, 'b')]);
    const laser = await db.serviceInstance.findFirstOrThrow({ where: { patientId, serviceId: laserId } });
    const [laserSession] = await db.session.findMany({ where: { serviceInstanceId: laser.id } });
    await paymentOrderService.createPaymentOrder({ serviceInstanceIds: [laser.id], patientId, createdById: userId });

    const result = await edit(created.body.id, { sessionOperations: { toDelete: [laserSession.id] } });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/No se puede quitar «Láser de prueba .* x1» de la cita: ya tiene orden de pago/);
    expect(await activeSessions(db, { appointmentId: created.body.id })).toHaveLength(2);
  });

  dbIt('quitar una sesión y poner otra del mismo paquete en la misma edición conserva el paquete', async (db) => {
    const { appointmentId, packageId, sessionId } = await patientWithX3(db);
    const result = await edit(appointmentId, {
      sessionOperations: { toDelete: [sessionId], toCreate: [sessionOf(packageId, 2)] },
    });
    expect(result.status).toBe(200);
    expect((await activeSessions(db, { serviceInstanceId: packageId })).map((s) => s.sessionNumber)).toEqual([2]);
  });

  dbIt('una sesión nueva sobre un paquete existente respeta los números ocupados', async (db) => {
    const { patientId, packageId, secondAppointmentId } = await startedX3(db);
    const third = await book(patientId, [firstOf(laserX1Id)]);

    const taken = await edit(third.body.id, { sessionOperations: { toCreate: [sessionOf(packageId, 2)] } });
    expect(taken.status).toBe(409);
    const free = await edit(third.body.id, { sessionOperations: { toCreate: [sessionOf(packageId, 3)] } });
    expect(free.status).toBe(200);
    expect(await activeSessions(db, { appointmentId: secondAppointmentId })).toHaveLength(1);
  });

  dbIt('un paquete vendido al editar toma su tamaño del catálogo', async (db) => {
    const { appointmentId, patientId } = await patientWithX3(db);
    const result = await edit(appointmentId, {
      sessionOperations: {
        newOrders: [{ tempPackageId: 'n1', servicePackageId: laserX1Id, totalSessions: 9 }],
        toCreate: [{ tempPackageId: 'n1', servicePackageId: laserX1Id, sessionNumber: 1 }],
      },
    });
    expect(result.status).toBe(200);
    const laser = await db.serviceInstance.findFirstOrThrow({ where: { patientId, serviceId: laserId } });
    expect(laser.totalSessions).toBe(1);
  });
});

describe('después de la primera sesión no se cambia de paquete desde «Editar cita»', () => {
  dbIt('quitar la sesión y vender un x1 del mismo servicio en la misma edición se rechaza, y no cambia nada', async (db) => {
    const { patientId, packageId, secondAppointmentId, session2Id } = await startedX3(db);

    const result = await edit(secondAppointmentId, {
      sessionOperations: {
        toDelete: [session2Id],
        newOrders: [{ tempPackageId: 'n1', servicePackageId: x1Id, totalSessions: 1 }],
        toCreate: [{ tempPackageId: 'n1', servicePackageId: x1Id, sessionNumber: 1 }],
      },
    });

    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/ya tiene sesiones realizadas o comisión: no se puede cambiar por otro paquete/);
    expect(await db.serviceInstance.count({ where: { patientId } })).toBe(1); // no se vendió el x1
    expect((await activeSessions(db, { serviceInstanceId: packageId })).map((s) => s.sessionNumber)).toEqual([1, 2]);
  });

  dbIt('agregar un tratamiento de otro servicio en esa misma cita sí se permite', async (db) => {
    const { patientId, secondAppointmentId } = await startedX3(db);
    const result = await edit(secondAppointmentId, {
      sessionOperations: {
        newOrders: [{ tempPackageId: 'n1', servicePackageId: laserX1Id }],
        toCreate: [{ tempPackageId: 'n1', servicePackageId: laserX1Id, sessionNumber: 1 }],
      },
    });
    expect(result.status).toBe(200);
    expect(await db.serviceInstance.count({ where: { patientId } })).toBe(2);
  });
});

describe('cambios de estado con un tratamiento concluido', () => {
  const conclude = (db: PrismaClient, packageId: string) =>
    db.serviceInstance.update({ where: { id: packageId }, data: { concludedAt: new Date(), concludedById: userId } });

  dbIt('la cita no pasa a «en atención»', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    await conclude(db, packageId);
    const result = await edit(appointmentId, { status: 'in_progress' });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/ya fue concluido: no recibe más sesiones/);
  });

  dbIt('la cita no se atiende', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    await setStatus(db, appointmentId, 'in_progress');
    await db.appointmentAttendee.create({ data: { appointmentId, userId, addedById: userId } });
    await conclude(db, packageId);

    const result = await call(markAsAttended, { params: { id: appointmentId } });
    expect(result.status).toBe(409);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('in_progress');
    expect(await db.commission.count({ where: { serviceInstanceId: packageId } })).toBe(0);
  });

  dbIt('la atención no se deshace sin deshacer antes la conclusión', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    await setStatus(db, appointmentId, 'attended');
    await conclude(db, packageId);
    const result = await edit(appointmentId, { status: 'in_progress' });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/Deshaga primero la conclusión del tratamiento/);
  });

  dbIt('sí se puede cancelar o marcar «no asistió»', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    await conclude(db, packageId);
    expect((await edit(appointmentId, { status: 'no_show' })).status).toBe(200);
  });
});

describe('al cancelar, avisa de los tratamientos que quedan sin cita', () => {
  dbIt('la única cita de un tratamiento que nunca empezó: lo devuelve para preguntar por él', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);

    const cancelled = await edit(appointmentId, { status: 'cancelled' });

    expect(cancelled.status).toBe(200);
    expect(cancelled.body.packagesWithoutAppointment).toEqual([
      { id: packageId, serviceName: expect.stringContaining('Peel'), packageLabel: 'x3', totalSessions: 3, finalPrice: 400 },
    ]);
  });

  dbIt('si ya tiene una sesión hecha, o le queda otra cita, no pregunta', async (db) => {
    const { secondAppointmentId } = await startedX3(db);
    expect((await edit(secondAppointmentId, { status: 'cancelled' })).body.packagesWithoutAppointment).toEqual([]);

    const fresh = await patientWithX3(db);
    const other = await book(fresh.patientId, [sessionOf(fresh.packageId, 2)]);
    expect(other.status).toBe(201);
    expect((await edit(fresh.appointmentId, { status: 'cancelled' })).body.packagesWithoutAppointment).toEqual([]);
  });

  dbIt('una falta que espera reagendarse tampoco: el tratamiento sigue en curso', async (db) => {
    const fresh = await patientWithX3(db);
    await setStatus(db, fresh.appointmentId, 'no_show');
    const other = await book(fresh.patientId, [sessionOf(fresh.packageId, 2)]);

    expect((await edit(other.body.id, { status: 'cancelled' })).body.packagesWithoutAppointment).toEqual([]);
  });

  dbIt('un tratamiento concluido no se vuelve a preguntar; un cambio que no cancela no trae el campo', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    expect((await edit(appointmentId, { durationMinutes: 30 })).body).not.toHaveProperty('packagesWithoutAppointment');

    await db.serviceInstance.update({ where: { id: packageId }, data: { concludedAt: new Date(), concludedById: userId } });
    expect((await edit(appointmentId, { status: 'cancelled' })).body.packagesWithoutAppointment).toEqual([]);
  });
});

describe('reactivar una cita cancelada le devuelve sus tratamientos', () => {
  const live = (db: PrismaClient, appointmentId: string) =>
    db.session.findMany({ where: { appointmentId, deletedAt: null }, select: { serviceInstanceId: true, sessionNumber: true } });

  dbIt('vuelve con su sesión y, al cancelarla otra vez, pregunta de nuevo', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    expect((await edit(appointmentId, { status: 'cancelled' })).body.packagesWithoutAppointment).toHaveLength(1);

    expect((await edit(appointmentId, { status: 'reserved' })).status).toBe(200);
    expect(await live(db, appointmentId)).toEqual([{ serviceInstanceId: packageId, sessionNumber: 1 }]);
    const restored = await db.session.findFirstOrThrow({ where: { appointmentId } });
    expect(restored).toMatchObject({ deletedAt: null, deletedById: null, deleteReason: null });

    const again = await edit(appointmentId, { status: 'cancelled' });
    expect(again.body.packagesWithoutAppointment).toEqual([expect.objectContaining({ id: packageId })]);
    // Tercera vuelta: una sola sesión, no dos.
    expect((await edit(appointmentId, { status: 'reserved' })).status).toBe(200);
    expect(await live(db, appointmentId)).toHaveLength(1);
  });

  dbIt('solo vuelve lo de la última cancelación, y no se mezcla con editar tratamientos', async (db) => {
    const { patientId, appointmentId, packageId } = await patientWithX3(db);
    // Como quedaba antes del arreglo: P #1 dado de baja por una cancelación vieja.
    await edit(appointmentId, { status: 'cancelled' });
    await db.session.updateMany({ where: { appointmentId }, data: { deletedAt: new Date(Date.now() - 86_400_000) } });
    await setStatus(db, appointmentId, 'reserved');
    expect((await edit(appointmentId, { sessionOperations: { toCreate: [sessionOf(packageId, 2)] } })).status).toBe(200);
    await edit(appointmentId, { status: 'cancelled' });
    expect((await book(patientId, [sessionOf(packageId, 1)])).status).toBe(201);

    expect((await edit(appointmentId, { status: 'reserved' })).status).toBe(200);
    expect(await live(db, appointmentId)).toEqual([{ serviceInstanceId: packageId, sessionNumber: 2 }]);

    await edit(appointmentId, { status: 'cancelled' });
    const mixed = await edit(appointmentId, { status: 'reserved', sessionOperations: { toCreate: [sessionOf(packageId, 2)] } });
    expect(mixed.status).toBe(400);
    expect(await live(db, appointmentId)).toEqual([]);
  });

  dbIt('no vuelve lo que se quitó por otro motivo', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    await edit(appointmentId, { status: 'cancelled' });
    await db.session.updateMany({ where: { appointmentId }, data: { deleteReason: 'Tratamiento concluido' } });

    expect((await edit(appointmentId, { status: 'reserved' })).status).toBe(200);
    expect(await live(db, appointmentId)).toEqual([]);
    expect(packageId).toBeTruthy();
  });

  dbIt('si esa sesión ya se agendó en otra cita, no se reactiva', async (db) => {
    const { patientId, appointmentId, packageId } = await patientWithX3(db);
    await edit(appointmentId, { status: 'cancelled' });
    expect((await book(patientId, [sessionOf(packageId, 1)])).status).toBe(201);

    const result = await edit(appointmentId, { status: 'reserved' });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/ya se agendó en otra cita/);
    expect(await live(db, appointmentId)).toEqual([]);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('cancelled');
  });

  dbIt('si el paciente ya no lo quiso (tratamiento concluido), no se reactiva', async (db) => {
    const { appointmentId, packageId } = await patientWithX3(db);
    await edit(appointmentId, { status: 'cancelled' });
    await db.serviceInstance.update({ where: { id: packageId }, data: { concludedAt: new Date(), concludedById: userId } });

    const result = await edit(appointmentId, { status: 'reserved' });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/ya fue concluido/);
    expect(await live(db, appointmentId)).toEqual([]);
  });

  dbIt('si el paquete cambió después de cancelar, pide una cita nueva', async (db) => {
    const { patientId, appointmentId, packageId } = await patientWithX3(db);
    await edit(appointmentId, { status: 'cancelled' });
    const pkg = await db.serviceInstance.findUniqueOrThrow({ where: { id: packageId } });
    await db.serviceInstanceAdjustment.create({
      data: {
        serviceInstanceId: packageId, patientId, kind: 'package_change', reason: 'prueba',
        createdById: userId, clientRequestId: randomUUID(),
        servicePackageIdBefore: pkg.servicePackageId, servicePackageIdAfter: pkg.servicePackageId,
        totalSessionsBefore: 3, totalSessionsAfter: 3,
        finalPriceBefore: pkg.finalPrice, finalPriceAfter: pkg.finalPrice,
        discountBefore: pkg.discount, discountAfter: pkg.discount,
        attendedSessions: 0, paidNetBefore: 0, balanceDelta: 0, balanceAfter: 0,
      },
    });

    const result = await edit(appointmentId, { status: 'reserved' });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/cambió de paquete después de cancelar/);
  });
});

describe('cancelar la cita y la deuda del paquete', () => {
  async function billedX3(db: PrismaClient) {
    const base = await patientWithX3(db);
    const order = await paymentOrderService.createPaymentOrder({
      serviceInstanceIds: [base.packageId], patientId: base.patientId, createdById: userId,
    });
    return { ...base, orderId: order.id };
  }

  dbIt('sin pagos, cancelar la única cita del paquete libera su orden de pago', async (db) => {
    const { appointmentId, packageId, orderId } = await billedX3(db);
    expect((await call(deleteAppointment, { params: { id: appointmentId } })).status).toBe(200);
    expect((await db.paymentOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('cancelled');
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: packageId } })).paymentOrderId).toBeNull();
  });

  dbIt('un tratamiento concluido se queda en su orden de pago', async (db) => {
    const { appointmentId, packageId, orderId } = await billedX3(db);
    await db.serviceInstance.update({ where: { id: packageId }, data: { concludedAt: new Date(), concludedById: userId } });

    expect((await edit(appointmentId, { status: 'cancelled' })).status).toBe(200);
    expect((await db.paymentOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('pending');
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: packageId } })).paymentOrderId).toBe(orderId);
  });
});

describe('sesiones realizadas de un paquete', () => {
  dbIt('se cuentan de las citas atendidas, sin las dadas de baja ni las reservadas', async (db) => {
    const { packageId, patientId } = await startedX3(db); // 1 atendida, 2 reservada
    const third = await book(patientId, [sessionOf(packageId, 3)]);
    await setStatus(db, third.body.id, 'attended');
    await db.session.updateMany({ where: { appointmentId: third.body.id }, data: { deletedAt: new Date(), deletedById: userId } });

    const other = await patientWithX3(db); // paquete sin ninguna atendida

    const counts = await countAttendedSessions(db, [packageId, other.packageId]);
    expect(counts.get(packageId)).toBe(1);
    expect(counts.has(other.packageId)).toBe(false);
    // La columna que mostraban las pantallas nunca se escribe.
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: packageId } })).completedSessions).toBe(0);
  });
});
