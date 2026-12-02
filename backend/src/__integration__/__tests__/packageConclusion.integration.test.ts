import { randomUUID } from 'crypto';
import { AppointmentStatus, Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppError } from '../../middlewares/errorHandler';
import {
  concludeServiceInstance,
  ConcludeReason,
  previewConclusion,
  previewConclusionReversal,
  revertConclusion,
} from '../../services/packageAdjustment.service';
import { getPackageEvents } from '../../services/packageHistory.service';
import { getBalanceMovements } from '../../services/patientBalanceHistory.service';
import { paymentOrderService } from '../../services/paymentOrder.service';
import { recalculatePaymentOrder } from '../../services/paymentOrderBalance.service';
import { voidPayment } from '../../services/payments.service';

/**
 * Concluir un tratamiento y deshacerlo, contra PostgreSQL real: qué queda
 * guardado en el paquete, sus sesiones, las citas, la orden de pago y el saldo
 * del paciente, y que dos operaciones simultáneas no devuelven dos veces.
 *
 * Los casos son los del plan (Peel: sesión suelta S/ 180, x3 a S/ 400).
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
const adminId = randomUUID();
const peelId = randomUUID();
const laserId = randomUUID();
const x3Id = randomUUID(); // Peel x3, S/ 400, sesión suelta S/ 180
const laserX1Id = randomUUID(); // Láser x1, S/ 300
const patientIds: string[] = [];

interface Scenario {
  /** Estado de la cita de cada sesión, en orden: sesión 1, 2, 3. */
  sessions?: AppointmentStatus[];
  /** Precio al que se vendió (lista: 400). */
  finalPrice?: number;
  /** Pagado de la orden; null = el paquete no tiene orden de pago. */
  paid?: number | null;
  /** La orden cubre además un Láser de S/ 300. */
  withLaser?: boolean;
}

interface Sold {
  patientId: string;
  packageId: string;
  orderId: string | null;
  paymentId: string | null;
  /** Cita de cada sesión, en el mismo orden que `sessions`. */
  appointmentIds: string[];
}

/** Un x3 vendido, con las citas y los pagos que se pidan. Por defecto: 2 hechas, la 3 reservada, pagado. */
async function sell(db: PrismaClient, scenario: Scenario = {}): Promise<Sold> {
  const sessions = scenario.sessions ?? ['attended', 'attended', 'reserved'];
  const finalPrice = scenario.finalPrice ?? 400;
  const paid = scenario.paid === undefined ? finalPrice : scenario.paid;

  const patientId = randomUUID();
  await db.patient.create({
    data: {
      id: patientId, firstName: 'Paciente', lastName: 'Concluye', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: userId,
    },
  });
  patientIds.push(patientId);

  let orderId: string | null = null;
  let paymentId: string | null = null;
  if (paid !== null) {
    orderId = randomUUID();
    await db.paymentOrder.create({ data: { id: orderId, patientId, totalAmount: 0, createdById: userId } });
  }

  const packageId = randomUUID();
  await db.serviceInstance.create({
    data: {
      id: packageId, patientId, serviceId: peelId, servicePackageId: x3Id, totalSessions: 3,
      originalPrice: 400, finalPrice, discount: 400 - finalPrice,
      unitSessionPrice: 180, unitSessionPriceSource: 'sale',
      paymentOrderId: orderId, createdById: userId,
    },
  });
  if (scenario.withLaser) {
    await db.serviceInstance.create({
      data: {
        patientId, serviceId: laserId, servicePackageId: laserX1Id, totalSessions: 1,
        originalPrice: 300, finalPrice: 300, unitSessionPrice: 300, unitSessionPriceSource: 'sale',
        paymentOrderId: orderId, createdById: userId,
      },
    });
  }

  const appointmentIds: string[] = [];
  for (const [index, status] of sessions.entries()) {
    const appointmentId = randomUUID();
    await db.appointment.create({
      data: {
        id: appointmentId, patientId, status, createdById: userId,
        scheduledDate: new Date(Date.UTC(2026, 11, 10 + index, 15)),
      },
    });
    await db.session.create({ data: { appointmentId, serviceInstanceId: packageId, sessionNumber: index + 1 } });
    appointmentIds.push(appointmentId);
  }

  if (orderId) {
    if (paid) {
      paymentId = randomUUID();
      await db.payment.create({
        data: {
          id: paymentId, patientId, paymentOrderId: orderId, amountPaid: paid,
          paymentMethod: 'cash', paymentType: 'payment_order_payment', createdById: userId,
        },
      });
    }
    await db.$transaction((tx) => recalculatePaymentOrder(tx, orderId!));
  }
  return { patientId, packageId, orderId, paymentId, appointmentIds };
}

const requestId = () => `req-${randomUUID()}`;

/** Concluye con el monto que la vista previa mostró, salvo que se indique otro. */
async function conclude(
  packageId: string,
  overrides: { expectedCreditAmount?: number; clientRequestId?: string; reason?: ConcludeReason; note?: string | null; by?: string } = {},
) {
  const expected = overrides.expectedCreditAmount ?? (await previewConclusion(packageId)).creditAmount;
  return concludeServiceInstance(overrides.by ?? userId, packageId, {
    reason: overrides.reason ?? 'patient_declined',
    note: overrides.note ?? null,
    clientRequestId: overrides.clientRequestId ?? requestId(),
    expectedCreditAmount: new Prisma.Decimal(expected),
  });
}

const revert = (packageId: string, clientRequestId = requestId()) =>
  revertConclusion(adminId, packageId, { reason: 'Clic equivocado', clientRequestId });

/** Lo que rechaza una operación: código y mensaje. */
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
  const activeSessions = await db.session.findMany({
    where: { serviceInstanceId: sold.packageId, deletedAt: null },
    orderBy: { sessionNumber: 'asc' },
  });
  return {
    price: pkg.finalPrice.toNumber(),
    discount: pkg.discount.toNumber(),
    concluded: pkg.concludedAt !== null,
    totalSessions: pkg.totalSessions,
    orderId: pkg.paymentOrderId,
    order: order ? { total: order.totalAmount.toNumber(), status: order.status } : null,
    balance: patient.accountBalance.toNumber(),
    sessions: activeSessions.map((s) => s.sessionNumber),
    appointments: sold.appointmentIds.map((id) => appointments.find((a) => a.id === id)!.status),
  };
}

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await prisma.user.createMany({
    data: [
      { id: userId, email: `${userId}@integracion.test`, passwordHash: 'x', firstName: 'Recepción', lastName: 'Prueba' },
      { id: adminId, email: `${adminId}@integracion.test`, passwordHash: 'x', firstName: 'Admin', lastName: 'Prueba' },
    ],
  });
  await prisma.service.createMany({
    data: [
      { id: peelId, name: `Peel de prueba ${peelId}`, unitPrice: 180 },
      { id: laserId, name: `Láser de prueba ${laserId}`, unitPrice: 300 },
    ],
  });
  await prisma.servicePackage.createMany({
    data: [
      { id: x3Id, serviceId: peelId, sessions: 3, price: 400, unitPrice: 180, label: 'x3', commissionType: 'percentage', commissionRate: 0.05 },
      { id: laserX1Id, serviceId: laserId, sessions: 1, price: 300, unitPrice: 300, label: 'x1', commissionType: 'percentage', commissionRate: 0.05 },
    ],
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  // Primero las conclusiones deshechas: apuntan a la conclusión que deshacen.
  await prisma.serviceInstanceAdjustment.deleteMany({ where: { ...patients, kind: 'conclusion_reversal' } });
  await prisma.serviceInstanceAdjustment.deleteMany({ where: patients });
  await prisma.commission.deleteMany({ where: { serviceInstance: patients } });
  await prisma.payment.deleteMany({ where: patients });
  await prisma.session.deleteMany({ where: { serviceInstance: patients } });
  await prisma.appointment.deleteMany({ where: patients });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.paymentOrder.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: { in: [x3Id, laserX1Id] } } });
  await prisma.service.deleteMany({ where: { id: { in: [peelId, laserId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, adminId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('concluir con devolución a saldo', () => {
  dbIt('x3 pagado con 2 hechas: baja a S/ 360, vuelven S/ 40 a saldo y la sesión 3 se da de baja', async (db) => {
    const sold = await sell(db);
    const preview = await previewConclusion(sold.packageId);
    expect(preview).toMatchObject({
      attendedSessions: 2, totalSessions: 3, unitPrice: 180, unitPriceSource: 'sale', consumedValue: 360,
      finalPriceBefore: 400, finalPriceAfter: 360, creditAmount: 40, noCreditReason: null,
      balanceBefore: 0, balanceAfter: 40, blockers: [],
      paymentOrder: { totalBefore: 400, totalAfter: 360, statusBefore: 'paid', statusAfter: 'paid', paidNet: 400, debtAfter: 0 },
    });
    expect(preview.removedSessions).toEqual([
      expect.objectContaining({ sessionNumber: 3, appointmentStatus: 'reserved', cancelsAppointment: true }),
    ]);
    // La vista previa no guarda nada.
    expect(await snapshot(db, sold)).toMatchObject({ price: 400, concluded: false, balance: 0, sessions: [1, 2, 3] });

    const result = await conclude(sold.packageId);
    expect(result).toMatchObject({ kind: 'early_conclusion', balanceDelta: 40, balanceAfter: 40, finalPriceAfter: 360, replayed: false });

    expect(await snapshot(db, sold)).toEqual({
      price: 360, discount: 40, concluded: true, totalSessions: 3, orderId: sold.orderId,
      order: { total: 360, status: 'paid' },
      balance: 40,
      sessions: [1, 2],
      appointments: ['attended', 'attended', 'cancelled'],
    });

    const removed = await db.session.findFirstOrThrow({ where: { serviceInstanceId: sold.packageId, sessionNumber: 3 } });
    expect(removed).toMatchObject({ deletedById: userId, deleteReason: 'Tratamiento concluido' });

    const pkg = await db.serviceInstance.findUniqueOrThrow({ where: { id: sold.packageId } });
    expect(pkg).toMatchObject({ concludedById: userId, concludeReason: 'El paciente no desea continuar' });

    const adjustment = await db.serviceInstanceAdjustment.findUniqueOrThrow({ where: { id: result.adjustmentId! } });
    expect(adjustment).toMatchObject({
      kind: 'early_conclusion', patientId: sold.patientId, paymentOrderId: sold.orderId, attendedSessions: 2,
      unitPriceSource: 'sale', orderStatusBefore: 'paid', orderStatusAfter: 'paid', reason: 'patient_declined', createdById: userId,
    });
    expect({
      unit: adjustment.unitPriceUsed?.toNumber(),
      price: [adjustment.finalPriceBefore.toNumber(), adjustment.finalPriceAfter.toNumber()],
      total: [adjustment.orderTotalBefore?.toNumber(), adjustment.orderTotalAfter?.toNumber()],
      paid: adjustment.paidNetBefore.toNumber(),
      delta: adjustment.balanceDelta.toNumber(),
      after: adjustment.balanceAfter.toNumber(),
    }).toEqual({ unit: 180, price: [400, 360], total: [400, 360], paid: 400, delta: 40, after: 40 });
  });

  dbIt('la comisión de quien vendió no cambia', async (db) => {
    const sold = await sell(db);
    const commission = await db.commission.create({
      data: {
        salesPersonId: userId, appointmentId: sold.appointmentIds[0], serviceInstanceId: sold.packageId,
        serviceId: peelId, servicePackageId: x3Id, commissionRate: 0.05, baseAmount: 400, commissionAmount: 20,
        status: 'approved',
      },
    });
    expect((await previewConclusion(sold.packageId)).hasCommission).toBe(true);
    await conclude(sold.packageId);
    const after = await db.commission.findUniqueOrThrow({ where: { id: commission.id } });
    expect({ ...after, updatedAt: null }).toEqual({ ...commission, updatedAt: null });
  });

  dbIt('vendido con descuento a S/ 360: se concluye con devolución cero', async (db) => {
    const sold = await sell(db, { finalPrice: 360 });
    const preview = await previewConclusion(sold.packageId);
    expect(preview).toMatchObject({ creditAmount: 0, noCreditReason: 'sessions_cover_price', finalPriceAfter: 360 });
    const result = await conclude(sold.packageId);
    expect(result.balanceDelta).toBe(0);
    expect(await snapshot(db, sold)).toMatchObject({
      price: 360, discount: 40, concluded: true, order: { total: 360, status: 'paid' }, balance: 0, sessions: [1, 2],
    });
    // Una conclusión sin devolución no aparece entre los movimientos del saldo.
    expect(await getBalanceMovements(db, sold.patientId)).toEqual([]);
  });

  dbIt('pagó S/ 300: no vuelve nada y la deuda baja de 100 a 60', async (db) => {
    const sold = await sell(db, { paid: 300 });
    expect(await previewConclusion(sold.packageId)).toMatchObject({
      creditAmount: 0, noCreditReason: 'debt_remains',
      paymentOrder: { debtBefore: 100, debtAfter: 60, statusBefore: 'partial', statusAfter: 'partial' },
    });
    await conclude(sold.packageId);
    expect(await snapshot(db, sold)).toMatchObject({ price: 360, order: { total: 360, status: 'partial' }, balance: 0 });
  });

  dbIt('orden con otro tratamiento (700, pagó 500): lo pagado cubre primero el otro', async (db) => {
    const sold = await sell(db, { withLaser: true, paid: 500 });
    expect(await previewConclusion(sold.packageId)).toMatchObject({
      creditAmount: 0, noCreditReason: 'other_packages_first',
      paymentOrder: { totalBefore: 700, totalAfter: 660, debtBefore: 200, debtAfter: 160, otherPackages: 1 },
    });
    await conclude(sold.packageId);
    expect(await snapshot(db, sold)).toMatchObject({ price: 360, order: { total: 660, status: 'partial' }, balance: 0 });
  });

  dbIt('sin orden de pago: sólo cambian el paquete y sus sesiones', async (db) => {
    const sold = await sell(db, { paid: null });
    expect(await previewConclusion(sold.packageId)).toMatchObject({
      creditAmount: 0, noCreditReason: 'no_payment_order', paymentOrder: null, finalPriceAfter: 360,
    });
    const result = await conclude(sold.packageId);
    expect(await snapshot(db, sold)).toMatchObject({ price: 360, concluded: true, order: null, balance: 0, sessions: [1, 2] });
    const adjustment = await db.serviceInstanceAdjustment.findUniqueOrThrow({ where: { id: result.adjustmentId! } });
    expect(adjustment).toMatchObject({ paymentOrderId: null, orderTotalBefore: null, orderStatusAfter: null });
  });

  dbIt('ninguna sesión hecha y pagado: todo vuelve a saldo y la orden se cancela sin anular el pago', async (db) => {
    const sold = await sell(db, { sessions: ['reserved', 'no_show'] });
    expect(await previewConclusion(sold.packageId)).toMatchObject({
      attendedSessions: 0, finalPriceAfter: 0, creditAmount: 400, paymentOrder: { totalAfter: 0, statusAfter: 'cancelled' },
    });
    await conclude(sold.packageId, { reason: 'other', note: 'Se muda de ciudad' });
    expect(await snapshot(db, sold)).toEqual({
      price: 0, discount: 400, concluded: true, totalSessions: 3, orderId: sold.orderId, // sigue en su orden
      order: { total: 0, status: 'cancelled' },
      balance: 400,
      sessions: [],
      appointments: ['cancelled', 'no_show'], // la inasistencia sigue siendo inasistencia
    });
    const order = await db.paymentOrder.findUniqueOrThrow({ where: { id: sold.orderId! } });
    expect(order).toMatchObject({ cancelledById: userId, cancelReason: 'Tratamiento cancelado: Otro: Se muda de ciudad' });
    expect(order.cancelledAt).not.toBeNull();
    const payment = await db.payment.findUniqueOrThrow({ where: { id: sold.paymentId! } });
    expect(payment.voidedAt).toBeNull(); // ese dinero se cobró: ahora es saldo
  });

  dbIt('una cita reservada que tiene además otro tratamiento no se cancela', async (db) => {
    const sold = await sell(db, { withLaser: true });
    const laser = await db.serviceInstance.findFirstOrThrow({ where: { patientId: sold.patientId, serviceId: laserId } });
    await db.session.create({ data: { appointmentId: sold.appointmentIds[2], serviceInstanceId: laser.id, sessionNumber: 1 } });

    const preview = await previewConclusion(sold.packageId);
    expect(preview.removedSessions).toEqual([expect.objectContaining({ sessionNumber: 3, cancelsAppointment: false })]);
    await conclude(sold.packageId);
    expect(await snapshot(db, sold)).toMatchObject({ sessions: [1, 2], appointments: ['attended', 'attended', 'reserved'] });
    expect(await db.session.count({ where: { appointmentId: sold.appointmentIds[2], deletedAt: null } })).toBe(1);
  });
});

describe('cobrar lo ya hecho de un tratamiento concluido sin orden de pago', () => {
  const pendingBilling = async (patientId: string) =>
    (await paymentOrderService.getOrdersWithoutPaymentOrder(patientId)).map((pkg) => pkg.finalPrice.toNumber());

  dbIt('con sesiones hechas sigue pendiente de cobro, al precio que dejó la conclusión', async (db) => {
    const sold = await sell(db, { paid: null });
    expect(await pendingBilling(sold.patientId)).toEqual([400]);
    await conclude(sold.packageId);
    expect(await pendingBilling(sold.patientId)).toEqual([360]);

    // Y se le puede generar su orden de pago por ese monto.
    const order = await paymentOrderService.createPaymentOrder({
      serviceInstanceIds: [sold.packageId], patientId: sold.patientId, createdById: userId,
    });
    expect(order).toMatchObject({ status: 'pending' });
    expect(order.totalAmount.toNumber()).toBe(360);
    expect(await pendingBilling(sold.patientId)).toEqual([]);
  });

  dbIt('cancelado sin ninguna sesión hecha no queda nada por cobrar', async (db) => {
    const sold = await sell(db, { sessions: ['reserved'], paid: null });
    await conclude(sold.packageId);
    expect(await pendingBilling(sold.patientId)).toEqual([]);
  });

  dbIt('los concluidos antes de este cambio (sin ajuste) siguen fuera, como estaban', async (db) => {
    const sold = await sell(db, { paid: null });
    await db.serviceInstance.update({ where: { id: sold.packageId }, data: { concludedAt: new Date(), concludedById: userId } });
    expect(await pendingBilling(sold.patientId)).toEqual([]);
  });

  dbIt('si la conclusión se deshace vuelve a estar pendiente por su precio completo', async (db) => {
    const sold = await sell(db, { paid: null });
    await conclude(sold.packageId);
    await revert(sold.packageId);
    expect(await pendingBilling(sold.patientId)).toEqual([400]);
  });
});

describe('lo que impide concluir', () => {
  dbIt('una cita en atención con el tratamiento bloquea la conclusión', async (db) => {
    const sold = await sell(db, { sessions: ['attended', 'in_progress'] });
    const message = 'Hay una cita en atención con este tratamiento. Termínela antes de concluir.';
    expect((await previewConclusion(sold.packageId)).blockers).toEqual([message]);
    expect(await rejection(() => conclude(sold.packageId, { expectedCreditAmount: 220 }))).toEqual({ status: 409, message });
    expect(await snapshot(db, sold)).toMatchObject({ price: 400, concluded: false, balance: 0, sessions: [1, 2] });
  });

  dbIt('si el monto del resumen ya no coincide, no se guarda nada', async (db) => {
    const sold = await sell(db);
    expect(await rejection(() => conclude(sold.packageId, { expectedCreditAmount: 133.33 }))).toEqual({
      status: 409, message: 'Los montos cambiaron, revise el resumen.',
    });
    expect(await snapshot(db, sold)).toMatchObject({ price: 400, concluded: false, balance: 0, sessions: [1, 2, 3] });
    expect(await db.serviceInstanceAdjustment.count({ where: { serviceInstanceId: sold.packageId } })).toBe(0);
  });

  dbIt('no se concluye dos veces', async (db) => {
    const sold = await sell(db);
    await conclude(sold.packageId);
    const again = await rejection(() => conclude(sold.packageId, { expectedCreditAmount: 0 }));
    expect(again).toEqual({ status: 409, message: 'Este tratamiento ya fue concluido. Si fue un error, administración puede deshacerlo.' });
    expect((await rejection(() => previewConclusion(sold.packageId)))?.status).toBe(409);
    expect((await snapshot(db, sold)).balance).toBe(40);
  });

  dbIt('un tratamiento con todas sus sesiones hechas no se concluye', async (db) => {
    const sold = await sell(db, { sessions: ['attended', 'attended', 'attended'] });
    expect((await rejection(() => previewConclusion(sold.packageId)))?.message).toMatch(/ya completó todas sus sesiones/);
  });

  dbIt('un tratamiento que no existe responde 404', async () => {
    expect((await rejection(() => previewConclusion(randomUUID())))?.status).toBe(404);
  });
});

describe('reintentos y operaciones simultáneas', () => {
  dbIt('reintentar con el mismo identificador devuelve lo guardado y no acredita dos veces', async (db) => {
    const sold = await sell(db);
    const clientRequestId = requestId();
    const first = await conclude(sold.packageId, { clientRequestId, expectedCreditAmount: 40 });
    // La respuesta se perdió: la pantalla reenvía lo mismo, con el monto que había visto.
    const retry = await conclude(sold.packageId, { clientRequestId, expectedCreditAmount: 40 });
    expect(retry).toEqual({ ...first, replayed: true });
    expect((await snapshot(db, sold)).balance).toBe(40);
    expect(await db.serviceInstanceAdjustment.count({ where: { serviceInstanceId: sold.packageId } })).toBe(1);
  });

  dbIt('un identificador ya usado en otro tratamiento no es un reintento', async (db) => {
    const first = await sell(db);
    const second = await sell(db);
    const clientRequestId = requestId();
    await conclude(first.packageId, { clientRequestId });
    const result = await rejection(() => conclude(second.packageId, { clientRequestId, expectedCreditAmount: 40 }));
    expect(result).toEqual({ status: 409, message: 'Esta operación ya se registró con otros datos: recargue la página' });
    expect(await snapshot(db, second)).toMatchObject({ concluded: false, balance: 0 });
  });

  dbIt('dos envíos simultáneos del mismo formulario acreditan una sola vez', async (db) => {
    const sold = await sell(db);
    const clientRequestId = requestId();
    const results = await Promise.all([
      conclude(sold.packageId, { clientRequestId, expectedCreditAmount: 40 }),
      conclude(sold.packageId, { clientRequestId, expectedCreditAmount: 40 }),
    ].map((p) => p.then((r) => r, (e: AppError) => e)));
    // Uno guarda; el otro encuentra lo guardado (reintento) o el tratamiento ya concluido.
    const saved = results.filter((r) => !(r instanceof Error));
    expect(saved.length).toBeGreaterThanOrEqual(1);
    expect((await snapshot(db, sold)).balance).toBe(40);
    expect(await db.serviceInstanceAdjustment.count({ where: { serviceInstanceId: sold.packageId } })).toBe(1);
  });

  dbIt('dos personas concluyen a la vez: una sola conclusión', async (db) => {
    const sold = await sell(db);
    const results = await Promise.allSettled([
      conclude(sold.packageId, { expectedCreditAmount: 40 }),
      conclude(sold.packageId, { expectedCreditAmount: 40, by: adminId }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ statusCode: 409 });
    expect(await snapshot(db, sold)).toMatchObject({ price: 360, balance: 40, order: { total: 360, status: 'paid' } });
  });

  dbIt('concluir y anular el pago a la vez nunca devuelve dos veces', async (db) => {
    for (let round = 0; round < 4; round += 1) {
      const sold = await sell(db);
      const [concluded, voided] = await Promise.allSettled([
        conclude(sold.packageId, { expectedCreditAmount: 40 }),
        db.$transaction((tx) => voidPayment(tx, sold.paymentId!, adminId, 'Pago mal registrado')),
      ]);
      const after = await snapshot(db, sold);
      const payment = await db.payment.findUniqueOrThrow({ where: { id: sold.paymentId! } });
      if (concluded.status === 'fulfilled') {
        // Ganó la conclusión: el pago ya no se puede anular.
        expect(voided.status).toBe('rejected');
        expect((voided as PromiseRejectedResult).reason.message).toMatch(/ya devolvió S\/ 40\.00 a saldo/);
        expect(payment.voidedAt).toBeNull();
        expect(after).toMatchObject({ concluded: true, balance: 40 });
      } else {
        // Ganó la anulación: ya no hay nada pagado, el resumen cambió y no se concluye.
        expect(voided.status).toBe('fulfilled');
        expect((concluded as PromiseRejectedResult).reason.message).toBe('Los montos cambiaron, revise el resumen.');
        expect(payment.voidedAt).not.toBeNull();
        expect(after).toMatchObject({ concluded: false, balance: 0 });
      }
    }
  }, 60_000);

  dbIt('con devolución hecha, el pago de la orden ya no se anula', async (db) => {
    const sold = await sell(db);
    await conclude(sold.packageId);
    const result = await rejection(() => db.$transaction((tx) => voidPayment(tx, sold.paymentId!, adminId, 'x')));
    expect(result).toEqual({ status: 409, message: 'Esta orden ya devolvió S/ 40.00 a saldo; no se puede anular el pago' });
  });
});

describe('deshacer una conclusión', () => {
  dbIt('la historia del paquete cuenta la conclusión con su cuenta y, después, que se deshizo', async (db) => {
    const sold = await sell(db);
    await conclude(sold.packageId, { reason: 'other', note: 'Se muda a Lima' });

    expect(await getPackageEvents(db, { patientId: sold.patientId })).toMatchObject([{
      kind: 'early_conclusion',
      serviceInstanceId: sold.packageId,
      paymentOrderId: sold.orderId,
      packageBefore: { sessions: 3 },
      packageAfter: { sessions: 3 },
      attendedSessions: 2,
      unitPriceUsed: 180,
      finalPriceBefore: 400,
      finalPriceAfter: 360,
      orderTotalBefore: 400,
      orderTotalAfter: 360,
      balanceDelta: 40,
      reasonText: 'Otro: Se muda a Lima',
      reverted: false,
    }]);

    await revert(sold.packageId);
    // De lo más reciente a lo más antiguo: la conclusión sigue en la historia, marcada como deshecha.
    expect(await getPackageEvents(db, { serviceInstanceId: { in: [sold.packageId] } })).toMatchObject([
      { kind: 'conclusion_reversal', finalPriceBefore: 360, finalPriceAfter: 400, balanceDelta: -40, reasonText: 'Clic equivocado', reverted: false },
      { kind: 'early_conclusion', balanceDelta: 40, reverted: true },
    ]);
  });

  dbIt('devuelve el precio, descuenta el saldo y deja la orden como estaba; no devuelve las sesiones', async (db) => {
    const sold = await sell(db);
    const concluded = await conclude(sold.packageId);

    expect(await previewConclusionReversal(sold.packageId)).toMatchObject({
      finalPriceBefore: 360, finalPriceAfter: 400, creditAmount: 40, balanceBefore: 40, balanceAfter: 0, blockers: [],
      paymentOrder: { totalBefore: 360, totalAfter: 400, statusAfter: 'paid', debtAfter: 0 },
      concludeReason: 'El paciente no desea continuar',
    });

    const result = await revert(sold.packageId);
    expect(result).toMatchObject({ kind: 'conclusion_reversal', balanceDelta: -40, balanceAfter: 0, finalPriceAfter: 400 });

    expect(await snapshot(db, sold)).toEqual({
      price: 400, discount: 0, concluded: false, totalSessions: 3, orderId: sold.orderId,
      order: { total: 400, status: 'paid' },
      balance: 0,
      sessions: [1, 2], // la 3 se vuelve a agendar
      appointments: ['attended', 'attended', 'cancelled'],
    });
    const pkg = await db.serviceInstance.findUniqueOrThrow({ where: { id: sold.packageId } });
    expect(pkg).toMatchObject({ concludedAt: null, concludedById: null, concludeReason: null });

    const reversal = await db.serviceInstanceAdjustment.findUniqueOrThrow({ where: { id: result.adjustmentId! } });
    expect(reversal).toMatchObject({
      kind: 'conclusion_reversal', revertsAdjustmentId: concluded.adjustmentId, reason: 'Clic equivocado', createdById: adminId,
      orderStatusBefore: 'paid', orderStatusAfter: 'paid',
    });
    expect([reversal.orderTotalBefore?.toNumber(), reversal.orderTotalAfter?.toNumber()]).toEqual([360, 400]);

    // Los dos movimientos quedan en el historial del saldo.
    const movements = await getBalanceMovements(db, sold.patientId);
    expect(movements.map((m) => [m.direction, m.amount, m.kind])).toEqual([
      ['out', 40, 'conclusion_reversal'],
      ['in', 40, 'conclusion_refund'],
    ]);
    expect(movements[1].label).toMatch(/^Devolución por tratamiento concluido: Peel de prueba/);
  });

  dbIt('después de deshacer se puede volver a concluir, y esa conclusión es la vigente', async (db) => {
    const sold = await sell(db);
    await conclude(sold.packageId);
    await revert(sold.packageId);
    expect((await rejection(() => revert(sold.packageId)))).toEqual({ status: 409, message: 'Este tratamiento no está concluido' });

    const second = await conclude(sold.packageId);
    expect(second.balanceDelta).toBe(40);
    const again = await revert(sold.packageId);
    const reversal = await db.serviceInstanceAdjustment.findUniqueOrThrow({ where: { id: again.adjustmentId! } });
    expect(reversal.revertsAdjustmentId).toBe(second.adjustmentId);
    expect(await snapshot(db, sold)).toMatchObject({ price: 400, concluded: false, balance: 0, order: { total: 400, status: 'paid' } });
  });

  dbIt('si el saldo devuelto ya se usó, no se puede deshacer', async (db) => {
    const sold = await sell(db);
    await conclude(sold.packageId);
    await db.patient.update({ where: { id: sold.patientId }, data: { accountBalance: 15 } }); // gastó S/ 25
    const message = 'El saldo devuelto ya se usó; no se puede deshacer.';
    expect((await previewConclusionReversal(sold.packageId)).blockers).toEqual([message]);
    expect(await rejection(() => revert(sold.packageId))).toEqual({ status: 409, message });
    expect(await snapshot(db, sold)).toMatchObject({ price: 360, concluded: true, balance: 15, order: { total: 360, status: 'paid' } });
  });

  dbIt('la orden que la conclusión canceló (total cero) vuelve a cobrar', async (db) => {
    const sold = await sell(db, { sessions: ['reserved'] });
    await conclude(sold.packageId);
    expect(await snapshot(db, sold)).toMatchObject({ order: { total: 0, status: 'cancelled' }, balance: 400 });

    expect(await previewConclusionReversal(sold.packageId)).toMatchObject({
      creditAmount: 400, balanceAfter: 0, paymentOrder: { statusBefore: 'cancelled', totalAfter: 400, statusAfter: 'paid' },
    });
    await revert(sold.packageId);
    expect(await snapshot(db, sold)).toMatchObject({
      price: 400, discount: 0, concluded: false, order: { total: 400, status: 'paid' }, balance: 0,
    });
    const order = await db.paymentOrder.findUniqueOrThrow({ where: { id: sold.orderId! } });
    expect(order).toMatchObject({ cancelledAt: null, cancelledById: null, cancelReason: null });
  });

  dbIt('una conclusión con devolución cero se deshace sin condiciones', async (db) => {
    const sold = await sell(db, { finalPrice: 360 });
    await conclude(sold.packageId);
    const result = await revert(sold.packageId);
    expect(result.balanceDelta).toBe(0);
    expect(await snapshot(db, sold)).toMatchObject({ price: 360, discount: 40, concluded: false, balance: 0 });
  });

  dbIt('una conclusión anterior a este historial (sólo la fecha) también se deshace', async (db) => {
    const sold = await sell(db);
    await db.serviceInstance.update({
      where: { id: sold.packageId },
      data: { concludedAt: new Date(), concludedById: userId, concludeReason: 'Concluido anticipadamente' },
    });
    expect(await previewConclusionReversal(sold.packageId)).toMatchObject({ creditAmount: 0, finalPriceAfter: 400, blockers: [] });
    const result = await revert(sold.packageId);
    expect(result).toMatchObject({ adjustmentId: null, balanceDelta: 0 });
    expect(await snapshot(db, sold)).toMatchObject({ price: 400, concluded: false, balance: 0, order: { total: 400, status: 'paid' } });
  });

  dbIt('reintentar deshacer con el mismo identificador no descuenta dos veces', async (db) => {
    const sold = await sell(db);
    await conclude(sold.packageId);
    await db.patient.update({ where: { id: sold.patientId }, data: { accountBalance: 100 } }); // tenía más saldo
    const clientRequestId = requestId();
    const first = await revert(sold.packageId, clientRequestId);
    const retry = await revert(sold.packageId, clientRequestId);
    expect(retry).toEqual({ ...first, replayed: true });
    expect((await snapshot(db, sold)).balance).toBe(60);
  });
});
