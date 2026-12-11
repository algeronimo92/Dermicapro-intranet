import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { AppointmentStatus, Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createAppointment,
  deleteAppointment,
  markAsAttended,
  rescheduleAppointment,
  updateAppointment,
} from '../../controllers/appointments.controller';
import { APPOINTMENT_CHANGED_MESSAGE } from '../../services/appointmentExpectation';
import { getDebtors } from '../../services/debts.service';
import { concludeServiceInstance, previewConclusion } from '../../services/packageAdjustment.service';
import { paymentOrderService } from '../../services/paymentOrder.service';

/**
 * Reagendar citas, el historial de cambios de cada cita y lo que «Deudas» ve
 * después, contra PostgreSQL real. Se llama a los controladores tal cual, sin
 * la capa HTTP.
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

const DAY_MS = 24 * 60 * 60 * 1000;
/** Fechas relativas a hoy, a la hora en punto (sin milisegundos sueltos). */
const daysFromNow = (days: number): Date => {
  const date = new Date(Date.now() + days * DAY_MS);
  date.setUTCMinutes(0, 0, 0);
  return date;
};

const userId = randomUUID(); // quien agenda (vendedora)
const adminId = randomUUID(); // quien reagenda y cancela
const peelId = randomUUID();
const x3Id = randomUUID(); // Peel x3, S/ 400, sesión suelta S/ 180
const patientIds: string[] = [];

async function newPatient(db: PrismaClient): Promise<string> {
  const id = randomUUID();
  await db.patient.create({
    data: {
      id, firstName: 'Paciente', lastName: 'Reagenda', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: userId,
    },
  });
  patientIds.push(id);
  return id;
}

type Handler = (req: Request, res: Response) => Promise<void>;

/** Llama a un controlador como lo haría la ruta y devuelve lo que respondió. */
async function call(handler: Handler, input: { params?: Record<string, string>; body?: unknown; as?: string }) {
  const result: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status: (code: number) => { result.status = code; return res; },
    json: (body: unknown) => { result.body = body; return res; },
  };
  const req = { params: input.params ?? {}, body: input.body ?? {}, user: { id: input.as ?? adminId, roleName: 'admin' }, headers: {} };
  await handler(req as unknown as Request, res as unknown as Response);
  return result;
}

const edit = (appointmentId: string, body: unknown) => call(updateAppointment, { params: { id: appointmentId }, body });
const reschedule = (appointmentId: string, body: unknown) => call(rescheduleAppointment, { params: { id: appointmentId }, body });
const setStatus = (db: PrismaClient, appointmentId: string, status: AppointmentStatus) =>
  db.appointment.update({ where: { id: appointmentId }, data: { status } });
const changesOf = (db: PrismaClient, appointmentId: string) =>
  db.appointmentChange.findMany({ where: { appointmentId }, orderBy: { createdAt: 'asc' } });
const activeSessions = (db: PrismaClient, appointmentId: string) =>
  db.session.findMany({ where: { appointmentId, deletedAt: null }, orderBy: { sessionNumber: 'asc' } });

/** Paciente con un x3 recién vendido y su sesión 1 reservada para `date`. */
async function patientWithX3(db: PrismaClient, date: Date = daysFromNow(3)) {
  const patientId = await newPatient(db);
  const created = await call(createAppointment, {
    as: userId,
    body: {
      patientId, scheduledDate: date.toISOString(), durationMinutes: 45,
      services: [{ servicePackageId: x3Id, sessionNumber: 1, tempPackageId: 'tmp1' }],
    },
  });
  expect(created.status).toBe(201);
  const pkg = await db.serviceInstance.findFirstOrThrow({ where: { patientId } });
  return { patientId, appointmentId: created.body.id as string, packageId: pkg.id, date };
}

/** El paciente faltó a su sesión 1 (la cita era de hace 5 días). */
async function missedX3(db: PrismaClient) {
  const base = await patientWithX3(db, daysFromNow(-5));
  await setStatus(db, base.appointmentId, 'no_show');
  return base;
}

/**
 * El paciente faltó a una cita con dos tratamientos (dos x3, sesión 1 de cada
 * uno) de hace 5 días.
 */
async function missedTwoTreatments(db: PrismaClient) {
  const patientId = await newPatient(db);
  const date = daysFromNow(-5);
  const created = await call(createAppointment, {
    as: userId,
    body: {
      patientId, scheduledDate: date.toISOString(), durationMinutes: 45,
      services: [
        { servicePackageId: x3Id, sessionNumber: 1, tempPackageId: 'tmp1' },
        { servicePackageId: x3Id, sessionNumber: 1, tempPackageId: 'tmp2' },
      ],
    },
  });
  expect(created.status).toBe(201);
  const appointmentId = created.body.id as string;
  await setStatus(db, appointmentId, 'no_show');
  const [first, second] = (await db.serviceInstance.findMany({ where: { patientId }, orderBy: { id: 'asc' } })).map((p) => p.id);
  return { patientId, appointmentId, first, second, date };
}

/** Otra cita, agendada a mano, para una sesión de un paquete que el paciente ya tiene. */
async function bookSession(patientId: string, packageId: string, sessionNumber: number, date: Date): Promise<string> {
  const created = await call(createAppointment, {
    as: userId,
    body: {
      patientId, scheduledDate: date.toISOString(), durationMinutes: 45,
      services: [{ servicePackageId: x3Id, orderId: packageId, sessionNumber }],
    },
  });
  expect(created.status).toBe(201);
  return created.body.id as string;
}

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await prisma.user.createMany({
    data: [
      { id: userId, email: `${userId}@integracion.test`, passwordHash: 'x', firstName: 'Ventas', lastName: 'Prueba' },
      { id: adminId, email: `${adminId}@integracion.test`, passwordHash: 'x', firstName: 'Admin', lastName: 'Prueba' },
    ],
  });
  await prisma.service.create({
    data: { id: peelId, name: `Peel de prueba ${peelId}`, unitPrice: 180 },
  });
  await prisma.servicePackage.create({
    data: { id: x3Id, serviceId: peelId, sessions: 3, price: 400, unitPrice: 180, label: 'x3', commissionType: 'percentage', commissionRate: 0.05 },
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  await prisma.serviceInstanceAdjustment.deleteMany({ where: patients });
  await prisma.commission.deleteMany({ where: { serviceInstance: patients } });
  await prisma.payment.deleteMany({ where: patients });
  await prisma.session.deleteMany({ where: { serviceInstance: patients } });
  await prisma.appointmentAttendee.deleteMany({ where: { appointment: patients } });
  // El historial de cada cita se va con ella (ON DELETE CASCADE).
  await prisma.appointment.deleteMany({ where: patients });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.paymentOrder.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: x3Id } });
  await prisma.service.deleteMany({ where: { id: peelId } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, adminId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('reagendar una cita reservada', () => {
  dbIt('cambia la fecha de la misma cita y lo deja en su historial', async (db) => {
    const { appointmentId, patientId, date } = await patientWithX3(db);
    const newDate = daysFromNow(9);

    const result = await reschedule(appointmentId, { scheduledDate: newDate.toISOString(), reason: '  Pidió otro día ' });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      created: false, appointment: { id: appointmentId, status: 'reserved' }, carriedSessions: 1, skippedSessions: 0,
    });
    expect(new Date(result.body.appointment.scheduledDate)).toEqual(newDate);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).scheduledDate).toEqual(newDate);
    expect(await db.appointment.count({ where: { patientId } })).toBe(1);
    expect((await activeSessions(db, appointmentId)).map((s) => s.sessionNumber)).toEqual([1]);

    const changes = await changesOf(db, appointmentId);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'rescheduled', fromDate: date, toDate: newDate, replacedAppointmentId: null,
      reason: 'Pidió otro día', createdById: adminId,
    });
  });

  dbIt('rechaza una fecha pasada, una que no es fecha y la falta de fecha, sin tocar la cita', async (db) => {
    const { appointmentId, date } = await patientWithX3(db);

    for (const scheduledDate of [daysFromNow(-1).toISOString(), 'mañana', '', undefined]) {
      const result = await reschedule(appointmentId, { scheduledDate });
      expect([scheduledDate, result.status]).toEqual([scheduledDate, 400]);
    }
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).scheduledDate).toEqual(date);
    expect(await changesOf(db, appointmentId)).toHaveLength(0);
  });

  dbIt('rechaza un motivo de más de 500 caracteres', async (db) => {
    const { appointmentId } = await patientWithX3(db);
    const result = await reschedule(appointmentId, { scheduledDate: daysFromNow(9).toISOString(), reason: 'x'.repeat(501) });
    expect(result.status).toBe(400);
  });
});

describe('reagendar una cita a la que el paciente no asistió', () => {
  dbIt('crea una cita nueva con la misma sesión y la falta sigue contando', async (db) => {
    const { appointmentId, patientId, packageId, date } = await missedX3(db);
    const newDate = daysFromNow(7);

    const result = await reschedule(appointmentId, { scheduledDate: newDate.toISOString() });

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ created: true, carriedSessions: 1, skippedSessions: 0 });
    const newId = result.body.appointment.id as string;
    expect(newId).not.toBe(appointmentId);

    // La cita anterior no cambió: sigue «no asistió», con su fecha y su sesión.
    const old = await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    expect(old).toMatchObject({ status: 'no_show', scheduledDate: date });
    expect(await activeSessions(db, appointmentId)).toHaveLength(1);

    // La nueva: reservada, del mismo paciente, misma duración, misma sesión del mismo paquete.
    const created = await db.appointment.findUniqueOrThrow({ where: { id: newId } });
    expect(created).toMatchObject({ patientId, status: 'reserved', scheduledDate: newDate, durationMinutes: 45, createdById: userId });
    expect((await activeSessions(db, newId)).map((s) => [s.serviceInstanceId, s.sessionNumber])).toEqual([[packageId, 1]]);

    // No se vendió nada: sigue habiendo un solo paquete, sin orden de pago ni comisión.
    expect(await db.serviceInstance.count({ where: { patientId } })).toBe(1);
    expect(await db.paymentOrder.count({ where: { patientId } })).toBe(0);
    expect(await db.commission.count({ where: { serviceInstanceId: packageId } })).toBe(0);

    // El historial va en la cita nueva y apunta a la que reemplaza.
    expect(await changesOf(db, appointmentId)).toHaveLength(0);
    const [change] = await changesOf(db, newId);
    expect(change).toMatchObject({
      kind: 'rescheduled', replacedAppointmentId: appointmentId, fromDate: date, toDate: newDate,
      fromStatus: 'no_show', toStatus: 'reserved', createdById: adminId,
    });
  });

  dbIt('si esa sesión ya se agendó en otra cita responde 409 y no crea nada', async (db) => {
    const { appointmentId, patientId } = await missedX3(db);
    expect((await reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() })).status).toBe(201);

    const again = await reschedule(appointmentId, { scheduledDate: daysFromNow(8).toISOString() });

    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/La sesión 1 de «Peel de prueba .* x3» ya está agendada o realizada en otra cita/);
    expect(await db.appointment.count({ where: { patientId } })).toBe(2);
  });

  dbIt('dos personas a la vez: sólo una se queda con la sesión', async (db) => {
    const { appointmentId, patientId } = await missedX3(db);
    const results = await Promise.all([
      reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() }),
      reschedule(appointmentId, { scheduledDate: daysFromNow(8).toISOString() }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await db.appointment.count({ where: { patientId, status: 'reserved' } })).toBe(1);
  });

  dbIt('si el tratamiento ya fue concluido responde 409', async (db) => {
    const { appointmentId, packageId, patientId } = await missedX3(db);
    await db.serviceInstance.update({ where: { id: packageId }, data: { concludedAt: new Date(), concludedById: adminId } });

    const result = await reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() });

    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/ya fue concluido/);
    expect(await db.appointment.count({ where: { patientId } })).toBe(1);
  });
});

describe('reagendar una falta con dos tratamientos', () => {
  dbIt('si uno ya tiene otra cita, la nueva lleva sólo el que sigue sin fecha', async (db) => {
    const { appointmentId, patientId, first, second } = await missedTwoTreatments(db);
    // Alguien agendó a mano la sesión 1 del primer tratamiento.
    const byHand = await bookSession(patientId, first, 1, daysFromNow(4));

    const result = await reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() });

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ created: true, carriedSessions: 1, skippedSessions: 1 });
    const newId = result.body.appointment.id as string;
    expect((await activeSessions(db, newId)).map((s) => [s.serviceInstanceId, s.sessionNumber])).toEqual([[second, 1]]);
    // La cita a la que faltó sigue igual, con sus dos tratamientos.
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('no_show');
    expect(await activeSessions(db, appointmentId)).toHaveLength(2);
    expect((await activeSessions(db, byHand)).map((s) => s.serviceInstanceId)).toEqual([first]);

    // Ya no queda ninguna sesión por reagendar: ahora sí se rechaza.
    const again = await reschedule(appointmentId, { scheduledDate: daysFromNow(8).toISOString() });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/ya está agendada o realizada en otra cita/);
    expect(await db.appointment.count({ where: { patientId } })).toBe(3);
  });

  dbIt('«Deudas» deja de pedir reagendar y la deuda no cambia', async (db) => {
    const { appointmentId, patientId, first } = await missedTwoTreatments(db);
    await bookSession(patientId, first, 1, daysFromNow(4));
    const debtorOf = async () => (await getDebtors(db)).find((d) => d.patient.id === patientId);

    expect(await debtorOf()).toMatchObject({ debt: 800, pendingActions: { missed: 1 }, counters: { noShow: 1, withoutNewDate: 1 } });

    expect((await reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() })).status).toBe(201);

    expect(await debtorOf()).toMatchObject({ debt: 800, pendingActions: { missed: 0 }, counters: { noShow: 1, withoutNewDate: 0 } });
  });

  dbIt('si los dos siguen sin fecha, pasan los dos', async (db) => {
    const { appointmentId } = await missedTwoTreatments(db);
    const result = await reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() });

    expect(result.body).toMatchObject({ created: true, carriedSessions: 2, skippedSessions: 0 });
    expect(await activeSessions(db, result.body.appointment.id)).toHaveLength(2);
  });
});

describe('la cita cambió mientras la lista estaba abierta', () => {
  dbIt('PUT con la fecha que ya no tiene responde 409 y no la marca', async (db) => {
    const { appointmentId, date } = await patientWithX3(db, daysFromNow(-2));
    // Otra persona la pasó a la próxima semana; en la lista seguía «sin marcar».
    const moved = daysFromNow(6);
    expect((await edit(appointmentId, { scheduledDate: moved.toISOString() })).status).toBe(200);

    for (const status of ['no_show', 'cancelled']) {
      const stale = await edit(appointmentId, { status, expectedStatus: 'reserved', expectedScheduledDate: date.toISOString() });
      expect([status, stale.status, stale.body.error]).toEqual([status, 409, APPOINTMENT_CHANGED_MESSAGE]);
    }
    expect(await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).toMatchObject({ status: 'reserved', scheduledDate: moved });
    expect(await activeSessions(db, appointmentId)).toHaveLength(1);
    expect(await changesOf(db, appointmentId)).toHaveLength(1); // sólo el cambio de fecha

    // Con lo que la cita tiene de verdad, pasa.
    const ok = await edit(appointmentId, { status: 'no_show', expectedStatus: 'reserved', expectedScheduledDate: moved.toISOString() });
    expect(ok.status).toBe(200);
  });

  dbIt('PUT con el estado que ya no tiene responde 409', async (db) => {
    const { appointmentId, date } = await patientWithX3(db, daysFromNow(-2));
    await setStatus(db, appointmentId, 'no_show');

    const stale = await edit(appointmentId, { status: 'cancelled', expectedStatus: 'reserved', expectedScheduledDate: date.toISOString() });

    expect([stale.status, stale.body.error]).toEqual([409, APPOINTMENT_CHANGED_MESSAGE]);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('no_show');
    expect(await changesOf(db, appointmentId)).toHaveLength(0);
  });

  dbIt('PUT sin esos campos sigue funcionando como antes', async (db) => {
    const { appointmentId } = await patientWithX3(db, daysFromNow(-2));
    expect((await edit(appointmentId, { status: 'no_show' })).status).toBe(200);
  });

  dbIt('un valor esperado que no se entiende responde 400', async (db) => {
    const { appointmentId } = await patientWithX3(db);
    expect((await edit(appointmentId, { status: 'no_show', expectedScheduledDate: 'ayer' })).status).toBe(400);
    expect((await reschedule(appointmentId, { scheduledDate: daysFromNow(9).toISOString(), expectedStatus: 5 })).status).toBe(400);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('reserved');
  });

  dbIt('reagendar una reservada que otra persona ya movió responde 409 y no la mueve otra vez', async (db) => {
    const { appointmentId, date } = await patientWithX3(db);
    const moved = daysFromNow(6);
    expect((await reschedule(appointmentId, { scheduledDate: moved.toISOString() })).status).toBe(200);

    const stale = await reschedule(appointmentId, {
      scheduledDate: daysFromNow(9).toISOString(), expectedStatus: 'reserved', expectedScheduledDate: date.toISOString(),
    });

    expect([stale.status, stale.body.error]).toEqual([409, APPOINTMENT_CHANGED_MESSAGE]);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).scheduledDate).toEqual(moved);
    expect(await changesOf(db, appointmentId)).toHaveLength(1);
  });

  dbIt('reagendar una falta que otra persona ya reactivó responde 409 y no crea otra cita', async (db) => {
    const { appointmentId, patientId, date } = await missedX3(db);
    await setStatus(db, appointmentId, 'reserved');

    const stale = await reschedule(appointmentId, {
      scheduledDate: daysFromNow(9).toISOString(), expectedStatus: 'no_show', expectedScheduledDate: date.toISOString(),
    });

    expect([stale.status, stale.body.error]).toEqual([409, APPOINTMENT_CHANGED_MESSAGE]);
    expect(await db.appointment.count({ where: { patientId } })).toBe(1);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).scheduledDate).toEqual(date);
  });

  dbIt('reagendar con lo que la cita tiene de verdad pasa', async (db) => {
    const { appointmentId, date } = await missedX3(db);
    const result = await reschedule(appointmentId, {
      scheduledDate: daysFromNow(9).toISOString(), expectedStatus: 'no_show', expectedScheduledDate: date.toISOString(),
    });
    expect(result.status).toBe(201);
  });
});

describe('citas que no se reagendan', () => {
  dbIt('una cita en atención, atendida o cancelada responde 409 y no cambia', async (db) => {
    for (const status of ['in_progress', 'attended', 'cancelled'] as const) {
      const { appointmentId, date } = await patientWithX3(db);
      await setStatus(db, appointmentId, status);

      const result = await reschedule(appointmentId, { scheduledDate: daysFromNow(9).toISOString() });

      expect([status, result.status]).toEqual([status, 409]);
      expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).scheduledDate).toEqual(date);
    }
  });

  dbIt('una cita que no existe responde 404', async () => {
    expect((await reschedule(randomUUID(), { scheduledDate: daysFromNow(9).toISOString() })).status).toBe(404);
  });
});

describe('historial de la cita al editarla, cancelarla y atenderla', () => {
  dbIt('PUT con otra fecha deja un cambio de fecha; con la misma fecha, nada', async (db) => {
    const { appointmentId, date } = await patientWithX3(db);
    const newDate = daysFromNow(6);

    expect((await edit(appointmentId, { scheduledDate: date.toISOString(), durationMinutes: 30 })).status).toBe(200);
    expect(await changesOf(db, appointmentId)).toHaveLength(0);

    expect((await edit(appointmentId, { scheduledDate: newDate.toISOString(), changeReason: 'Se movió la agenda' })).status).toBe(200);
    const changes = await changesOf(db, appointmentId);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'rescheduled', fromDate: date, toDate: newDate, fromStatus: null, toStatus: null,
      replacedAppointmentId: null, reason: 'Se movió la agenda', createdById: adminId,
    });
  });

  dbIt('PUT con otro estado deja un cambio de estado; con el mismo estado, nada', async (db) => {
    const { appointmentId } = await patientWithX3(db);

    expect((await edit(appointmentId, { status: 'reserved' })).status).toBe(200);
    expect(await changesOf(db, appointmentId)).toHaveLength(0);

    expect((await edit(appointmentId, { status: 'no_show' })).status).toBe(200);
    const changes = await changesOf(db, appointmentId);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'status_changed', fromStatus: 'reserved', toStatus: 'no_show', fromDate: null, toDate: null, reason: null,
    });
  });

  dbIt('cancelar con PUT guarda el motivo', async (db) => {
    const { appointmentId } = await patientWithX3(db);

    expect((await edit(appointmentId, { status: 'cancelled', changeReason: 'El paciente viajó' })).status).toBe(200);

    const [change] = await changesOf(db, appointmentId);
    expect(change).toMatchObject({
      kind: 'status_changed', fromStatus: 'reserved', toStatus: 'cancelled', reason: 'El paciente viajó', createdById: adminId,
    });
  });

  dbIt('un PUT rechazado no deja historial', async (db) => {
    const { appointmentId } = await patientWithX3(db);
    expect((await edit(appointmentId, { status: 'attended' })).status).toBe(400);
    expect((await edit(appointmentId, { status: 'cancelled', changeReason: 'x'.repeat(501) })).status).toBe(400);
    expect(await changesOf(db, appointmentId)).toHaveLength(0);
    expect((await db.appointment.findUniqueOrThrow({ where: { id: appointmentId } })).status).toBe('reserved');
  });

  dbIt('cancelar con DELETE deja el cambio de estado; cancelar dos veces, uno solo', async (db) => {
    const { appointmentId } = await missedX3(db);

    expect((await call(deleteAppointment, { params: { id: appointmentId } })).status).toBe(200);
    expect((await call(deleteAppointment, { params: { id: appointmentId } })).status).toBe(200);

    const changes = await changesOf(db, appointmentId);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: 'status_changed', fromStatus: 'no_show', toStatus: 'cancelled' });
  });

  dbIt('atender deja el cambio a «atendida»', async (db) => {
    const { appointmentId } = await patientWithX3(db);
    await setStatus(db, appointmentId, 'in_progress');
    await db.appointmentAttendee.create({ data: { appointmentId, userId, addedById: userId } });

    expect((await call(markAsAttended, { params: { id: appointmentId } })).status).toBe(200);

    const [change] = await changesOf(db, appointmentId);
    expect(change).toMatchObject({ kind: 'status_changed', fromStatus: 'in_progress', toStatus: 'attended' });
  });
});

describe('lo que «Deudas» ve después', () => {
  const debtorOf = async (db: PrismaClient, patientId: string) =>
    (await getDebtors(db)).find((d) => d.patient.id === patientId);

  dbIt('cancelar la única cita de un paquete sin orden de pago no quita la deuda', async (db) => {
    const { appointmentId, patientId, packageId } = await patientWithX3(db);
    expect((await debtorOf(db, patientId))?.debt).toBe(400);

    expect((await edit(appointmentId, { status: 'cancelled', changeReason: 'Ya no vendrá' })).status).toBe(200);

    const debtor = await debtorOf(db, patientId);
    expect(debtor).toMatchObject({ debt: 400, situation: 'unpaid' });
    expect(debtor?.items).toHaveLength(1);
    expect(debtor?.items[0]).toMatchObject({ kind: 'unbilled', id: packageId, debt: 400 });
    // La sesión cancelada se ve, con quién la canceló, y quedó sin nueva fecha.
    const treatment = debtor!.items[0].treatments[0];
    expect(treatment).toMatchObject({ packageLabel: 'x3', counters: { cancelled: 1, withoutNewDate: 1, attended: 0 } });
    expect(treatment.sessions).toHaveLength(1);
    expect(treatment.sessions[0]).toMatchObject({
      status: 'cancelled', sessionNumber: 1, appointmentId, cancelledBy: 'Admin Prueba', needsAction: null,
    });
    expect(treatment.sessions[0].cancelledAt).toBeInstanceOf(Date);
  });

  dbIt('con orden de pago sin pagos: la orden se cancela, pero la deuda sigue como paquete sin orden', async (db) => {
    const { appointmentId, patientId, packageId } = await patientWithX3(db);
    const order = await paymentOrderService.createPaymentOrder({ serviceInstanceIds: [packageId], patientId, createdById: userId });
    expect((await debtorOf(db, patientId))?.items[0]).toMatchObject({ kind: 'payment_order', id: order.id, debt: 400 });

    expect((await edit(appointmentId, { status: 'cancelled' })).status).toBe(200);

    expect((await db.paymentOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('cancelled');
    const debtor = await debtorOf(db, patientId);
    expect(debtor?.debt).toBe(400);
    expect(debtor?.items.map((i) => [i.kind, i.id])).toEqual([['unbilled', packageId]]);
  });

  dbIt('una falta sin nueva fecha pide reagendar; al reagendar deja de pedirlo y cuenta que reagendó', async (db) => {
    const { appointmentId, patientId } = await missedX3(db);

    const before = await debtorOf(db, patientId);
    expect(before).toMatchObject({ pendingActions: { missed: 1, unmarked: 0 }, counters: { noShow: 1, rescheduled: 0, withoutNewDate: 1 } });
    expect(before!.items[0].treatments[0].sessions[0]).toMatchObject({ appointmentId, needsAction: 'missed', rescheduledIn: null });

    const result = await reschedule(appointmentId, { scheduledDate: daysFromNow(7).toISOString() });
    const newId = result.body.appointment.id as string;

    const after = await debtorOf(db, patientId);
    expect(after).toMatchObject({
      debt: 400, pendingActions: { missed: 0, unmarked: 0 }, counters: { noShow: 1, rescheduled: 1, withoutNewDate: 0 },
    });
    expect(after!.items[0].treatments[0].sessions.map((s) => [s.appointmentId, s.status, s.needsAction, s.rescheduledIn])).toEqual([
      [appointmentId, 'no_show', null, newId],
      [newId, 'reserved', null, null],
    ]);
    expect(after!.nextAppointment?.id).toBe(newId);
  });

  dbIt('mover la fecha de la misma cita también cuenta como reagendar', async (db) => {
    const { appointmentId, patientId } = await patientWithX3(db);
    expect((await reschedule(appointmentId, { scheduledDate: daysFromNow(9).toISOString() })).status).toBe(200);
    expect((await edit(appointmentId, { scheduledDate: daysFromNow(10).toISOString() })).status).toBe(200);

    expect((await debtorOf(db, patientId))?.counters.rescheduled).toBe(2);
  });

  dbIt('una cita de días atrás que sigue reservada aparece sin marcar', async (db) => {
    const { appointmentId, patientId } = await patientWithX3(db, daysFromNow(-5));

    const debtor = await debtorOf(db, patientId);
    expect(debtor).toMatchObject({ pendingActions: { unmarked: 1, missed: 0 }, counters: { unmarked: 1 } });
    expect(debtor!.items[0].treatments[0].sessions[0]).toMatchObject({ appointmentId, needsAction: 'unmarked' });
  });

  dbIt('concluir el tratamiento no borra las faltas, y la cita que se cancela queda en su historial', async (db) => {
    // Vino a la sesión 1, faltó dos veces a la 2 y tenía la 3 reservada.
    const { appointmentId: firstVisit, patientId, packageId } = await patientWithX3(db, daysFromNow(-20));
    await setStatus(db, firstVisit, 'attended');
    const missedOnce = await bookSession(patientId, packageId, 2, daysFromNow(-12));
    await setStatus(db, missedOnce, 'no_show');
    const missedTwice = await bookSession(patientId, packageId, 2, daysFromNow(-6));
    await setStatus(db, missedTwice, 'no_show');
    const upcoming = await bookSession(patientId, packageId, 3, daysFromNow(5));

    expect(await debtorOf(db, patientId)).toMatchObject({ debt: 400, counters: { attended: 1, noShow: 2 }, pendingActions: { missed: 1 } });

    const preview = await previewConclusion(packageId);
    await concludeServiceInstance(adminId, packageId, {
      reason: 'patient_declined', note: null, clientRequestId: `req-${randomUUID()}`,
      expectedCreditAmount: new Prisma.Decimal(preview.creditAmount),
    });

    // Lo hecho se sigue debiendo (1 sesión a S/ 180) y las dos faltas siguen ahí.
    const debtor = await debtorOf(db, patientId);
    expect(debtor).toMatchObject({
      debt: 180, attendedSessions: 1,
      counters: { attended: 1, noShow: 2, cancelled: 0, unmarked: 0, rescheduled: 0, withoutNewDate: 0 },
      pendingActions: { missed: 0, unmarked: 0 },
      lastAppointment: { id: missedTwice, status: 'no_show' },
    });
    const treatment = debtor!.items[0].treatments[0];
    expect(treatment).toMatchObject({ concluded: true, counters: { attended: 1, noShow: 2, withoutNewDate: 0 } });
    expect(treatment.sessions.map((s) => [s.appointmentId, s.status, s.sessionNumber, s.needsAction])).toEqual([
      [firstVisit, 'attended', 1, null],
      [missedOnce, 'no_show', null, null],
      [missedTwice, 'no_show', null, null],
    ]);

    // La cita reservada se quedó sin tratamientos: cancelada, y su historial dice quién y por qué.
    expect((await db.appointment.findUniqueOrThrow({ where: { id: upcoming } })).status).toBe('cancelled');
    const changes = await changesOf(db, upcoming);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'status_changed', fromStatus: 'reserved', toStatus: 'cancelled', reason: 'Tratamiento concluido', createdById: adminId,
    });
    // Las citas «no asistió» no cambian de estado: no hay nada que anotar.
    expect(await changesOf(db, missedTwice)).toHaveLength(0);
  });

  dbIt('una cita cancelada hace tiempo, con su sesión sin dar de baja, cuenta como cancelada', async (db) => {
    const { appointmentId, patientId } = await patientWithX3(db, daysFromNow(-5));
    // Así quedaban antes: la cita cancelada y la sesión intacta.
    await setStatus(db, appointmentId, 'cancelled');

    const debtor = await debtorOf(db, patientId);
    expect(debtor).toMatchObject({ debt: 400, counters: { cancelled: 1, withoutNewDate: 1, unmarked: 0 }, lastAppointment: null });
    expect(debtor!.items[0].treatments[0].sessions[0]).toMatchObject({
      appointmentId, status: 'cancelled', sessionNumber: 1, cancelledAt: null, cancelledBy: null, needsAction: null,
    });
  });
});
