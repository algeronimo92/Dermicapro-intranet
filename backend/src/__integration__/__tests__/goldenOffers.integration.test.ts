import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppError } from '../../middlewares/errorHandler';
import { ensurePackageCommission, lockPackageCommissions, releasePackageCommissions } from '../../services/commission.service';
import { rescheduleAppointment } from '../../services/appointmentReschedule.service';
import { addAppointmentInterests } from '../../services/appointmentInterest.service';
import {
  cabinChangeAssignments,
  ensureInterestCommissions,
  findUnperformedInterests,
  interestCommissionFor,
} from '../../services/interestCommission.service';
import {
  createGoldenOffer,
  listGoldenOffers,
  parseGoldenOfferInput,
  sellGoldenOffer,
} from '../../services/goldenOffer.service';
import {
  concludeServiceInstance,
  previewConclusion,
  revertConclusion,
  type ConcludeReason,
} from '../../services/packageAdjustment.service';
import { recalculatePaymentOrder } from '../../services/paymentOrderBalance.service';
import { ensureCommissionsAfterReservation } from '../../services/lateReservationCommission.service';
import { voidPaymentInTx } from '../../services/payments.service';

/**
 * Golden offer contra PostgreSQL real: bioestimulador a S/ 2000 con una sesión
 * de HIFU de regalo, separación mínima de S/ 500 y S/ 50 de comisión en total.
 *  - La vende el personal de cabina desde la cita, con su separación.
 *  - La vendedora cobra lo de su servicio de interés; cabina, el resto.
 *  - El regalo no comisiona; si ya se hizo y el paciente abandona lo pagado, se
 *    cobra a precio de lista; si no lo quiere, «el cliente desistió del regalo».
 *
 * Necesitan DATABASE_URL de una base migrada. Sin conexión se saltan y lo
 * dicen; en CI (variable CI) fallan.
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

const sellerId = randomUUID(); // vendedora
const cabinId = randomUUID(); // personal de cabina
const adminId = randomUUID();
const hifuId = randomUUID();
const bioId = randomUUID();
const tattooId = randomUUID();
const hifuX1 = randomUUID(); // HIFU Rostro + Papada, S/ 400, vendedores S/ 20
const bioX1 = randomUUID(); // Bioestimulador, S/ 1900
const tattooX1 = randomUUID(); // Tatuaje, S/ 800, vendedores 10 % (S/ 80)
let offerId = '';
const patientIds: string[] = [];
const appointmentIds: string[] = [];

const PACKAGE_INCLUDE = { service: true, servicePackage: true } as const;

async function newPatient(db: PrismaClient): Promise<string> {
  const patient = await db.patient.create({
    data: {
      firstName: 'Paciente', lastName: 'Golden', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: sellerId,
    },
  });
  patientIds.push(patient.id);
  return patient.id;
}

/** La vendedora separa una cita por `what`; el paciente ya está en atención. */
async function bookedBySeller(db: PrismaClient, what: 'hifu' | 'tattoo' = 'hifu') {
  const patientId = await newPatient(db);
  const [serviceId, servicePackageId, price] = what === 'hifu' ? [hifuId, hifuX1, 400] : [tattooId, tattooX1, 800];
  const interest = await db.serviceInstance.create({
    data: {
      patientId, serviceId, servicePackageId, totalSessions: 1, originalPrice: price, finalPrice: price,
      unitSessionPrice: price, unitSessionPriceSource: 'sale', createdById: sellerId, saleOrigin: 'booking',
    },
    include: PACKAGE_INCLUDE,
  });
  const appointment = await db.appointment.create({
    data: { patientId, scheduledDate: new Date(), createdById: sellerId, status: 'in_progress' },
  });
  appointmentIds.push(appointment.id);
  const session = await db.session.create({
    data: { appointmentId: appointment.id, serviceInstanceId: interest.id, sessionNumber: 1 },
  });
  await db.$transaction((tx) => addAppointmentInterests(tx, appointment.id, [interest.id]));
  return { patientId, appointmentId: appointment.id, interest, sessionId: session.id };
}

/** Lo que hace Editar cita al vender la oferta; con `replace`, quita antes el servicio de interés (cambio). */
async function sellOffer(
  db: PrismaClient,
  booked: Awaited<ReturnType<typeof bookedBySeller>>,
  options: { replace?: boolean; reservation?: number } = {},
) {
  return db.$transaction(async (tx) => {
    if (options.replace) {
      await tx.session.deleteMany({ where: { serviceInstanceId: booked.interest.id } });
      await tx.serviceInstance.delete({ where: { id: booked.interest.id } });
    }
    return sellGoldenOffer(tx, {
      appointmentId: booked.appointmentId,
      patientId: booked.patientId,
      soldById: cabinId,
      request: {
        goldenOfferId: offerId,
        reservationAmount: options.reservation ?? 500,
        reservationPaymentMethod: 'cash',
        scheduleToday: options.replace === true,
      },
    });
  });
}

/** Lo que hace markAsAttended con las comisiones de la cita. */
async function attend(db: PrismaClient, appointmentId: string) {
  await db.appointment.update({ where: { id: appointmentId }, data: { status: 'attended' } });
  const sessions = await db.session.findMany({
    where: { appointmentId, deletedAt: null },
    include: { serviceInstance: { include: PACKAGE_INCLUDE } },
  });
  const packages = sessions.map((session) => session.serviceInstance);
  return db.$transaction(async (tx) => {
    await lockPackageCommissions(tx, packages.map((pkg) => pkg.id));
    const unperformed = await findUnperformedInterests(tx, appointmentId, packages);
    const changes = cabinChangeAssignments(packages, unperformed);
    for (const pkg of packages) {
      const replaced = changes.get(pkg.id);
      await ensurePackageCommission(tx, pkg, appointmentId, {
        replacedInterest: replaced !== undefined,
        ...(replaced && pkg.goldenOfferSaleId
          ? { sellerInterestCommission: (await interestCommissionFor(tx, replaced)).commissionAmount }
          : {}),
      });
    }
    await ensureInterestCommissions(tx, appointmentId, packages, unperformed);
    return tx.commission.findMany({ where: { appointmentId }, orderBy: { commissionAmount: 'asc' } });
  });
}

/** Agenda y atiende la primera sesión de un paquete en una cita nueva. */
async function attendLater(db: PrismaClient, patientId: string, serviceInstanceId: string) {
  const appointment = await db.appointment.create({
    data: { patientId, scheduledDate: new Date(), createdById: cabinId, status: 'in_progress' },
  });
  appointmentIds.push(appointment.id);
  await db.session.create({ data: { appointmentId: appointment.id, serviceInstanceId, sessionNumber: 1 } });
  return { appointmentId: appointment.id, commissions: await attend(db, appointment.id) };
}

const requestId = () => `req-${randomUUID()}`;

async function conclude(packageId: string, reason: ConcludeReason = 'patient_declined') {
  const preview = await previewConclusion(packageId);
  return concludeServiceInstance(cabinId, packageId, {
    reason, note: null, clientRequestId: requestId(),
    expectedCreditAmount: new Prisma.Decimal(preview.creditAmount),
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

const offerPackages = async (db: PrismaClient, saleId: string) => {
  const packages = await db.serviceInstance.findMany({ where: { goldenOfferSaleId: saleId }, include: PACKAGE_INCLUDE });
  return { bio: packages.find((pkg) => !pkg.isGift)!, gift: packages.find((pkg) => pkg.isGift)! };
};

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  const roleId = async (name: string) =>
    (await prisma!.role.upsert({ where: { name }, update: {}, create: { name, displayName: name } })).id;
  for (const [id, name, role] of [
    [sellerId, 'Vendedora', await roleId('sales')],
    [cabinId, 'Cabina', await roleId('medical_staff')],
    [adminId, 'Administración', await roleId('admin')],
  ] as const) {
    await prisma.user.create({
      data: { id, email: `${id}@integracion.test`, passwordHash: 'x', firstName: name, lastName: 'Prueba', roleId: role },
    });
  }
  await prisma.service.createMany({
    data: [
      { id: hifuId, name: `HIFU ${hifuId}`, unitPrice: 400 },
      { id: bioId, name: `Bioestimulador ${bioId}`, unitPrice: 1900 },
      { id: tattooId, name: `Tatuaje ${tattooId}`, unitPrice: 800 },
    ],
  });
  await prisma.servicePackage.createMany({
    data: [
      { id: hifuX1, serviceId: hifuId, sessions: 1, price: 400, unitPrice: 400, label: 'Individual', commissionType: 'fixed', commissionFixedAmount: 20 },
      { id: bioX1, serviceId: bioId, sessions: 1, price: 1900, unitPrice: 1900, label: 'Individual', commissionType: 'fixed', commissionFixedAmount: 50, cabinSaleCommissionType: 'fixed', cabinSaleCommissionFixedAmount: 10 },
      { id: tattooX1, serviceId: tattooId, sessions: 1, price: 800, unitPrice: 800, label: 'Individual', commissionType: 'percentage', commissionRate: 0.1 },
    ],
  });
  const offer = await prisma.$transaction((tx) => createGoldenOffer(tx, parseGoldenOfferInput({
    name: 'Bioestimulador + HIFU de regalo',
    minReservation: 500,
    commissionTotal: 50,
    items: [
      { servicePackageId: bioX1, price: 2000 },
      { servicePackageId: hifuX1, isGift: true },
    ],
  })));
  offerId = offer.id;
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  await prisma.commission.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await prisma.serviceInstanceAdjustment.deleteMany({ where: patients });
  await prisma.session.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await prisma.appointmentInterest.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.goldenOfferSale.deleteMany({ where: patients });
  await prisma.payment.deleteMany({ where: patients });
  await prisma.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await prisma.paymentOrder.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.goldenOffer.deleteMany({ where: { id: offerId } });
  await prisma.servicePackage.deleteMany({ where: { id: { in: [hifuX1, bioX1, tattooX1] } } });
  await prisma.service.deleteMany({ where: { id: { in: [hifuId, bioId, tattooId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [sellerId, cabinId, adminId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('catálogo', () => {
  dbIt('la oferta se lista con su precio total, su separación mínima y qué es regalo', async (db) => {
    const offer = (await listGoldenOffers(db)).find((item) => item.id === offerId)!;

    expect(offer).toMatchObject({ price: 2000, minReservation: 500, commissionTotal: 50 });
    expect(offer.items.map((item) => [item.price, item.listPrice, item.isGift])).toEqual([
      [2000, 1900, false],
      [0, 400, true],
    ]);
  });

  it('una oferta necesita algo que se cobre, y el regalo siempre va en 0', () => {
    expect(() => parseGoldenOfferInput({ name: 'Sólo regalos', minReservation: 0, commissionTotal: 0, items: [{ servicePackageId: 'a', isGift: true }] }))
      .toThrow('La golden offer debe incluir al menos un servicio que se cobre');
    expect(parseGoldenOfferInput({
      name: 'Oferta', minReservation: 500, commissionTotal: 50,
      items: [{ servicePackageId: 'a', price: 2000 }, { servicePackageId: 'b', price: 300, isGift: true }],
    }).items[1]).toEqual({ servicePackageId: 'b', price: 0, isGift: true });
  });

  it('una oferta lleva un solo servicio que se cobra: con dos se pagaría la comisión dos veces', () => {
    expect(() => parseGoldenOfferInput({
      name: 'Dos cobrados', minReservation: 500, commissionTotal: 50,
      items: [{ servicePackageId: 'a', price: 2000 }, { servicePackageId: 'b', price: 300 }],
    })).toThrow('La golden offer lleva un solo servicio que se cobra; los demás van de regalo');
  });
});

describe('venta en cabina', () => {
  dbIt('cobra la separación, que queda como saldo a favor, y crea lo pagado y el regalo', async (db) => {
    const booked = await bookedBySeller(db);

    const sold = await sellOffer(db, booked);

    const { bio, gift } = await offerPackages(db, sold.saleId);
    expect(bio).toMatchObject({ saleOrigin: 'upsell', createdById: cabinId, isGift: false });
    expect([Number(bio.finalPrice), Number(bio.originalPrice), Number(bio.discount)]).toEqual([2000, 2000, 0]);
    expect(gift).toMatchObject({ saleOrigin: 'upsell', createdById: cabinId, isGift: true });
    // El regalo va en 0 y guarda su precio de lista como referencia.
    expect([Number(gift.finalPrice), Number(gift.originalPrice), Number(gift.discount)]).toEqual([0, 400, 400]);
    const patient = await db.patient.findUniqueOrThrow({ where: { id: booked.patientId } });
    expect(Number(patient.accountBalance)).toBe(500);
    const sale = await db.goldenOfferSale.findUniqueOrThrow({ where: { id: sold.saleId }, include: { reservationPayment: true } });
    expect(sale).toMatchObject({ appointmentId: booked.appointmentId, soldById: cabinId });
    // Un abono a saldo, no la reserva de la cita.
    expect(sale.reservationPayment).toMatchObject({ paymentType: 'account_credit', paymentMethod: 'cash', appointmentId: null });
    expect(Number(sale.reservationPayment.amountPaid)).toBe(500);
  });

  dbIt('se puede vender en una cita que ya tenía su reserva pagada: no chocan', async (db) => {
    const booked = await bookedBySeller(db);
    await db.payment.create({
      data: {
        patientId: booked.patientId, appointmentId: booked.appointmentId, amountPaid: 30, paymentMethod: 'yape',
        paymentType: 'reservation', createdById: sellerId,
      },
    });

    const sold = await sellOffer(db, booked);

    expect(sold.packages).toHaveLength(2);
    expect(await db.payment.count({ where: { patientId: booked.patientId, voidedAt: null } })).toBe(2);
  });

  dbIt('con menos de la separación mínima no se vende y no queda nada a medias', async (db) => {
    const booked = await bookedBySeller(db);

    const rejected = await rejection(() => sellOffer(db, booked, { reservation: 499 }));

    expect(rejected).toEqual({ status: 400, message: 'Esta golden offer se separa con al menos S/ 500.00' });
    expect(await db.serviceInstance.count({ where: { patientId: booked.patientId, goldenOfferSaleId: { not: null } } })).toBe(0);
    expect(await db.payment.count({ where: { patientId: booked.patientId } })).toBe(0);
  });

  dbIt('un doble envío no la vende dos veces en la misma cita', async (db) => {
    const booked = await bookedBySeller(db);
    await sellOffer(db, booked);

    expect(await rejection(() => sellOffer(db, booked))).toEqual({ status: 409, message: 'En esta cita ya se vendió una golden offer' });
    expect(await db.goldenOfferSale.count({ where: { appointmentId: booked.appointmentId } })).toBe(1);
    expect(Number((await db.patient.findUniqueOrThrow({ where: { id: booked.patientId } })).accountBalance)).toBe(500);
  });

  dbIt('agregada además de lo que vino a hacerse: nada queda en la cita de hoy, todo pendiente de agendar', async (db) => {
    const booked = await bookedBySeller(db);

    const sold = await sellOffer(db, booked);

    expect(sold.packages.every((pkg) => !pkg.scheduledToday)).toBe(true);
    expect(await db.session.count({ where: { appointmentId: booked.appointmentId, deletedAt: null } })).toBe(1);
  });

  dbIt('como cambio: lo pagado ocupa hoy el lugar del servicio de interés; el regalo queda pendiente', async (db) => {
    const booked = await bookedBySeller(db);

    const sold = await sellOffer(db, booked, { replace: true });

    const { bio } = await offerPackages(db, sold.saleId);
    const today = await db.session.findMany({ where: { appointmentId: booked.appointmentId, deletedAt: null } });
    expect(today.map((session) => session.serviceInstanceId)).toEqual([bio.id]);
  });
});

describe('comisión: S/ 50 en total, repartidos', () => {
  dbIt('cambio por la golden offer: la vendedora cobra su HIFU (S/ 20) y cabina el resto (S/ 30)', async (db) => {
    const booked = await bookedBySeller(db);
    await sellOffer(db, booked, { replace: true });

    const commissions = await attend(db, booked.appointmentId);

    expect(commissions.map((c) => [c.salesPersonId, Number(c.commissionAmount), c.scheme])).toEqual([
      [sellerId, 20, 'sales'],
      [cabinId, 30, 'cabin_change'],
    ]);
  });

  dbIt('si la vendedora ya cobra S/ 50 o más por su servicio de interés, cabina no cobra nada', async (db) => {
    const booked = await bookedBySeller(db, 'tattoo');
    await sellOffer(db, booked, { replace: true });

    const commissions = await attend(db, booked.appointmentId);

    expect(commissions.map((c) => [c.salesPersonId, Number(c.commissionAmount)])).toEqual([[sellerId, 80]]);
  });

  dbIt('se hizo lo suyo y además tomó la oferta: la vendedora cobra lo suyo y cabina los S/ 50 al hacerse el bioestimulador', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);

    const today = await attend(db, booked.appointmentId);
    expect(today.map((c) => [c.salesPersonId, Number(c.commissionAmount)])).toEqual([[sellerId, 20]]);

    const { bio } = await offerPackages(db, sold.saleId);
    const later = await attendLater(db, booked.patientId, bio.id);
    expect(later.commissions.map((c) => [c.salesPersonId, Number(c.commissionAmount), c.scheme])).toEqual([
      [cabinId, 50, 'cabin_sale'],
    ]);
  });

  dbIt('cambio en que cabina no cobraba nada: registrar después un adelanto en la cita no le crea los S/ 50', async (db) => {
    const booked = await bookedBySeller(db, 'tattoo');
    await sellOffer(db, booked, { replace: true });
    await attend(db, booked.appointmentId);
    await db.payment.create({
      data: {
        patientId: booked.patientId, appointmentId: booked.appointmentId, amountPaid: 30, paymentMethod: 'cash',
        paymentType: 'reservation', createdById: adminId,
      },
    });

    const created = await db.$transaction((tx) => ensureCommissionsAfterReservation(tx, booked.appointmentId));

    expect(created).toEqual([]);
    expect(await db.commission.count({ where: { appointmentId: booked.appointmentId, salesPersonId: cabinId } })).toBe(0);
  });

  dbIt('con otra venta de cabina anterior en la cita, la oferta sigue siendo la que reemplaza al servicio de interés', async (db) => {
    const booked = await bookedBySeller(db);
    // Antes de la oferta, cabina agregó un tatuaje (sin cuadro de cabina: no le paga).
    const extra = await db.serviceInstance.create({
      data: {
        patientId: booked.patientId, serviceId: tattooId, servicePackageId: tattooX1, totalSessions: 1,
        originalPrice: 800, finalPrice: 800, unitSessionPrice: 800, unitSessionPriceSource: 'sale',
        createdById: cabinId, saleOrigin: 'upsell',
      },
    });
    await db.session.create({ data: { appointmentId: booked.appointmentId, serviceInstanceId: extra.id, sessionNumber: 1 } });
    await sellOffer(db, booked, { replace: true });

    const commissions = await attend(db, booked.appointmentId);

    // S/ 50 en total: vendedora S/ 20, cabina S/ 30 (no S/ 50 por contar la oferta como venta).
    expect(commissions.map((c) => [c.salesPersonId, Number(c.commissionAmount), c.scheme])).toEqual([
      [sellerId, 20, 'sales'],
      [cabinId, 30, 'cabin_change'],
    ]);
  });

  dbIt('anular la separación cancela la comisión pendiente de quien vendió la oferta', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked, { replace: true });
    await attend(db, booked.appointmentId);
    const { reservationPaymentId } = await db.goldenOfferSale.findUniqueOrThrow({ where: { id: sold.saleId } });

    await db.$transaction((tx) => voidPaymentInTx(tx, reservationPaymentId, adminId, 'Se cobró por error'));

    const commissions = await db.commission.findMany({ where: { appointmentId: booked.appointmentId } });
    expect(commissions.find((c) => c.salesPersonId === cabinId)).toMatchObject({ status: 'cancelled', systemCancelReason: 'reservation_voided' });
    // La de la vendedora no depende de la separación.
    expect(commissions.find((c) => c.salesPersonId === sellerId)).toMatchObject({ status: 'pending' });
    expect(Number((await db.patient.findUniqueOrThrow({ where: { id: booked.patientId } })).accountBalance)).toBe(0);
  });

  dbIt('deshacer la atención y volver a atender no duplica el reparto', async (db) => {
    const booked = await bookedBySeller(db);
    await sellOffer(db, booked, { replace: true });
    await attend(db, booked.appointmentId);

    // Reabrir la atención cancela lo pendiente que nació en la cita…
    await db.$transaction((tx) => releasePackageCommissions(tx, booked.appointmentId));
    await db.appointment.update({ where: { id: booked.appointmentId }, data: { status: 'in_progress' } });
    // …y al atender de nuevo nace otra vez, igual.
    const again = (await attend(db, booked.appointmentId)).filter((c) => c.status === 'pending');

    expect(again.map((c) => [c.salesPersonId, Number(c.commissionAmount), c.scheme])).toEqual([
      [sellerId, 20, 'sales'],
      [cabinId, 30, 'cabin_change'],
    ]);
  });

  dbIt('vendida como cambio, el paciente se va sin atenderse y se reagenda: el reparto es el mismo en la cita nueva', async (db) => {
    const booked = await bookedBySeller(db);
    await sellOffer(db, booked, { replace: true });
    await db.appointment.update({ where: { id: booked.appointmentId }, data: { status: 'no_show' } });

    const { appointment } = await db.$transaction((tx) => rescheduleAppointment(tx, {
      appointmentId: booked.appointmentId,
      scheduledDate: new Date(Date.now() + 7 * 86_400_000),
      reason: null,
      userId: adminId,
    }));
    appointmentIds.push(appointment.id);

    // La cita nueva sigue siendo «vino por HIFU»: la oferta es lo que se cambió en cabina.
    const interests = await db.appointmentInterest.findMany({ where: { appointmentId: appointment.id } });
    expect(interests.map((i) => [i.serviceId, i.sellerId, i.serviceInstanceId])).toEqual([[hifuId, sellerId, null]]);

    const commissions = await attend(db, appointment.id);
    expect(commissions.map((c) => [c.salesPersonId, Number(c.commissionAmount), c.scheme])).toEqual([
      [sellerId, 20, 'sales'],
      [cabinId, 30, 'cabin_change'],
    ]);
  });

  dbIt('el regalo no comisiona', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);
    const { gift } = await offerPackages(db, sold.saleId);

    expect((await attendLater(db, booked.patientId, gift.id)).commissions).toEqual([]);
  });

  dbIt('si la separación se anuló, la oferta no comisiona a cabina', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);
    const { reservationPaymentId } = await db.goldenOfferSale.findUniqueOrThrow({ where: { id: sold.saleId } });
    await db.payment.update({
      where: { id: reservationPaymentId },
      data: { voidedAt: new Date(), voidedById: adminId, voidReason: 'prueba' },
    });
    const { bio } = await offerPackages(db, sold.saleId);

    expect((await attendLater(db, booked.patientId, bio.id)).commissions).toEqual([]);
  });
});

describe('el regalo cuando el paciente no completa la oferta', () => {
  /** Oferta vendida y facturada (orden de S/ 2000 pagada), con el HIFU de regalo ya hecho. */
  async function giftDoneOfferPaid(db: PrismaClient, paid: number) {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);
    const { bio, gift } = await offerPackages(db, sold.saleId);
    const order = await db.paymentOrder.create({ data: { patientId: booked.patientId, totalAmount: 0, createdById: adminId } });
    await db.serviceInstance.updateMany({ where: { id: { in: [bio.id, gift.id] } }, data: { paymentOrderId: order.id } });
    if (paid > 0) {
      await db.payment.create({
        data: {
          patientId: booked.patientId, paymentOrderId: order.id, amountPaid: paid, paymentMethod: 'cash',
          paymentType: 'payment_order_payment', createdById: adminId,
        },
      });
    }
    await db.$transaction((tx) => recalculatePaymentOrder(tx, order.id));
    await attendLater(db, booked.patientId, gift.id);
    return { ...booked, bio, gift, orderId: order.id };
  }

  dbIt('ya se hizo el HIFU y abandona el bioestimulador: el HIFU se cobra a precio de lista y el resto vuelve a saldo', async (db) => {
    const sale = await giftDoneOfferPaid(db, 2000);

    const preview = await previewConclusion(sale.bio.id);
    expect(preview.giftCharges).toEqual([
      { serviceInstanceId: sale.gift.id, serviceName: sale.gift.service.name, attendedSessions: 1, amount: 400 },
    ]);
    expect(preview).toMatchObject({ finalPriceAfter: 0, creditAmount: 1600 });
    expect(preview.paymentOrder).toMatchObject({ totalBefore: 2000, totalAfter: 400, statusAfter: 'paid' });

    await conclude(sale.bio.id);

    const gift = await db.serviceInstance.findUniqueOrThrow({ where: { id: sale.gift.id } });
    expect([Number(gift.finalPrice), Number(gift.discount)]).toEqual([400, 0]);
    const order = await db.paymentOrder.findUniqueOrThrow({ where: { id: sale.orderId } });
    expect([Number(order.totalAmount), order.status]).toEqual([400, 'paid']);
    const patient = await db.patient.findUniqueOrThrow({ where: { id: sale.patientId } });
    expect(Number(patient.accountBalance)).toBe(500 + 1600); // la separación + lo devuelto
  });

  dbIt('si no había pagado nada, queda debiendo el HIFU a precio de lista', async (db) => {
    const sale = await giftDoneOfferPaid(db, 0);

    await conclude(sale.bio.id);

    const order = await db.paymentOrder.findUniqueOrThrow({ where: { id: sale.orderId } });
    expect([Number(order.totalAmount), order.status]).toEqual([400, 'pending']);
  });

  dbIt('deshacer esa conclusión devuelve el HIFU a regalo', async (db) => {
    const sale = await giftDoneOfferPaid(db, 2000);
    await conclude(sale.bio.id);

    await revertConclusion(adminId, sale.bio.id, { reason: 'Clic equivocado', clientRequestId: requestId() });

    const gift = await db.serviceInstance.findUniqueOrThrow({ where: { id: sale.gift.id } });
    expect([Number(gift.finalPrice), Number(gift.discount)]).toEqual([0, 400]);
    const order = await db.paymentOrder.findUniqueOrThrow({ where: { id: sale.orderId } });
    expect([Number(order.totalAmount), order.status]).toEqual([2000, 'paid']);
    const patient = await db.patient.findUniqueOrThrow({ where: { id: sale.patientId } });
    expect(Number(patient.accountBalance)).toBe(500);
  });

  dbIt('con el regalo todavía sin hacer no se puede dejar lo pagado: primero se quita el regalo', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);
    const { bio, gift } = await offerPackages(db, sold.saleId);

    const preview = await previewConclusion(bio.id);
    expect(preview.giftCharges).toEqual([]);
    expect(preview.blockers).toHaveLength(1);
    expect(preview.blockers[0]).toMatch(/tiene un regalo sin hacer .*Quítelo primero con «No quiere el regalo»/);
    expect(await rejection(() => conclude(bio.id))).toMatchObject({ status: 409 });

    // Quitado el regalo, lo pagado se puede dejar, y nada queda gratis ni pendiente.
    await conclude(gift.id, 'gift_declined');
    await conclude(bio.id);
    const left = await db.serviceInstance.findMany({ where: { goldenOfferSaleId: sold.saleId } });
    expect(left.every((pkg) => pkg.concludedAt !== null && Number(pkg.finalPrice) === 0)).toBe(true);
  });

  dbIt('no aguanta el HIFU: se cierra como «el cliente desistió del regalo», sin cobro y sin quedar pendiente', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);
    const { gift } = await offerPackages(db, sold.saleId);

    expect((await previewConclusion(gift.id)).isGift).toBe(true);
    await conclude(gift.id, 'gift_declined');

    const closed = await db.serviceInstance.findUniqueOrThrow({ where: { id: gift.id } });
    expect(closed.concludedAt).not.toBeNull();
    expect(closed.concludeReason).toBe('El cliente desistió del regalo');
    expect(Number(closed.finalPrice)).toBe(0);
  });

  dbIt('el motivo «desistió del regalo» es sólo del regalo, y el regalo no acepta otro', async (db) => {
    const booked = await bookedBySeller(db);
    const sold = await sellOffer(db, booked);
    const { bio, gift } = await offerPackages(db, sold.saleId);

    expect(await rejection(() => conclude(gift.id, 'patient_declined'))).toMatchObject({ status: 400 });
    expect(await rejection(() => conclude(bio.id, 'gift_declined'))).toMatchObject({ status: 400 });
  });
});
