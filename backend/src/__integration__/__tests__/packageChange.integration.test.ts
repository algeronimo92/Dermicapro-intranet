import { randomUUID } from 'crypto';
import { AppointmentStatus, Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppError } from '../../middlewares/errorHandler';
import {
  changeServicePackage,
  getChangeOptions,
  previewPackageChange,
} from '../../services/packageChange.service';
import { getPackageEvents } from '../../services/packageHistory.service';
import { getBalanceMovements } from '../../services/patientBalanceHistory.service';
import { recalculatePaymentOrder } from '../../services/paymentOrderBalance.service';

/**
 * Cambiar el paquete vendido antes de la primera sesión, contra PostgreSQL
 * real: qué queda en el paquete, sus sesiones, las citas, la orden de pago y el
 * saldo. Los casos son los del plan (Peel: x1 a S/ 180, x3 a S/ 400).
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
const peelId = randomUUID();
const laserId = randomUUID();
const x1Id = randomUUID(); // Peel x1, S/ 180
const x3Id = randomUUID(); // Peel x3, S/ 400
const x6Id = randomUUID(); // Peel x6, S/ 900
const retiredId = randomUUID(); // Peel x2 que ya no se vende
const laserX1Id = randomUUID();
const patientIds: string[] = [];

interface Scenario {
  /** Paquete vendido (por defecto el x3). */
  pkg?: 'x1' | 'x3';
  /** Estado de la cita de cada sesión, en orden de fecha. */
  sessions?: AppointmentStatus[];
  finalPrice?: number;
  /** Pagado de la orden; null = sin orden de pago. */
  paid?: number | null;
}

interface Sold {
  patientId: string;
  packageId: string;
  orderId: string | null;
  appointmentIds: string[];
}

const CATALOG = { x1: { id: x1Id, sessions: 1, price: 180 }, x3: { id: x3Id, sessions: 3, price: 400 } };

/** Un paquete recién vendido con sus citas. Por defecto: x3 con las tres sesiones reservadas, sin orden. */
async function sell(db: PrismaClient, scenario: Scenario = {}): Promise<Sold> {
  const catalog = CATALOG[scenario.pkg ?? 'x3'];
  const sessions = scenario.sessions ?? ['reserved', 'reserved', 'reserved'];
  const finalPrice = scenario.finalPrice ?? catalog.price;
  const paid = scenario.paid === undefined ? null : scenario.paid;

  const patientId = randomUUID();
  await db.patient.create({
    data: {
      id: patientId, firstName: 'Paciente', lastName: 'Cambia', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: userId,
    },
  });
  patientIds.push(patientId);

  let orderId: string | null = null;
  if (paid !== null) {
    orderId = randomUUID();
    await db.paymentOrder.create({ data: { id: orderId, patientId, totalAmount: 0, createdById: userId } });
  }
  const packageId = randomUUID();
  await db.serviceInstance.create({
    data: {
      id: packageId, patientId, serviceId: peelId, servicePackageId: catalog.id, totalSessions: catalog.sessions,
      originalPrice: catalog.price, finalPrice, discount: catalog.price - finalPrice,
      unitSessionPrice: 180, unitSessionPriceSource: 'sale', paymentOrderId: orderId, createdById: userId,
    },
  });

  const appointmentIds: string[] = [];
  for (const [index, status] of sessions.entries()) {
    const appointmentId = randomUUID();
    await db.appointment.create({
      data: { id: appointmentId, patientId, status, createdById: userId, scheduledDate: new Date(Date.UTC(2026, 11, 10 + index, 15)) },
    });
    await db.session.create({ data: { appointmentId, serviceInstanceId: packageId, sessionNumber: index + 1 } });
    appointmentIds.push(appointmentId);
  }

  if (orderId) {
    if (paid) {
      await db.payment.create({
        data: { patientId, paymentOrderId: orderId, amountPaid: paid, paymentMethod: 'cash', paymentType: 'payment_order_payment', createdById: userId },
      });
    }
    await db.$transaction((tx) => recalculatePaymentOrder(tx, orderId!));
  }
  return { patientId, packageId, orderId, appointmentIds };
}

const requestId = () => `req-${randomUUID()}`;

/** Cambia el paquete con el monto que la vista previa mostró, salvo que se indique otro. */
async function change(
  sold: Sold,
  newServicePackageId: string,
  overrides: { from?: number; expectedCreditAmount?: number; clientRequestId?: string } = {},
) {
  const appointmentId = sold.appointmentIds[overrides.from ?? 0];
  const expected = overrides.expectedCreditAmount
    ?? (await previewPackageChange(sold.packageId, { appointmentId, newServicePackageId })).creditAmount;
  return changeServicePackage(userId, sold.packageId, {
    appointmentId,
    newServicePackageId,
    reason: null,
    clientRequestId: overrides.clientRequestId ?? requestId(),
    expectedCreditAmount: new Prisma.Decimal(expected),
  });
}

async function rejection(run: () => Promise<unknown>): Promise<{ status: number; message: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { status: error.statusCode, message: error.message };
  }
}

/** Cómo quedó todo, en números. */
async function snapshot(db: PrismaClient, sold: Sold) {
  const pkg = await db.serviceInstance.findUniqueOrThrow({ where: { id: sold.packageId } });
  const order = sold.orderId ? await db.paymentOrder.findUniqueOrThrow({ where: { id: sold.orderId } }) : null;
  const patient = await db.patient.findUniqueOrThrow({ where: { id: sold.patientId } });
  const appointments = await db.appointment.findMany({ where: { id: { in: sold.appointmentIds } } });
  const active = await db.session.findMany({ where: { serviceInstanceId: sold.packageId, deletedAt: null } });
  return {
    servicePackageId: pkg.servicePackageId,
    totalSessions: pkg.totalSessions,
    prices: [pkg.originalPrice.toNumber(), pkg.discount.toNumber(), pkg.finalPrice.toNumber()],
    unit: [pkg.unitSessionPrice?.toNumber(), pkg.unitSessionPriceSource],
    order: order ? { total: order.totalAmount.toNumber(), status: order.status } : null,
    balance: patient.accountBalance.toNumber(),
    // Número de sesión que tiene hoy cada cita (null = ya no tiene sesión de este paquete).
    sessions: sold.appointmentIds.map((id) => active.find((s) => s.appointmentId === id)?.sessionNumber ?? null),
    appointments: sold.appointmentIds.map((id) => appointments.find((a) => a.id === id)!.status),
  };
}

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await prisma.user.create({
    data: { id: userId, email: `${userId}@integracion.test`, passwordHash: 'x', firstName: 'Recepción', lastName: 'Prueba' },
  });
  // La sesión suelta del Peel cuesta hoy S/ 200 (los paquetes llevan la copia);
  // los ya vendidos de estas pruebas guardan la foto de cuando costaba S/ 180.
  await prisma.service.createMany({
    data: [
      { id: peelId, name: `Peel de prueba ${peelId}`, unitPrice: 200 },
      { id: laserId, name: `Láser de prueba ${laserId}`, unitPrice: 300 },
    ],
  });
  await prisma.servicePackage.createMany({
    data: [
      { id: x1Id, serviceId: peelId, sessions: 1, price: 180, unitPrice: 200, label: 'x1', commissionType: 'percentage', commissionRate: 0.05 },
      { id: x3Id, serviceId: peelId, sessions: 3, price: 400, unitPrice: 200, label: 'x3', commissionType: 'percentage', commissionRate: 0.05 },
      { id: x6Id, serviceId: peelId, sessions: 6, price: 900, unitPrice: 200, label: 'x6', commissionType: 'percentage', commissionRate: 0.05 },
      { id: retiredId, serviceId: peelId, sessions: 2, price: 300, unitPrice: 200, label: 'x2', isActive: false, commissionType: 'percentage', commissionRate: 0.05 },
      { id: laserX1Id, serviceId: laserId, sessions: 1, price: 300, unitPrice: 300, label: 'x1', commissionType: 'percentage', commissionRate: 0.05 },
    ],
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  await prisma.serviceInstanceAdjustment.deleteMany({ where: patients });
  await prisma.commission.deleteMany({ where: { serviceInstance: patients } });
  await prisma.payment.deleteMany({ where: patients });
  await prisma.session.deleteMany({ where: { serviceInstance: patients } });
  await prisma.appointment.deleteMany({ where: patients });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.paymentOrder.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: { in: [x1Id, x3Id, x6Id, retiredId, laserX1Id] } } });
  await prisma.service.deleteMany({ where: { id: { in: [peelId, laserId] } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
}, 30_000);

describe('pasar a un paquete más chico (x3 -> x1)', () => {
  dbIt('sin pago: queda un x1 de S/ 180 con la sesión de hoy; las otras dos citas se cancelan', async (db) => {
    const sold = await sell(db);
    const preview = await previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId: x1Id });
    expect(preview).toMatchObject({
      from: { label: 'x3', sessions: 3, price: 400 }, to: { label: 'x1', sessions: 1, price: 180 },
      negotiatedPriceDropped: false, paymentOrder: null, creditAmount: 0, blockers: [],
    });
    expect(preview.keptSessions).toEqual([expect.objectContaining({ appointmentId: sold.appointmentIds[0], sessionNumberAfter: 1 })]);
    expect(preview.removedSessions.map((s) => [s.sessionNumber, s.cancelsAppointment])).toEqual([[2, true], [3, true]]);
    expect(await snapshot(db, sold)).toMatchObject({ servicePackageId: x3Id, sessions: [1, 2, 3] }); // la vista previa no guarda

    const result = await change(sold, x1Id);
    expect(result).toMatchObject({ kind: 'package_change', balanceDelta: 0, finalPriceBefore: 400, finalPriceAfter: 180, replayed: false });
    expect(await snapshot(db, sold)).toEqual({
      servicePackageId: x1Id, totalSessions: 1, prices: [180, 0, 180], unit: [200, 'sale'],
      order: null, balance: 0,
      sessions: [1, null, null],
      appointments: ['reserved', 'cancelled', 'cancelled'],
    });
    const removed = await db.session.findMany({ where: { serviceInstanceId: sold.packageId, deletedAt: { not: null } } });
    expect(removed.map((s) => s.deleteReason)).toEqual(['Cambio de paquete', 'Cambio de paquete']);

    const adjustment = await db.serviceInstanceAdjustment.findUniqueOrThrow({ where: { id: result.adjustmentId! } });
    expect(adjustment).toMatchObject({
      kind: 'package_change', appointmentId: sold.appointmentIds[0], attendedSessions: 0,
      servicePackageIdBefore: x3Id, servicePackageIdAfter: x1Id, totalSessionsBefore: 3, totalSessionsAfter: 1,
      paymentOrderId: null, unitPriceUsed: null, createdById: userId,
    });
  });

  dbIt('faltó a la primera cita y viene a la segunda: esa pasa a ser la sesión 1 y la inasistencia sigue como tal', async (db) => {
    const sold = await sell(db, { sessions: ['no_show', 'reserved', 'reserved'] });
    await change(sold, x1Id, { from: 1 });
    expect(await snapshot(db, sold)).toMatchObject({
      totalSessions: 1,
      sessions: [null, 1, null],
      appointments: ['no_show', 'reserved', 'cancelled'],
    });
  });

  dbIt('ya pagado (S/ 400): la orden baja a 180 y vuelven S/ 220 a saldo', async (db) => {
    const sold = await sell(db, { paid: 400 });
    expect(await previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId: x1Id })).toMatchObject({
      creditAmount: 220, balanceAfter: 220,
      paymentOrder: { totalBefore: 400, totalAfter: 180, statusBefore: 'paid', statusAfter: 'paid', paidNet: 400, debtAfter: 0 },
    });
    const result = await change(sold, x1Id);
    expect(result).toMatchObject({ balanceDelta: 220, balanceAfter: 220 });
    expect(await snapshot(db, sold)).toMatchObject({ prices: [180, 0, 180], order: { total: 180, status: 'paid' }, balance: 220 });
    const [movement] = await getBalanceMovements(db, sold.patientId);
    expect(movement).toMatchObject({ kind: 'package_change_refund', direction: 'in', amount: 220 });
    expect(movement.label).toMatch(/^Devolución por cambio de paquete: Peel de prueba/);

    // Si después vuelve al x3: debe 220 (lo devuelto ya no cuenta como pagado).
    await db.patient.update({ where: { id: sold.patientId }, data: { accountBalance: 220 } });
    const back = await previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId: x3Id });
    expect(back).toMatchObject({ creditAmount: 0, paymentOrder: { totalAfter: 400, paidNet: 180, debtAfter: 220, statusAfter: 'partial' } });
    await change(sold, x3Id);
    expect(await snapshot(db, sold)).toMatchObject({ totalSessions: 3, prices: [400, 0, 400], order: { total: 400, status: 'partial' }, balance: 220 });
  });

  dbIt('pago parcial (S/ 250): la orden queda pagada y vuelven S/ 70', async (db) => {
    const sold = await sell(db, { paid: 250 });
    await change(sold, x1Id);
    expect(await snapshot(db, sold)).toMatchObject({ order: { total: 180, status: 'paid' }, balance: 70 });
  });

  dbIt('una rebaja pactada a mano no se arrastra: el paquete nuevo entra a su precio de catálogo', async (db) => {
    const sold = await sell(db, { finalPrice: 300 });
    const preview = await previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId: x6Id });
    expect(preview).toMatchObject({ negotiatedPriceDropped: true, from: { price: 300 }, to: { price: 900 } });
    await change(sold, x6Id);
    expect(await snapshot(db, sold)).toMatchObject({ prices: [900, 0, 900], unit: [200, 'sale'], totalSessions: 6 });
  });
});

describe('pasar a un paquete más grande (x1 -> x3)', () => {
  dbIt('conserva su sesión y sólo sube la deuda', async (db) => {
    const sold = await sell(db, { pkg: 'x1', sessions: ['in_progress'], paid: 180 });
    expect(await previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId: x3Id })).toMatchObject({
      creditAmount: 0, removedSessions: [],
      paymentOrder: { totalBefore: 180, totalAfter: 400, statusBefore: 'paid', statusAfter: 'partial', debtBefore: 0, debtAfter: 220 },
    });
    await change(sold, x3Id);
    expect(await snapshot(db, sold)).toMatchObject({
      servicePackageId: x3Id, totalSessions: 3, prices: [400, 0, 400],
      order: { total: 400, status: 'partial' }, balance: 0, sessions: [1], appointments: ['in_progress'],
    });
  });

  dbIt('de x3 a x6 conserva las tres sesiones con sus números', async (db) => {
    const sold = await sell(db);
    await change(sold, x6Id, { from: 2 });
    expect(await snapshot(db, sold)).toMatchObject({ totalSessions: 6, sessions: [1, 2, 3], appointments: ['reserved', 'reserved', 'reserved'] });
  });
});

describe('qué sesiones se quedan', () => {
  dbIt('la cita desde la que se pide nunca se cancela, aunque sea la más lejana', async (db) => {
    const sold = await sell(db);
    await change(sold, x1Id, { from: 2 });
    expect(await snapshot(db, sold)).toMatchObject({ sessions: [null, null, 1], appointments: ['cancelled', 'cancelled', 'reserved'] });
  });

  dbIt('una cita con otro tratamiento pierde la sesión pero no se cancela', async (db) => {
    const sold = await sell(db);
    const laser = await db.serviceInstance.create({
      data: {
        patientId: sold.patientId, serviceId: laserId, servicePackageId: laserX1Id, totalSessions: 1,
        originalPrice: 300, finalPrice: 300, unitSessionPrice: 300, unitSessionPriceSource: 'sale', createdById: userId,
      },
    });
    await db.session.create({ data: { appointmentId: sold.appointmentIds[1], serviceInstanceId: laser.id, sessionNumber: 1 } });
    const preview = await previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId: x1Id });
    expect(preview.removedSessions.map((s) => s.cancelsAppointment)).toEqual([false, true]);
    await change(sold, x1Id);
    expect(await snapshot(db, sold)).toMatchObject({ appointments: ['reserved', 'reserved', 'cancelled'] });
  });
});

describe('lo que impide cambiar de paquete', () => {
  const started = 'Este tratamiento ya tiene sesiones realizadas o comisión: no se cambia de paquete. Si el paciente decide parar, concluya el tratamiento desde su ficha.';

  dbIt('con una sesión realizada no se cambia: se concluye', async (db) => {
    const sold = await sell(db, { sessions: ['attended', 'reserved'] });
    expect((await getChangeOptions(sold.packageId, sold.appointmentIds[1])).blockers).toEqual([started]);
    expect(await rejection(() => change(sold, x1Id, { from: 1, expectedCreditAmount: 0 }))).toEqual({ status: 409, message: started });
    expect(await snapshot(db, sold)).toMatchObject({ servicePackageId: x3Id, sessions: [1, 2] });
  });

  dbIt('con la comisión ya nacida tampoco', async (db) => {
    const sold = await sell(db);
    await db.commission.create({
      data: {
        salesPersonId: userId, appointmentId: sold.appointmentIds[0], serviceInstanceId: sold.packageId,
        serviceId: peelId, servicePackageId: x3Id, commissionRate: 0.05, baseAmount: 400, commissionAmount: 20,
      },
    });
    expect(await rejection(() => change(sold, x1Id, { expectedCreditAmount: 0 }))).toEqual({ status: 409, message: started });
  });

  dbIt('otra cita en atención con el tratamiento lo bloquea', async (db) => {
    const sold = await sell(db, { sessions: ['reserved', 'in_progress'] });
    const result = await rejection(() => change(sold, x1Id, { expectedCreditAmount: 0 }));
    expect(result).toEqual({ status: 409, message: 'Hay otra cita en atención con este tratamiento. Termínela antes de cambiar el paquete.' });
  });

  dbIt('sólo desde una cita reservada o en atención que tenga ese tratamiento', async (db) => {
    const sold = await sell(db, { sessions: ['no_show', 'reserved'] });
    expect(await rejection(() => change(sold, x1Id, { from: 0, expectedCreditAmount: 0 }))).toEqual({
      status: 409, message: 'El paquete sólo se cambia desde una cita reservada o en atención',
    });
    const other = await sell(db);
    const target = { appointmentId: other.appointmentIds[0], newServicePackageId: x1Id };
    expect(await rejection(() => previewPackageChange(sold.packageId, target))).toEqual({
      status: 400, message: 'Esta cita no tiene ninguna sesión de ese tratamiento',
    });
  });

  dbIt('sólo por otro paquete activo del mismo servicio', async (db) => {
    const sold = await sell(db);
    const preview = (newServicePackageId: string) =>
      rejection(() => previewPackageChange(sold.packageId, { appointmentId: sold.appointmentIds[0], newServicePackageId }));
    expect(await preview(x3Id)).toEqual({ status: 400, message: 'El tratamiento ya es de ese paquete' });
    expect(await preview(laserX1Id)).toEqual({ status: 400, message: 'Sólo se puede cambiar por otro paquete del mismo servicio' });
    expect(await preview(retiredId)).toEqual({ status: 400, message: 'Ese paquete ya no está disponible en el catálogo' });
    expect((await preview(randomUUID()))?.status).toBe(404);

    const options = await getChangeOptions(sold.packageId, sold.appointmentIds[0]);
    expect(options.current).toMatchObject({ label: 'x3', sessions: 3, price: 400 });
    expect(options.options.map((o) => o.label)).toEqual(['x1', 'x6']); // ni el actual, ni el retirado, ni el de otro servicio
  });

  dbIt('un tratamiento concluido no se cambia', async (db) => {
    const sold = await sell(db);
    await db.serviceInstance.update({ where: { id: sold.packageId }, data: { concludedAt: new Date(), concludedById: userId } });
    expect((await rejection(() => change(sold, x1Id, { expectedCreditAmount: 0 })))?.status).toBe(409);
  });

  dbIt('si el monto del resumen ya no coincide, no se guarda nada', async (db) => {
    const sold = await sell(db, { paid: 400 });
    expect(await rejection(() => change(sold, x1Id, { expectedCreditAmount: 100 }))).toEqual({
      status: 409, message: 'Los montos cambiaron, revise el resumen.',
    });
    expect(await snapshot(db, sold)).toMatchObject({ servicePackageId: x3Id, balance: 0, order: { total: 400, status: 'paid' } });
  });
});

describe('la historia que se muestra del paquete', () => {
  dbIt('un cambio con devolución: de qué paquete a cuál, precios, orden y saldo', async (db) => {
    const sold = await sell(db, { paid: 400 });
    await change(sold, x1Id);
    const [event, ...rest] = await getPackageEvents(db, { patientId: sold.patientId });
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      kind: 'package_change',
      serviceInstanceId: sold.packageId,
      paymentOrderId: sold.orderId,
      appointmentId: sold.appointmentIds[0],
      serviceName: `Peel de prueba ${peelId}`,
      createdBy: { id: userId, firstName: 'Recepción', lastName: 'Prueba' },
      packageBefore: { label: 'x3', sessions: 3 },
      packageAfter: { label: 'x1', sessions: 1 },
      finalPriceBefore: 400,
      finalPriceAfter: 180,
      orderTotalBefore: 400,
      orderTotalAfter: 180,
      balanceDelta: 220,
      reasonText: null,
      reverted: false,
    });
  });

  dbIt('un cambio que no mueve saldo también queda en la historia', async (db) => {
    const sold = await sell(db, { pkg: 'x1', sessions: ['reserved'], paid: 180 });
    await change(sold, x3Id);
    // Sin devolución no hay movimiento de saldo que lo cuente...
    expect((await getBalanceMovements(db, sold.patientId)).filter((m) => m.kind === 'package_change_refund')).toEqual([]);
    // ...pero la historia del paquete sí lo dice.
    expect(await getPackageEvents(db, { serviceInstanceId: { in: [sold.packageId] } })).toMatchObject([{
      kind: 'package_change',
      packageBefore: { label: 'x1', sessions: 1 },
      packageAfter: { label: 'x3', sessions: 3 },
      finalPriceBefore: 180,
      finalPriceAfter: 400,
      orderTotalBefore: 180,
      orderTotalAfter: 400,
      balanceDelta: 0,
    }]);
  });

  dbIt('sin orden de pago los totales de la orden van vacíos', async (db) => {
    const sold = await sell(db);
    await change(sold, x1Id);
    expect(await getPackageEvents(db, { patientId: sold.patientId })).toMatchObject([{
      paymentOrderId: null, orderTotalBefore: null, orderTotalAfter: null, balanceDelta: 0,
    }]);
  });
});

describe('reintentos', () => {
  dbIt('reintentar con el mismo identificador no acredita dos veces', async (db) => {
    const sold = await sell(db, { paid: 400 });
    const clientRequestId = requestId();
    const first = await change(sold, x1Id, { clientRequestId, expectedCreditAmount: 220 });
    const retry = await change(sold, x1Id, { clientRequestId, expectedCreditAmount: 220 });
    expect(retry).toEqual({ ...first, replayed: true });
    expect((await snapshot(db, sold)).balance).toBe(220);
  });

  dbIt('el mismo identificador hacia otro paquete no es un reintento', async (db) => {
    const sold = await sell(db);
    const clientRequestId = requestId();
    await change(sold, x1Id, { clientRequestId });
    expect(await rejection(() => change(sold, x6Id, { clientRequestId, expectedCreditAmount: 0 }))).toEqual({
      status: 409, message: 'Esta operación ya se registró con otros datos: recargue la página',
    });
    expect((await snapshot(db, sold)).servicePackageId).toBe(x1Id);
  });

  dbIt('dos personas cambian a la vez desde la misma cita: no queda a medias', async (db) => {
    const sold = await sell(db, { paid: 400 });
    const results = await Promise.allSettled([
      change(sold, x1Id, { expectedCreditAmount: 220 }),
      change(sold, x1Id, { expectedCreditAmount: 220 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await snapshot(db, sold)).toMatchObject({ servicePackageId: x1Id, balance: 220, order: { total: 180, status: 'paid' } });
    expect(await db.serviceInstanceAdjustment.count({ where: { serviceInstanceId: sold.packageId } })).toBe(1);
  });
});
