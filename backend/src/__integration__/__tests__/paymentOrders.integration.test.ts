import { randomUUID } from 'crypto';
import { PaymentMethod, PaymentType, Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { getOrderPaidNet, recalculatePaymentOrder } from '../../services/paymentOrderBalance.service';
import {
  correctPayment,
  lockOrderForPayment,
  settleNewPayment,
  validateNewPayment,
  voidPayment,
  voidPaymentInTx,
} from '../../services/payments.service';
import { setNegotiatedPrice } from '../../services/serviceInstancePricing.service';
import { paymentOrderService } from '../../services/paymentOrder.service';
import { previewSettlement, settleDebts } from '../../services/debtSettlement.service';
import { AppError } from '../../middlewares/errorHandler';

/**
 * Órdenes de pago y pagos contra PostgreSQL real: el recálculo único, las
 * reglas de registrar y anular pagos, y los candados del precio pactado. Lo que
 * importa aquí son los bloqueos y lo que queda escrito, que con dobles no se ve.
 *
 * Necesitan DATABASE_URL de una base migrada. Los datos de apoyo se crean con
 * ids al azar y se borran al final. Sin conexión se saltan y lo dicen; en CI
 * (variable CI) fallan.
 *
 * PaymentOrderService usa el cliente de la aplicación (config/database): aquí
 * se sustituye por el de la prueba, que corre como dueño de la base.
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
const serviceId = randomUUID();
const packageId = randomUUID();
const patientIds: string[] = [];

/** Paciente nuevo por prueba: su saldo y sus órdenes no se mezclan con las de otra. */
async function newPatient(db: PrismaClient, accountBalance = 0): Promise<string> {
  const id = randomUUID();
  await db.patient.create({
    data: {
      id, firstName: 'Paciente', lastName: 'Pagos', sex: 'F', accountBalance,
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: userId,
    },
  });
  patientIds.push(id);
  return id;
}

/** Un x3 recién vendido. */
const sell = (db: PrismaClient, patientId: string, finalPrice = 400) =>
  db.serviceInstance.create({
    data: {
      patientId, serviceId, servicePackageId: packageId, totalSessions: 3,
      originalPrice: 400, discount: 400 - finalPrice, finalPrice,
      unitSessionPrice: 180, unitSessionPriceSource: 'sale', createdById: userId,
    },
  });

/** Paciente con una orden de pago por uno o varios paquetes (S/ 400 cada uno por defecto). */
async function billed(db: PrismaClient, prices: number[] = [400], accountBalance = 0) {
  const patientId = await newPatient(db, accountBalance);
  const packages = [];
  for (const price of prices) packages.push(await sell(db, patientId, price));
  const order = await paymentOrderService.createPaymentOrder({
    serviceInstanceIds: packages.map((p) => p.id), patientId, createdById: userId,
  });
  return { patientId, orderId: order.id, packages };
}

/** Lo que hace POST /payments, sin la capa HTTP. */
const pay = (
  db: PrismaClient,
  input: { patientId: string; paymentOrderId?: string | null; amountPaid: number; paymentMethod?: PaymentMethod; paymentType?: PaymentType },
) =>
  db.$transaction(async (tx) => {
    const payment = validateNewPayment({ paymentMethod: 'yape', paymentType: 'payment_order_payment', ...input });
    await lockOrderForPayment(tx, payment);
    const created = await tx.payment.create({
      data: {
        patientId: payment.patientId, paymentOrderId: payment.paymentOrderId, amountPaid: payment.amount,
        paymentMethod: payment.paymentMethod, paymentType: payment.paymentType, createdById: userId,
      },
    });
    await settleNewPayment(tx, payment);
    return created;
  });

/** Un abono de saldo o una reserva, como los crean sus propios caminos (suman al saldo). */
async function credit(db: PrismaClient, patientId: string, amount: number, paymentType: 'account_credit' | 'reservation') {
  let appointmentId: string | null = null;
  if (paymentType === 'reservation') {
    appointmentId = (await db.appointment.create({ data: { patientId, scheduledDate: new Date(), createdById: userId } })).id;
  }
  const payment = await db.payment.create({
    data: { patientId, appointmentId, amountPaid: amount, paymentMethod: 'cash', paymentType, createdById: userId },
  });
  await db.patient.update({ where: { id: patientId }, data: { accountBalance: { increment: amount } } });
  return payment;
}

const voidIt = (db: PrismaClient, paymentId: string) =>
  db.$transaction((tx) => voidPayment(tx, paymentId, userId, 'Prueba'));

const correct = (
  db: PrismaClient,
  paymentId: string,
  input: { amountPaid: unknown; paymentMethod: unknown; notes?: unknown; reason?: string },
) =>
  db.$transaction((tx) => correctPayment(tx, paymentId, userId, { reason: 'Era con tarjeta', ...input }));

const orderOf = (db: PrismaClient, id: string) => db.paymentOrder.findUniqueOrThrow({ where: { id } });
const statusOf = async (db: PrismaClient, id: string) => (await orderOf(db, id)).status;
const balanceOf = async (db: PrismaClient, patientId: string) =>
  (await db.patient.findUniqueOrThrow({ where: { id: patientId } })).accountBalance.toFixed(2);

/** Una devolución a saldo ya registrada sobre la orden (lo que escribirá «Concluir tratamiento»). */
const refund = (db: PrismaClient, target: { patientId: string; orderId: string; packages: { id: string }[] }, amount: number) =>
  db.serviceInstanceAdjustment.create({
    data: {
      serviceInstanceId: target.packages[0].id, patientId: target.patientId, paymentOrderId: target.orderId,
      kind: 'early_conclusion', servicePackageIdBefore: packageId, servicePackageIdAfter: packageId,
      totalSessionsBefore: 3, totalSessionsAfter: 3, finalPriceBefore: 400, finalPriceAfter: 400 - amount,
      discountBefore: 0, discountAfter: amount, orderTotalBefore: 400, orderTotalAfter: 400 - amount,
      orderStatusBefore: 'paid', orderStatusAfter: 'paid', attendedSessions: 2, unitPriceUsed: 180, unitPriceSource: 'sale',
      paidNetBefore: 400, balanceDelta: amount, balanceAfter: amount, reason: 'Prueba',
      createdById: userId, clientRequestId: randomUUID(),
    },
  });

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  await prisma.user.create({
    data: { id: userId, email: `${userId}@integracion.test`, passwordHash: 'x', firstName: 'Caja', lastName: 'Prueba' },
  });
  await prisma.service.create({
    data: { id: serviceId, name: `Servicio de prueba ${serviceId}`, unitPrice: 180 },
  });
  await prisma.servicePackage.create({ data: { id: packageId, serviceId, sessions: 3, price: 400, unitPrice: 180, label: 'x3', commissionType: 'percentage', commissionRate: 0.05 } });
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
  await prisma.servicePackage.deleteMany({ where: { id: packageId } });
  await prisma.service.deleteMany({ where: { id: serviceId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
}, 30_000);

describe('recálculo único de la orden de pago', () => {
  dbIt('la orden nace con el total de sus paquetes y pendiente', async (db) => {
    const { orderId } = await billed(db, [400, 250]);
    const order = await orderOf(db, orderId);
    expect([order.totalAmount.toFixed(2), order.status]).toEqual(['650.00', 'pending']);
  });

  dbIt('pendiente -> parcial -> pagada según lo pagado', async (db) => {
    const { patientId, orderId } = await billed(db);
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 150 });
    expect(await statusOf(db, orderId)).toBe('partial');
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 250 });
    expect(await statusOf(db, orderId)).toBe('paid');
  });

  dbIt('un pago anulado deja de contar: la orden vuelve a parcial y luego a pendiente', async (db) => {
    const { patientId, orderId } = await billed(db);
    const first = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 150 });
    const second = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 250 });
    await voidIt(db, second.id);
    expect(await statusOf(db, orderId)).toBe('partial');
    await voidIt(db, first.id);
    expect(await statusOf(db, orderId)).toBe('pending');
    expect((await getOrderPaidNet(db, orderId)).toFixed(2)).toBe('0.00');
  });

  dbIt('recalcular con pagos anulados no deja la orden como pagada (lo hacía la versión que llama la pantalla)', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400 });
    await voidIt(db, payment.id);
    await paymentOrderService.updatePaymentOrderStatus(orderId);
    expect(await statusOf(db, orderId)).toBe('pending');
  });

  dbIt('no se acepta pagar más de lo que falta', async (db) => {
    const { patientId, orderId } = await billed(db);
    const overpay = (amountPaid: number) => pay(db, { patientId, paymentOrderId: orderId, amountPaid });

    await expect(overpay(500)).rejects.toMatchObject({
      statusCode: 409, message: expect.stringMatching(/supera lo que falta pagar de la orden \(S\/ 400\.00\)/),
    });
    await overpay(150);
    await expect(overpay(250.01)).rejects.toMatchObject({
      statusCode: 409, message: expect.stringMatching(/S\/ 250\.00/),
    });
    await overpay(250); // justo lo que falta
    expect(await statusOf(db, orderId)).toBe('paid');
    await expect(overpay(1)).rejects.toMatchObject({
      statusCode: 409, message: 'Esta orden de pago ya está pagada: no admite más pagos',
    });
    expect(await db.payment.count({ where: { paymentOrderId: orderId } })).toBe(2);
  });

  dbIt('una orden vieja pagada de más (de antes de esta regla) sigue pagada', async (db) => {
    const { patientId, orderId } = await billed(db);
    await db.payment.create({
      data: { patientId, paymentOrderId: orderId, amountPaid: 500, paymentMethod: 'cash', paymentType: 'payment_order_payment', createdById: userId },
    });
    await paymentOrderService.updatePaymentOrderStatus(orderId);
    expect(await statusOf(db, orderId)).toBe('paid');
  });

  dbIt('corrige un total guardado que ya no coincide con sus paquetes', async (db) => {
    const { orderId } = await billed(db, [400, 250]);
    await db.paymentOrder.update({ where: { id: orderId }, data: { totalAmount: 999, status: 'paid' } });
    const result = await db.$transaction((tx) => recalculatePaymentOrder(tx, orderId));
    expect([result.totalAmount.toFixed(2), result.status, result.changed]).toEqual(['650.00', 'pending', true]);
    const order = await orderOf(db, orderId);
    expect([order.totalAmount.toFixed(2), order.status]).toEqual(['650.00', 'pending']);
  });

  dbIt('una orden cancelada no revive', async (db) => {
    const { orderId } = await billed(db);
    await db.paymentOrder.update({ where: { id: orderId }, data: { status: 'cancelled' } });
    const result = await db.$transaction((tx) => recalculatePaymentOrder(tx, orderId));
    expect([result.status, result.changed]).toEqual(['cancelled', false]);
    expect(await statusOf(db, orderId)).toBe('cancelled');
  });

  dbIt('una orden que se quedó sin paquetes conserva su total', async (db) => {
    const { orderId, packages } = await billed(db);
    await db.serviceInstance.update({ where: { id: packages[0].id }, data: { paymentOrderId: null } });
    const result = await db.$transaction((tx) => recalculatePaymentOrder(tx, orderId));
    expect([result.totalAmount.toFixed(2), result.status]).toEqual(['400.00', 'pending']);
  });

  dbIt('una orden de S/ 0.00 (servicio gratuito) queda pagada: no debe nada', async (db) => {
    const { orderId } = await billed(db, [0]);
    const order = await orderOf(db, orderId);
    expect([order.totalAmount.toFixed(2), order.status]).toEqual(['0.00', 'paid']);
  });

  dbIt('lo ya devuelto a saldo se descuenta de lo pagado', async (db) => {
    const target = await billed(db);
    await pay(db, { patientId: target.patientId, paymentOrderId: target.orderId, amountPaid: 400 });
    await refund(db, target, 40);
    expect((await getOrderPaidNet(db, target.orderId)).toFixed(2)).toBe('360.00');
    // Con el paquete todavía a S/ 400 la orden vuelve a deber S/ 40.
    const result = await db.$transaction((tx) => recalculatePaymentOrder(tx, target.orderId));
    expect(result.status).toBe('partial');
  });

  dbIt('la orden no existe: 404', async (db) => {
    await expect(db.$transaction((tx) => recalculatePaymentOrder(tx, randomUUID()))).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('registrar pago', () => {
  dbIt('con saldo a favor: descuenta el saldo y cuenta como pagado', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 500);
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'account_credit' });
    expect(await balanceOf(db, patientId)).toBe('100.00');
    expect(await statusOf(db, orderId)).toBe('paid');
  });

  dbIt('con saldo insuficiente: 409 con el saldo disponible y no queda nada guardado', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 100);
    await expect(pay(db, { patientId, paymentOrderId: orderId, amountPaid: 150, paymentMethod: 'account_credit' }))
      .rejects.toMatchObject({ statusCode: 409, message: 'El saldo disponible es S/ 100.00' });
    expect(await balanceOf(db, patientId)).toBe('100.00');
    expect(await db.payment.count({ where: { paymentOrderId: orderId } })).toBe(0);
    expect(await statusOf(db, orderId)).toBe('pending');
  });

  dbIt('dos pagos simultáneos con el mismo saldo: pasa uno y el otro recibe 409', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 100);
    const attempt = () => pay(db, { patientId, paymentOrderId: orderId, amountPaid: 80, paymentMethod: 'account_credit' });
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason).toMatchObject({ statusCode: 409 });
    expect(await balanceOf(db, patientId)).toBe('20.00');
    expect((await getOrderPaidNet(db, orderId)).toFixed(2)).toBe('80.00');
  });

  dbIt('la orden es de otro paciente: 400', async (db) => {
    const { orderId } = await billed(db);
    const other = await newPatient(db);
    await expect(pay(db, { patientId: other, paymentOrderId: orderId, amountPaid: 100 }))
      .rejects.toMatchObject({ statusCode: 400, message: 'La orden de pago no es de este paciente' });
  });

  dbIt('la orden está cancelada: 409', async (db) => {
    const { patientId, orderId } = await billed(db);
    await db.paymentOrder.update({ where: { id: orderId }, data: { status: 'cancelled' } });
    await expect(pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 })).rejects.toMatchObject({ statusCode: 409 });
  });

  dbIt('la orden no existe: 404', async (db) => {
    const patientId = await newPatient(db);
    await expect(pay(db, { patientId, paymentOrderId: randomUUID(), amountPaid: 100 })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('anular pago', () => {
  dbIt('el detalle de la orden trae el motivo y quién anuló cada pago', async (db) => {
    const { patientId, orderId } = await billed(db, [400]);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100, paymentMethod: 'cash' });
    await voidIt(db, payment.id);
    const order = await paymentOrderService.getPaymentOrderById(orderId);
    const voided = order.payments?.find((p) => p.id === payment.id);
    expect(voided).toMatchObject({ voidReason: 'Prueba', voidedBy: { id: userId } });
    expect(voided.voidedAt).not.toBeNull();
  });

  dbIt('un pago hecho con saldo devuelve el saldo', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 400);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'account_credit' });
    await voidIt(db, payment.id);
    expect(await balanceOf(db, patientId)).toBe('400.00');
    expect(await statusOf(db, orderId)).toBe('pending');
  });

  dbIt('anular un abono de saldo descuenta ese saldo (antes se quedaba)', async (db) => {
    const patientId = await newPatient(db);
    const deposit = await credit(db, patientId, 500, 'account_credit');
    await voidIt(db, deposit.id);
    expect(await balanceOf(db, patientId)).toBe('0.00');
  });

  dbIt('un abono cuyo saldo ya se gastó no se puede anular: 409 y nada cambia', async (db) => {
    const { patientId, orderId } = await billed(db);
    const deposit = await credit(db, patientId, 500, 'account_credit');
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'account_credit' });

    await expect(voidIt(db, deposit.id)).rejects.toMatchObject({
      statusCode: 409, message: 'El saldo de este abono ya se usó; no se puede anular',
    });
    expect(await balanceOf(db, patientId)).toBe('100.00');
    expect((await db.payment.findUniqueOrThrow({ where: { id: deposit.id } })).voidedAt).toBeNull();
  });

  dbIt('una reserva cuyo saldo ya se gastó no se puede anular: 409 (antes era un error 500)', async (db) => {
    const { patientId, orderId } = await billed(db);
    const reservation = await credit(db, patientId, 50, 'reservation');
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 50, paymentMethod: 'account_credit' });

    await expect(voidIt(db, reservation.id)).rejects.toMatchObject({
      statusCode: 409, message: 'El saldo de esta reserva ya se usó; no se puede anular',
    });
  });

  dbIt('una reserva con su saldo intacto se anula y descuenta el saldo', async (db) => {
    const patientId = await newPatient(db);
    const reservation = await credit(db, patientId, 50, 'reservation');
    await voidIt(db, reservation.id);
    expect(await balanceOf(db, patientId)).toBe('0.00');
  });

  dbIt('un pago ya anulado no se anula otra vez', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 400);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'account_credit' });
    await voidIt(db, payment.id);
    await expect(voidIt(db, payment.id)).rejects.toMatchObject({ statusCode: 409, message: 'El pago ya fue anulado' });
    expect(await balanceOf(db, patientId)).toBe('400.00');
  });

  dbIt('dos anulaciones simultáneas del mismo pago devuelven el saldo una sola vez', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 400);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'account_credit' });
    const results = await Promise.allSettled([voidIt(db, payment.id), voidIt(db, payment.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await balanceOf(db, patientId)).toBe('400.00');
  });

  dbIt('si la orden ya devolvió dinero a saldo, sus pagos no se anulan: crearía dinero', async (db) => {
    const target = await billed(db);
    const payment = await pay(db, { patientId: target.patientId, paymentOrderId: target.orderId, amountPaid: 400 });
    await refund(db, target, 40);

    await expect(voidIt(db, payment.id)).rejects.toMatchObject({
      statusCode: 409, message: 'Esta orden ya devolvió S/ 40.00 a saldo; no se puede anular el pago',
    });
    await expect(paymentOrderService.voidPaymentOrderWithPayments(target.orderId, userId, 'Prueba'))
      .rejects.toMatchObject({ statusCode: 409 });
    expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).voidedAt).toBeNull();
    expect(await statusOf(db, target.orderId)).toBe('paid');
  });

  dbIt('el pago no existe: 404', async (db) => {
    await expect(voidIt(db, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
    await expect(db.$transaction((tx) => voidPaymentInTx(tx, randomUUID(), userId, 'Prueba'))).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('corregir pago', () => {
  const paymentOf = (db: PrismaClient, id: string) => db.payment.findUniqueOrThrow({ where: { id } });
  /** Los pagos de la orden que siguen contando. */
  const livePayments = (db: PrismaClient, orderId: string) =>
    db.payment.findMany({ where: { paymentOrderId: orderId, voidedAt: null } });

  dbIt('mismo monto con otro método en una orden pagada: la orden sigue pagada', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'cash' });

    const result = await correct(db, payment.id, { amountPaid: 400, paymentMethod: 'card' });

    expect(result.voidedPaymentId).toBe(payment.id);
    expect(await statusOf(db, orderId)).toBe('paid');
    const live = await livePayments(db, orderId);
    expect(live.map((p) => [p.id, p.paymentMethod, p.amountPaid.toFixed(2)])).toEqual([[result.paymentId, 'card', '400.00']]);
    expect((await paymentOf(db, payment.id)).voidedAt).not.toBeNull();
    expect(await balanceOf(db, patientId)).toBe('0.00');
  });

  dbIt('a un monto menor: la orden queda parcial con lo que falta', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400 });

    await correct(db, payment.id, { amountPaid: 250, paymentMethod: 'yape' });

    expect(await statusOf(db, orderId)).toBe('partial');
    expect((await db.$transaction((tx) => getOrderPaidNet(tx, orderId))).toFixed(2)).toBe('250.00');
    // Falta S/ 150.00: se puede pagar eso y no más.
    await expect(pay(db, { patientId, paymentOrderId: orderId, amountPaid: 150.01 })).rejects.toMatchObject({ statusCode: 409 });
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 150 });
    expect(await statusOf(db, orderId)).toBe('paid');
  });

  dbIt('por encima de lo que debe la orden: 409 y el original sigue sin anular', async (db) => {
    const { patientId, orderId } = await billed(db);
    const first = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 });
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 200 });

    // Sin el original faltan S/ 200.00.
    await expect(correct(db, first.id, { amountPaid: 200.01, paymentMethod: 'yape' })).rejects.toMatchObject({ statusCode: 409 });

    const original = await paymentOf(db, first.id);
    expect(original).toMatchObject({ voidedAt: null, voidReason: null });
    expect(await livePayments(db, orderId)).toHaveLength(2);
    expect(await statusOf(db, orderId)).toBe('partial');
  });

  dbIt('un pago hecho con saldo a favor no se corrige: 400 y nada cambia', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 400);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'account_credit' });

    await expect(correct(db, payment.id, { amountPaid: 300, paymentMethod: 'cash' })).rejects.toMatchObject({
      statusCode: 400, message: 'Un pago hecho con saldo a favor no se corrige: anúlelo y regístrelo de nuevo',
    });

    expect((await paymentOf(db, payment.id)).voidedAt).toBeNull();
    expect(await balanceOf(db, patientId)).toBe('0.00');
    expect(await statusOf(db, orderId)).toBe('paid');
  });

  dbIt('el pago corregido no puede ser con saldo a favor: 400', async (db) => {
    const { patientId, orderId } = await billed(db, [400], 400);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400 });

    await expect(correct(db, payment.id, { amountPaid: 400, paymentMethod: 'account_credit' })).rejects.toMatchObject({
      statusCode: 400, message: 'El pago corregido no puede ser con saldo a favor',
    });
    expect((await paymentOf(db, payment.id)).voidedAt).toBeNull();
    expect(await balanceOf(db, patientId)).toBe('400.00');
  });

  dbIt('sólo pagos de una orden: un abono de saldo da 400', async (db) => {
    const patientId = await newPatient(db);
    const topUp = await credit(db, patientId, 100, 'account_credit');

    await expect(correct(db, topUp.id, { amountPaid: 80, paymentMethod: 'cash' })).rejects.toMatchObject({
      statusCode: 400, message: 'Sólo se corrigen pagos de una orden de pago',
    });
    expect((await paymentOf(db, topUp.id)).voidedAt).toBeNull();
    expect(await balanceOf(db, patientId)).toBe('100.00');
  });

  dbIt('igual al original: 400', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 });

    await expect(correct(db, payment.id, { amountPaid: '100.00', paymentMethod: 'yape' })).rejects.toMatchObject({
      statusCode: 400, message: 'El pago corregido es igual al original',
    });
    expect((await paymentOf(db, payment.id)).voidedAt).toBeNull();
  });

  dbIt('un pago ya anulado: 409; uno que no existe: 404', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 });
    await voidIt(db, payment.id);

    await expect(correct(db, payment.id, { amountPaid: 80, paymentMethod: 'cash' })).rejects.toMatchObject({
      statusCode: 409, message: 'El pago ya fue anulado',
    });
    await expect(correct(db, randomUUID(), { amountPaid: 80, paymentMethod: 'cash' })).rejects.toMatchObject({ statusCode: 404 });
    expect(await livePayments(db, orderId)).toHaveLength(0);
  });

  dbIt('si la orden ya devolvió dinero a saldo: 409 y el pago queda como estaba', async (db) => {
    const target = await billed(db);
    const payment = await pay(db, { patientId: target.patientId, paymentOrderId: target.orderId, amountPaid: 400 });
    await refund(db, target, 40);

    await expect(correct(db, payment.id, { amountPaid: 400, paymentMethod: 'card' })).rejects.toMatchObject({ statusCode: 409 });
    expect((await paymentOf(db, payment.id)).voidedAt).toBeNull();
    expect(await livePayments(db, target.orderId)).toHaveLength(1);
  });

  dbIt('el pago nuevo conserva la fecha y los comprobantes; el original queda anulado con el motivo', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'cash' });
    const paymentDate = new Date('2026-03-14T20:30:00.000Z');
    const receiptUrls = ['/uploads/a.jpg', '/uploads/b.jpg'];
    await db.payment.update({
      where: { id: payment.id },
      data: { paymentDate, receiptUrl: receiptUrls[0], receiptUrls, notes: 'Nota original' },
    });

    const result = await correct(db, payment.id, { amountPaid: 400, paymentMethod: 'transfer', reason: 'Fue transferencia' });

    const created = await paymentOf(db, result.paymentId);
    expect(created).toMatchObject({
      patientId, paymentOrderId: orderId, appointmentId: null, paymentType: 'payment_order_payment', paymentMethod: 'transfer',
      receiptUrl: receiptUrls[0], receiptUrls, notes: 'Nota original', createdById: userId, voidedAt: null,
    });
    expect(created.paymentDate.toISOString()).toBe(paymentDate.toISOString());
    const original = await paymentOf(db, payment.id);
    expect(original).toMatchObject({ voidReason: 'Corrección: Fue transferencia', voidedById: userId });
    expect(original.voidedAt).not.toBeNull();

    // Con nota nueva, se guarda la nueva (sin espacios alrededor).
    const again = await correct(db, result.paymentId, { amountPaid: 300, paymentMethod: 'transfer', notes: '  Nota corregida  ' });
    expect((await paymentOf(db, again.paymentId)).notes).toBe('Nota corregida');

    // Una nota enviada vacía borra la del original: podía hablar del monto errado.
    const cleared = await correct(db, again.paymentId, { amountPaid: 250, paymentMethod: 'transfer', notes: '   ' });
    expect((await paymentOf(db, cleared.paymentId)).notes).toBeNull();
  });

  dbIt('dos correcciones simultáneas del mismo pago: pasa una sola', async (db) => {
    const { patientId, orderId } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 400, paymentMethod: 'cash' });

    const results = await Promise.allSettled([
      correct(db, payment.id, { amountPaid: 400, paymentMethod: 'card' }),
      correct(db, payment.id, { amountPaid: 300, paymentMethod: 'yape' }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { statusCode: 409, message: 'El pago ya fue anulado' } });
    expect(await livePayments(db, orderId)).toHaveLength(1);
    expect(await db.payment.count({ where: { paymentOrderId: orderId } })).toBe(2);
  });
});

describe('anular o cancelar la orden entera', () => {
  dbIt('anular: anula sus pagos, devuelve el saldo usado, suelta los paquetes y la cancela', async (db) => {
    const { patientId, orderId, packages } = await billed(db, [400], 150);
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 150, paymentMethod: 'account_credit' });
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 250 });

    const cancelled = await paymentOrderService.voidPaymentOrderWithPayments(orderId, userId, 'Se cobró dos veces');

    expect([cancelled.status, cancelled.cancelReason]).toEqual(['cancelled', 'Se cobró dos veces']);
    expect(await db.payment.count({ where: { paymentOrderId: orderId, voidedAt: null } })).toBe(0);
    expect(await balanceOf(db, patientId)).toBe('150.00');
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: packages[0].id } })).paymentOrderId).toBeNull();
    await expect(paymentOrderService.voidPaymentOrderWithPayments(orderId, userId, 'Otra vez'))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  dbIt('cancelar: sólo sin pagos', async (db) => {
    const withPayment = await billed(db);
    await pay(db, { patientId: withPayment.patientId, paymentOrderId: withPayment.orderId, amountPaid: 100 });
    await expect(paymentOrderService.cancelPaymentOrder(withPayment.orderId)).rejects.toMatchObject({ statusCode: 400 });
    expect(await statusOf(db, withPayment.orderId)).toBe('partial');

    const clean = await billed(db);
    expect((await paymentOrderService.cancelPaymentOrder(clean.orderId)).status).toBe('cancelled');
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: clean.packages[0].id } })).paymentOrderId).toBeNull();
  });
});

describe('precio pactado de un paquete vendido', () => {
  const setPrice = (db: PrismaClient, serviceInstanceId: string, patientId: string, finalPrice: unknown) =>
    db.$transaction((tx) => setNegotiatedPrice(tx, { serviceInstanceId, patientId, finalPrice }));
  const LOCKED = { statusCode: 409, message: expect.stringMatching(/ya no se puede cambiar/) };

  dbIt('antes de empezar se puede: guarda precio y descuento y recalcula la orden', async (db) => {
    const { patientId, orderId, packages } = await billed(db, [400, 250]);
    expect(await setPrice(db, packages[0].id, patientId, 360)).toBe(true);

    const instance = await db.serviceInstance.findUniqueOrThrow({ where: { id: packages[0].id } });
    expect([instance.finalPrice.toFixed(2), instance.discount.toFixed(2), instance.originalPrice.toFixed(2)])
      .toEqual(['360.00', '40.00', '400.00']);
    expect((await orderOf(db, orderId)).totalAmount.toFixed(2)).toBe('610.00');
  });

  dbIt('sin orden de pago también se puede', async (db) => {
    const patientId = await newPatient(db);
    const instance = await sell(db, patientId);
    await setPrice(db, instance.id, patientId, '350.50');
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: instance.id } })).finalPrice.toFixed(2)).toBe('350.50');
  });

  dbIt('con un pago en su orden ya no se puede', async (db) => {
    const { patientId, orderId, packages } = await billed(db);
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 });
    await expect(setPrice(db, packages[0].id, patientId, 100)).rejects.toMatchObject(LOCKED);
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: packages[0].id } })).finalPrice.toFixed(2)).toBe('400.00');
    expect((await orderOf(db, orderId)).totalAmount.toFixed(2)).toBe('400.00');
  });

  dbIt('si el pago se anuló, vuelve a poderse', async (db) => {
    const { patientId, orderId, packages } = await billed(db);
    const payment = await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 });
    await voidIt(db, payment.id);
    expect(await setPrice(db, packages[0].id, patientId, 380)).toBe(true);
  });

  dbIt('con una sesión realizada ya no se puede', async (db) => {
    const patientId = await newPatient(db);
    const instance = await sell(db, patientId);
    const appointment = await db.appointment.create({
      data: { patientId, scheduledDate: new Date(), createdById: userId, status: 'attended' },
    });
    await db.session.create({ data: { appointmentId: appointment.id, serviceInstanceId: instance.id, sessionNumber: 1 } });
    await expect(setPrice(db, instance.id, patientId, 100)).rejects.toMatchObject(LOCKED);
  });

  dbIt('una sesión agendada pero no realizada no lo impide', async (db) => {
    const patientId = await newPatient(db);
    const instance = await sell(db, patientId);
    const appointment = await db.appointment.create({ data: { patientId, scheduledDate: new Date(), createdById: userId } });
    await db.session.create({ data: { appointmentId: appointment.id, serviceInstanceId: instance.id, sessionNumber: 1 } });
    expect(await setPrice(db, instance.id, patientId, 380)).toBe(true);
  });

  dbIt('con comisión ya no se puede; con una cancelada por deshacer la atención, sí', async (db) => {
    const patientId = await newPatient(db);
    const instance = await sell(db, patientId);
    const appointment = await db.appointment.create({ data: { patientId, scheduledDate: new Date(), createdById: userId } });
    const commission = await db.commission.create({
      data: {
        salesPersonId: userId, appointmentId: appointment.id, serviceInstanceId: instance.id, serviceId,
        servicePackageId: packageId, commissionRate: 0.05, baseAmount: 400, commissionAmount: 20,
      },
    });
    await expect(setPrice(db, instance.id, patientId, 100)).rejects.toMatchObject(LOCKED);

    await db.commission.update({
      where: { id: commission.id }, data: { status: 'cancelled', systemCancelReason: 'appointment_reverted' },
    });
    expect(await setPrice(db, instance.id, patientId, 380)).toBe(true);
  });

  dbIt('con un ajuste o ya concluido no se puede', async (db) => {
    const adjusted = await billed(db);
    await refund(db, adjusted, 40);
    await expect(setPrice(db, adjusted.packages[0].id, adjusted.patientId, 100)).rejects.toMatchObject(LOCKED);

    const patientId = await newPatient(db);
    const concluded = await sell(db, patientId);
    await db.serviceInstance.update({ where: { id: concluded.id }, data: { concludedAt: new Date() } });
    await expect(setPrice(db, concluded.id, patientId, 100)).rejects.toMatchObject(LOCKED);
  });

  dbIt('reenviar el mismo precio no choca con el candado', async (db) => {
    const { patientId, orderId, packages } = await billed(db);
    await pay(db, { patientId, paymentOrderId: orderId, amountPaid: 100 });
    expect(await setPrice(db, packages[0].id, patientId, 400)).toBe(false);
    expect(await setPrice(db, packages[0].id, patientId, '400.00')).toBe(false);
  });

  dbIt('el paquete es de otro paciente: 400', async (db) => {
    const { packages } = await billed(db);
    const other = await newPatient(db);
    await expect(setPrice(db, packages[0].id, other, 100)).rejects.toMatchObject({ statusCode: 400 });
  });

  for (const [what, value] of [['negativo', -1], ['con milésimas', 10.005], ['que no es número', 'abc']] as const) {
    dbIt(`rechaza un precio ${what}`, async (db) => {
      const patientId = await newPatient(db);
      const instance = await sell(db, patientId);
      await expect(setPrice(db, instance.id, patientId, value)).rejects.toMatchObject({ statusCode: 400 });
    });
  }
});

describe('generar la orden de pago con precios pactados', () => {
  dbIt('los precios y la orden se guardan juntos, con el total ya recalculado', async (db) => {
    const patientId = await newPatient(db);
    const [first, second] = [await sell(db, patientId), await sell(db, patientId)];

    const order = await paymentOrderService.createPaymentOrder({
      serviceInstanceIds: [first.id, second.id], patientId, createdById: userId,
      priceOverrides: [{ id: first.id, finalPrice: 360 }],
    });

    expect(new Prisma.Decimal(order.totalAmount).toFixed(2)).toBe('760.00');
    const saved = await db.serviceInstance.findUniqueOrThrow({ where: { id: first.id } });
    expect([saved.finalPrice.toFixed(2), saved.discount.toFixed(2), saved.paymentOrderId]).toEqual(['360.00', '40.00', order.id]);
  });

  dbIt('si un precio no se puede cambiar, no se crea la orden ni se toca ningún precio', async (db) => {
    const patientId = await newPatient(db);
    const [free, started] = [await sell(db, patientId), await sell(db, patientId)];
    const appointment = await db.appointment.create({
      data: { patientId, scheduledDate: new Date(), createdById: userId, status: 'attended' },
    });
    await db.session.create({ data: { appointmentId: appointment.id, serviceInstanceId: started.id, sessionNumber: 1 } });

    await expect(paymentOrderService.createPaymentOrder({
      serviceInstanceIds: [free.id, started.id], patientId, createdById: userId,
      priceOverrides: [{ id: free.id, finalPrice: 300 }, { id: started.id, finalPrice: 100 }],
    })).rejects.toMatchObject({ statusCode: 409 });

    expect(await db.paymentOrder.count({ where: { patientId } })).toBe(0);
    expect((await db.serviceInstance.findUniqueOrThrow({ where: { id: free.id } })).finalPrice.toFixed(2)).toBe('400.00');
  });

  dbIt('no acepta cambiar el precio de un paquete que no va en la orden', async (db) => {
    const patientId = await newPatient(db);
    const [included, outside] = [await sell(db, patientId), await sell(db, patientId)];
    await expect(paymentOrderService.createPaymentOrder({
      serviceInstanceIds: [included.id], patientId, createdById: userId,
      priceOverrides: [{ id: outside.id, finalPrice: 1 }],
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  dbIt('dos órdenes simultáneas con el mismo paquete: sólo una lo factura', async (db) => {
    const patientId = await newPatient(db);
    const instance = await sell(db, patientId);
    const attempt = () => paymentOrderService.createPaymentOrder({ serviceInstanceIds: [instance.id], patientId, createdById: userId });
    const results = await Promise.allSettled([attempt(), attempt()]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.paymentOrder.count({ where: { patientId } })).toBe(1);
  });
});

describe('marcar como pagado desde Deudas', () => {
  const settle = (db: PrismaClient, ids: string[], expectedTotal: number, note: string | null = null) =>
    settleDebts(db, { patientIds: ids, paymentMethod: 'cash', note, expectedTotal: new Prisma.Decimal(expectedTotal) }, userId);
  const failure = async (run: () => Promise<unknown>): Promise<{ status: number; message: string } | null> => {
    try { await run(); return null; } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { status: error.statusCode, message: error.message };
    }
  };

  dbIt('paga lo que falta de cada orden, crea la orden de lo que no tenía y deja a todos sin deuda', async (db) => {
    const partial = await billed(db, [400]);
    await pay(db, { patientId: partial.patientId, paymentOrderId: partial.orderId, amountPaid: 150 });
    const twoOrders = await billed(db, [400]);
    const second = await sell(db, twoOrders.patientId, 300);
    const secondOrder = await paymentOrderService.createPaymentOrder({
      serviceInstanceIds: [second.id], patientId: twoOrders.patientId, createdById: userId,
    });
    const unbilledPatient = await newPatient(db);
    await sell(db, unbilledPatient, 250);
    const ids = [partial.patientId, twoOrders.patientId, unbilledPatient];

    const preview = await previewSettlement(db, ids);
    expect(preview).toMatchObject({ total: 250 + 700 + 250, payments: 4, withoutDebt: 0 });
    expect(preview.patients.find((p) => p.patient.id === unbilledPatient)).toMatchObject({ debt: 250, createsOrder: true });

    const result = await settle(db, ids, preview.total, 'Limpieza de deudas antiguas');
    expect(result).toEqual({ patients: 3, payments: 4, total: 1200, ordersCreated: 1 });

    for (const id of [partial.orderId, twoOrders.orderId, secondOrder.id]) {
      expect((await orderOf(db, id)).status).toBe('paid');
    }
    const created = await db.payment.findMany({ where: { patientId: { in: ids }, notes: { startsWith: 'Marcado como pagado' } } });
    expect(created.map((p) => p.amountPaid.toNumber()).sort((a, b) => a - b)).toEqual([250, 250, 300, 400]);
    expect(created.every((p) => p.paymentMethod === 'cash' && p.paymentType === 'payment_order_payment' && p.voidedAt === null)).toBe(true);
    expect(created[0].notes).toBe('Marcado como pagado desde Deudas: Limpieza de deudas antiguas');
    const newOrder = await db.paymentOrder.findFirstOrThrow({ where: { patientId: unbilledPatient } });
    expect([newOrder.totalAmount.toNumber(), newOrder.status]).toEqual([250, 'paid']);
    expect((await previewSettlement(db, ids)).patients).toEqual([]);
  });

  dbIt('si el total ya no es el confirmado no guarda nada; repetirlo tampoco cobra dos veces', async (db) => {
    const { patientId, orderId } = await billed(db, [400]);
    const stale = await failure(() => settle(db, [patientId], 350));
    expect(stale).toMatchObject({ status: 409 });
    expect(stale?.message).toContain('S/ 400.00');
    expect(await db.payment.count({ where: { patientId } })).toBe(0);
    expect((await orderOf(db, orderId)).status).toBe('pending');

    await settle(db, [patientId], 400);
    expect(await failure(() => settle(db, [patientId], 400))).toMatchObject({ status: 409 });
    expect(await db.payment.count({ where: { patientId } })).toBe(1);
  });

  dbIt('una orden cancelada no se paga y un paciente sin deuda no recibe pagos', async (db) => {
    const cancelled = await billed(db, [400]);
    await db.paymentOrder.update({ where: { id: cancelled.orderId }, data: { status: 'cancelled' } });
    const clean = await newPatient(db);
    const owing = await billed(db, [120]);
    const preview = await previewSettlement(db, [cancelled.patientId, clean, owing.patientId]);
    expect(preview).toMatchObject({ total: 120, payments: 1, withoutDebt: 2 });
    await settle(db, [cancelled.patientId, clean, owing.patientId], 120);
    expect(await db.payment.count({ where: { patientId: { in: [cancelled.patientId, clean] } } })).toBe(0);
  });
});
