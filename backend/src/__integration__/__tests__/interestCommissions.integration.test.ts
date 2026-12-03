import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  SYSTEM_CANCEL_REASON,
  ensurePackageCommission,
  lockPackageCommissions,
  releasePackageCommissions,
} from '../../services/commission.service';
import { addAppointmentInterests, removeAppointmentInterests } from '../../services/appointmentInterest.service';
import {
  cabinChangePackageIds,
  ensureInterestCommissions,
  findUnperformedInterests,
} from '../../services/interestCommission.service';
import { createManualCommission } from '../../services/manualCommission.service';
import { ensureCommissionsAfterReservation } from '../../services/lateReservationCommission.service';
import { voidPaymentInTx } from '../../services/payments.service';
import { rescheduleAppointment } from '../../services/appointmentReschedule.service';
import { getCommissionReleases } from '../../services/commissionRelease.service';

/**
 * Servicio de interés, venta en cabina y comisión manual, contra PostgreSQL
 * real: la vendedora separa la cita por HIFU y en cabina el paciente termina
 * con un bioestimulador.
 *  - La automática es de quien separó la cita, por el servicio de interés,
 *    aunque no se haya hecho.
 *  - Lo vendido en cabina comisiona a quien lo vendió con los cuadros de cabina
 *    del paquete: «por cambio» si ocupó el lugar del servicio de interés, «por
 *    venta» si fue una venta más. Un paquete sin esos cuadros no paga en cabina.
 *  - Ninguna se libera hasta que el paciente pagó al menos una parte.
 *
 * Necesitan DATABASE_URL de una base migrada. Sin conexión se saltan y lo
 * dicen; en CI (variable CI) fallan.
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

const sellerId = randomUUID(); // la vendedora que separa las citas
const cabinId = randomUUID(); // personal de cabina
const adminId = randomUUID();
const inactiveId = randomUUID();
const hifuId = randomUUID();
const bioId = randomUUID();
const hifuX1 = randomUUID(); // HIFU x1, S/ 500, comisión 10 % (S/ 50)
const bioX1 = randomUUID(); // Bioestimulador x1, S/ 1200, comisión fija S/ 80 (sin cuadros de cabina)
// Bioestimulador x2, S/ 2000: vendedores S/ 90, cabina S/ 30 por cambio y S/ 50 por venta
const bioX2 = randomUUID();
const patientIds: string[] = [];
const appointmentIds: string[] = [];

const PACKAGE_INCLUDE = { service: true, servicePackage: true } as const;
const patientId0 = (pkg: { patientId: string }) => pkg.patientId;

async function newPatient(db: PrismaClient): Promise<string> {
  const patient = await db.patient.create({
    data: {
      firstName: 'Paciente', lastName: 'Interés', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: sellerId,
    },
  });
  patientIds.push(patient.id);
  return patient.id;
}

const SOLD = {
  hifu: { packageId: hifuX1, sessions: 1, price: 500 },
  bio: { packageId: bioX1, sessions: 1, price: 1200 },
  bioX2: { packageId: bioX2, sessions: 2, price: 2000 },
} as const;

const sell = (
  db: PrismaClient,
  patientId: string,
  what: 'hifu' | 'bio' | 'bioX2',
  extra: { saleOrigin?: string; createdById?: string; finalPrice?: number; paymentOrderId?: string } = {},
) =>
  db.serviceInstance.create({
    data: {
      patientId,
      serviceId: what === 'hifu' ? hifuId : bioId,
      servicePackageId: SOLD[what].packageId,
      totalSessions: SOLD[what].sessions,
      originalPrice: SOLD[what].price,
      finalPrice: extra.finalPrice ?? SOLD[what].price,
      createdById: extra.createdById ?? sellerId,
      saleOrigin: extra.saleOrigin ?? 'booking',
      paymentOrderId: extra.paymentOrderId,
    },
    include: PACKAGE_INCLUDE,
  });

async function book(db: PrismaClient, patientId: string, instanceIds: string[], status: 'reserved' | 'attended' = 'reserved') {
  const appointment = await db.appointment.create({
    data: { patientId, scheduledDate: new Date(), createdById: sellerId, status },
  });
  appointmentIds.push(appointment.id);
  for (const serviceInstanceId of instanceIds) {
    await db.session.create({ data: { appointmentId: appointment.id, serviceInstanceId, sessionNumber: 1 } });
  }
  return appointment.id;
}

/**
 * La historia completa: cita separada por HIFU; en cabina se quita el HIFU (su
 * paquete se elimina) y se vende un bioestimulador. Devuelve la cita ya
 * atendida y el bioestimulador.
 */
async function changedInCabin(
  db: PrismaClient,
  options: { withUpsell?: boolean; what?: 'bio' | 'bioX2'; soldById?: string } = {},
) {
  const patientId = await newPatient(db);
  const hifu = await sell(db, patientId, 'hifu');
  const appointmentId = await book(db, patientId, [hifu.id]);
  await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));

  // Cambio en cabina: como en Editar cita, la sesión y el paquete de HIFU desaparecen.
  await db.session.deleteMany({ where: { serviceInstanceId: hifu.id } });
  await db.serviceInstance.delete({ where: { id: hifu.id } });
  const bio = await sell(db, patientId, options.what ?? 'bio', {
    createdById: options.soldById ?? cabinId,
    saleOrigin: options.withUpsell === false ? 'booking' : 'upsell',
  });
  await db.session.create({ data: { appointmentId, serviceInstanceId: bio.id, sessionNumber: 1 } });
  await db.appointment.update({ where: { id: appointmentId }, data: { status: 'attended' } });
  return { patientId, appointmentId, bio };
}

/** Lo que hace markAsAttended con las comisiones de la cita. */
const attend = (db: PrismaClient, appointmentId: string, packages: Awaited<ReturnType<typeof sell>>[]) =>
  db.$transaction(async (tx) => {
    await lockPackageCommissions(tx, packages.map((pkg) => pkg.id));
    const unperformed = await findUnperformedInterests(tx, appointmentId, packages);
    const changes = cabinChangePackageIds(packages, unperformed.length);
    const automatic = [];
    for (const pkg of packages) {
      automatic.push(await ensurePackageCommission(tx, pkg, appointmentId, { replacedInterest: changes.has(pkg.id) }));
    }
    const interest = await ensureInterestCommissions(tx, appointmentId, packages, unperformed);
    return { automatic, interest };
  });

const manual = (db: PrismaClient, appointmentId: string, serviceInstanceId: string, extra: Record<string, unknown> = {}) =>
  db.$transaction((tx) => createManualCommission(tx, {
    appointmentId, serviceInstanceId, salesPersonId: cabinId, commissionAmount: 60,
    notes: 'Vino por HIFU; se le ofreció el bioestimulador', createdById: cabinId, ...extra,
  }));

/** La separación (adelanto) de una cita: lo que se exige al personal de cabina para comisionar lo que agenda. */
async function reserve(db: PrismaClient, appointmentId: string, amount: number, extra: { voided?: boolean } = {}) {
  const { patientId } = await db.appointment.findUniqueOrThrow({ where: { id: appointmentId }, select: { patientId: true } });
  // Como en la aplicación: una reserva viva queda como saldo a favor del paciente.
  if (!extra.voided) await db.patient.update({ where: { id: patientId }, data: { accountBalance: { increment: amount } } });
  return db.payment.create({
    data: {
      patientId, appointmentId, amountPaid: amount, paymentMethod: 'cash', paymentType: 'reservation',
      paymentDate: new Date(), createdById: adminId,
      ...(extra.voided ? { voidedAt: new Date(), voidedById: adminId, voidReason: 'prueba' } : {}),
    },
  });
}

async function payOrder(db: PrismaClient, patientId: string, instanceIds: string[], amount: number) {
  const order = await db.paymentOrder.create({ data: { patientId, totalAmount: 0, createdById: adminId } });
  await db.serviceInstance.updateMany({ where: { id: { in: instanceIds } }, data: { paymentOrderId: order.id } });
  if (amount > 0) {
    await db.payment.create({
      data: {
        patientId, paymentOrderId: order.id, amountPaid: amount, paymentMethod: 'cash',
        paymentType: 'payment_order_payment', paymentDate: new Date(), createdById: adminId,
      },
    });
  }
  return order.id;
}

const releaseOf = async (db: PrismaClient, commissionId: string) => {
  const commission = await db.commission.findUniqueOrThrow({
    where: { id: commissionId },
    include: { appointment: { select: { status: true } } },
  });
  return (await getCommissionReleases(db, [commission])).get(commissionId);
};

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  // El rol de quien vende decide el cuadro de comisión: vendedores o cabina.
  const roleId = async (name: string) =>
    (await prisma!.role.upsert({ where: { name }, update: {}, create: { name, displayName: name } })).id;
  const sales = await roleId('sales');
  const medical = await roleId('medical_staff');
  for (const [id, name, isActive, role] of [
    [sellerId, 'Vendedora', true, sales], [cabinId, 'Cabina', true, medical],
    [adminId, 'Administración', true, await roleId('admin')], [inactiveId, 'Retirada', false, sales],
  ] as const) {
    await prisma.user.create({
      data: { id, email: `${id}@integracion.test`, passwordHash: 'x', firstName: name, lastName: 'Prueba', isActive, roleId: role },
    });
  }
  await prisma.service.createMany({
    data: [
      { id: hifuId, name: `HIFU ${hifuId}`, unitPrice: 500 },
      { id: bioId, name: `Bioestimulador ${bioId}`, unitPrice: 1200 },
    ],
  });
  await prisma.servicePackage.createMany({
    data: [
      { id: hifuX1, serviceId: hifuId, sessions: 1, price: 500, unitPrice: 500, label: 'x1', commissionType: 'percentage', commissionRate: 0.1 },
      { id: bioX1, serviceId: bioId, sessions: 1, price: 1200, unitPrice: 1200, label: 'x1', commissionType: 'fixed', commissionFixedAmount: 80 },
      {
        id: bioX2, serviceId: bioId, sessions: 2, price: 2000, unitPrice: 1200, label: 'x2',
        commissionType: 'fixed', commissionFixedAmount: 90,
        cabinChangeCommissionType: 'fixed', cabinChangeCommissionFixedAmount: 30,
        cabinSaleCommissionType: 'fixed', cabinSaleCommissionFixedAmount: 50,
      },
    ],
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  await prisma.commission.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await prisma.payment.deleteMany({ where: patients });
  await prisma.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.paymentOrder.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: { in: [hifuX1, bioX1, bioX2] } } });
  await prisma.service.deleteMany({ where: { id: { in: [hifuId, bioId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [sellerId, cabinId, adminId, inactiveId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('servicio de interés de la cita', () => {
  dbIt('guarda servicio, paquete, precio y vendedor de lo que se separó, sin repetir', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu', { finalPrice: 450 });
    const appointmentId = await book(db, patientId, [hifu.id]);

    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id, hifu.id]));
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));

    const rows = await db.appointmentInterest.findMany({ where: { appointmentId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      serviceId: hifuId, servicePackageId: hifuX1, serviceInstanceId: hifu.id, sellerId, source: 'booking',
    });
    expect(Number(rows[0].price)).toBe(450);
  });

  dbIt('si el paquete se elimina en cabina, el interés sigue ahí sin paquete', async (db) => {
    const { appointmentId } = await changedInCabin(db);

    const rows = await db.appointmentInterest.findMany({ where: { appointmentId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ serviceId: hifuId, serviceInstanceId: null, sellerId });
  });

  dbIt('quien separó la cita puede corregirlo: deja de ser el interés', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id]);
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));

    await db.$transaction((tx) => removeAppointmentInterests(tx, appointmentId, [hifu.id]));

    expect(await db.appointmentInterest.count({ where: { appointmentId } })).toBe(0);
  });
});

describe('comisión automática: de quien separó la cita, por el servicio de interés', () => {
  dbIt('vino por HIFU y en cabina se cambió por un bioestimulador: la vendedora cobra la del HIFU', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);

    const { automatic, interest } = await attend(db, appointmentId, [bio]);

    // Este bioestimulador no tiene cuadros de cabina: lo vendido en cabina no paga.
    expect(automatic).toEqual([null]);
    expect(interest).toHaveLength(1);
    expect(interest[0]).toMatchObject({
      salesPersonId: sellerId, appointmentId, serviceId: hifuId, servicePackageId: hifuX1,
      serviceInstanceId: null, status: 'pending', origin: 'automatic',
    });
    expect(Number(interest[0].baseAmount)).toBe(500);
    expect(Number(interest[0].commissionAmount)).toBe(50); // 10 % del HIFU con que se separó
    expect(interest[0].appointmentInterestId).not.toBeNull();
    expect(interest[0].notes).toMatch(/^Vino por HIFU .*; en cabina se cambió por Bioestimulador /);
  });

  dbIt('atender dos veces no la duplica', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);
    await attend(db, appointmentId, [bio]);

    expect((await attend(db, appointmentId, [bio])).interest).toEqual([]);
    expect(await db.commission.count({ where: { appointmentId } })).toBe(1);
  });

  dbIt('si se deshace la atención se cancela, y vuelve a nacer al atender de nuevo', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);
    const first = (await attend(db, appointmentId, [bio])).interest[0];

    await db.$transaction((tx) => releasePackageCommissions(tx, appointmentId));
    expect(await db.commission.findUnique({ where: { id: first.id } })).toMatchObject({
      status: 'cancelled', systemCancelReason: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED,
    });

    const again = (await attend(db, appointmentId, [bio])).interest;
    expect(again).toHaveLength(1);
    expect(again[0].id).not.toBe(first.id);
  });

  dbIt('sin venta en cabina no hay nada que comisionar por el interés que no se hizo', async (db) => {
    // El paciente simplemente no quiso el HIFU; lo otro lo vendió quien separó la cita.
    const { appointmentId, bio } = await changedInCabin(db, { withUpsell: false, soldById: sellerId });

    const { automatic, interest } = await attend(db, appointmentId, [bio]);

    expect(interest).toEqual([]);
    // Y esa venta sí genera su comisión de siempre (fija de S/ 80).
    expect(Number(automatic[0]!.commissionAmount)).toBe(80);
  });

  dbIt('el servicio de interés que sí se hizo cobra por el camino de siempre, una sola vez', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id], 'attended');
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));
    const bio = await sell(db, patientId, 'bio', { createdById: cabinId, saleOrigin: 'upsell' });
    await db.session.create({ data: { appointmentId, serviceInstanceId: bio.id, sessionNumber: 1 } });

    const { automatic, interest } = await attend(db, appointmentId, [hifu, bio]);

    expect(Number(automatic[0]!.commissionAmount)).toBe(50); // la del HIFU, de la vendedora
    expect(automatic[1]).toBeNull(); // el agregado en cabina: su paquete no tiene cuadros de cabina
    expect(interest).toEqual([]);
  });
});

describe('cuadros de comisión por rol: vendedores y personal de cabina', () => {
  dbIt('cambio en cabina: cabina cobra «por cambio» y la vendedora su servicio de interés', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });

    const { automatic, interest } = await attend(db, appointmentId, [bio]);

    expect(automatic[0]).toMatchObject({
      salesPersonId: cabinId, serviceInstanceId: bio.id, scheme: 'cabin_change', origin: 'automatic', status: 'pending',
    });
    expect(Number(automatic[0]!.commissionAmount)).toBe(30);
    expect(interest).toHaveLength(1);
    expect(interest[0]).toMatchObject({ salesPersonId: sellerId, scheme: 'sales' });
    expect(Number(interest[0].commissionAmount)).toBe(50); // 10 % del HIFU
  });

  dbIt('venta adicional en cabina (el servicio de interés sí se hizo): cabina cobra «por venta»', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id], 'attended');
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId, saleOrigin: 'upsell' });
    await db.session.create({ data: { appointmentId, serviceInstanceId: bio.id, sessionNumber: 1 } });

    const { automatic, interest } = await attend(db, appointmentId, [hifu, bio]);

    expect(automatic[0]).toMatchObject({ salesPersonId: sellerId, scheme: 'sales' });
    expect(Number(automatic[0]!.commissionAmount)).toBe(50);
    expect(automatic[1]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
    expect(Number(automatic[1]!.commissionAmount)).toBe(50);
    expect(interest).toEqual([]);
  });

  dbIt('un cambio y además otra venta en la misma cita: el primero es cambio, el segundo venta', async (db) => {
    const { patientId, appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });
    const extra = await sell(db, patientId, 'bioX2', { createdById: cabinId, saleOrigin: 'upsell' });
    await db.session.create({ data: { appointmentId, serviceInstanceId: extra.id, sessionNumber: 1 } });

    const { automatic } = await attend(db, appointmentId, [extra, bio]);

    const byPackage = new Map(automatic.map((c) => [c!.serviceInstanceId, c!.scheme]));
    expect(byPackage.get(bio.id)).toBe('cabin_change');
    expect(byPackage.get(extra.id)).toBe('cabin_sale');
  });

  dbIt('manda el rol y no cómo se vendió: personal de cabina que separa la cita cobra «por venta»', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const appointmentId = await book(db, patientId, [bio.id], 'attended');
    await reserve(db, appointmentId, 30);

    const { automatic } = await attend(db, appointmentId, [bio]);

    expect(automatic[0]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
    expect(Number(automatic[0]!.commissionAmount)).toBe(50);
  });

  dbIt('administración cuenta como personal de cabina', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: adminId });
    const appointmentId = await book(db, patientId, [bio.id], 'attended');
    await reserve(db, appointmentId, 30);

    const { automatic } = await attend(db, appointmentId, [bio]);

    expect(automatic[0]).toMatchObject({ salesPersonId: adminId, scheme: 'cabin_sale' });
    expect(Number(automatic[0]!.commissionAmount)).toBe(50);
  });

  dbIt('la vendedora cobra ese mismo paquete con el cuadro de vendedores', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2');
    const appointmentId = await book(db, patientId, [bio.id], 'attended');

    const { automatic } = await attend(db, appointmentId, [bio]);

    expect(automatic[0]).toMatchObject({ salesPersonId: sellerId, scheme: 'sales' });
    expect(Number(automatic[0]!.commissionAmount)).toBe(90);
  });

  dbIt('deshacer la atención cancela la de cabina y vuelve a nacer igual al atender de nuevo', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });
    const first = (await attend(db, appointmentId, [bio])).automatic[0]!;

    await db.$transaction((tx) => releasePackageCommissions(tx, appointmentId));
    expect(await db.commission.findUnique({ where: { id: first.id } })).toMatchObject({ status: 'cancelled' });

    const again = (await attend(db, appointmentId, [bio])).automatic[0]!;
    expect(again.id).not.toBe(first.id);
    expect(again).toMatchObject({ scheme: 'cabin_change' });
    expect(Number(again.commissionAmount)).toBe(30);
  });

  dbIt('la segunda sesión del paquete no genera otra comisión de cabina', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });
    await attend(db, appointmentId, [bio]);

    const second = await book(db, bio.patientId, [], 'attended');
    await db.session.create({ data: { appointmentId: second, serviceInstanceId: bio.id, sessionNumber: 2 } });

    expect((await attend(db, second, [bio])).automatic).toEqual([null]);
  });
});

describe('separación mínima: lo que cabina agenda sólo comisiona con el adelanto pagado', () => {
  /** Personal de cabina agenda la cita por el bioestimulador x2 (S/ 50 «por venta»). */
  async function bookedByCabin(db: PrismaClient, what: ('bioX2' | 'hifu')[] = ['bioX2']) {
    const patientId = await newPatient(db);
    const packages = [];
    for (const item of what) packages.push(await sell(db, patientId, item, { createdById: cabinId }));
    const appointmentId = await book(db, patientId, packages.map((pkg) => pkg.id), 'attended');
    return { patientId, appointmentId, packages };
  }

  dbIt('sin separación no hay comisión', async (db) => {
    const { appointmentId, packages } = await bookedByCabin(db);

    expect((await attend(db, appointmentId, packages)).automatic).toEqual([null]);
  });

  dbIt('S/ 29 no alcanza; S/ 30 sí', async (db) => {
    const short = await bookedByCabin(db);
    await reserve(db, short.appointmentId, 29);
    expect((await attend(db, short.appointmentId, short.packages)).automatic).toEqual([null]);

    const enough = await bookedByCabin(db);
    await reserve(db, enough.appointmentId, 30);
    const { automatic } = await attend(db, enough.appointmentId, enough.packages);
    expect(automatic[0]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
    expect(Number(automatic[0]!.commissionAmount)).toBe(50);
  });

  dbIt('una separación anulada no cuenta', async (db) => {
    const { appointmentId, packages } = await bookedByCabin(db);
    await reserve(db, appointmentId, 30, { voided: true });

    expect((await attend(db, appointmentId, packages)).automatic).toEqual([null]);
  });

  dbIt('es por paquete: dos paquetes agendados en la cita necesitan S/ 60', async (db) => {
    const one = await bookedByCabin(db, ['bioX2', 'bioX2']);
    await reserve(db, one.appointmentId, 30);
    expect((await attend(db, one.appointmentId, one.packages)).automatic).toEqual([null, null]);

    const two = await bookedByCabin(db, ['bioX2', 'bioX2']);
    await reserve(db, two.appointmentId, 60);
    const { automatic } = await attend(db, two.appointmentId, two.packages);
    expect(automatic.map((c) => Number(c!.commissionAmount))).toEqual([50, 50]);
  });

  dbIt('un x2 paga una sola separación: la segunda sesión no pide otra', async (db) => {
    const { patientId, appointmentId, packages } = await bookedByCabin(db);
    await reserve(db, appointmentId, 30);
    // La segunda sesión ya está agendada en otra cita, sin adelanto, antes de atender la primera.
    const second = await book(db, patientId, [], 'reserved');
    await db.session.create({ data: { appointmentId: second, serviceInstanceId: packages[0].id, sessionNumber: 2 } });

    const { automatic } = await attend(db, appointmentId, packages);

    expect(Number(automatic[0]!.commissionAmount)).toBe(50);
  });

  dbIt('si faltó y se reagendó, la separación de la primera cita sigue valiendo', async (db) => {
    const { patientId, appointmentId: missed, packages } = await bookedByCabin(db);
    await reserve(db, missed, 30);
    await db.appointment.update({ where: { id: missed }, data: { status: 'no_show' } });
    const again = await book(db, patientId, packages.map((pkg) => pkg.id), 'attended');

    const { automatic } = await attend(db, again, packages);

    expect(automatic[0]).toMatchObject({ salesPersonId: cabinId, appointmentId: again });
  });

  dbIt('lo que cabina vende el mismo día de la atención comisiona sin separación', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id], 'attended');
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId, saleOrigin: 'upsell' });
    await db.session.create({ data: { appointmentId, serviceInstanceId: bio.id, sessionNumber: 1 } });

    const { automatic } = await attend(db, appointmentId, [hifu, bio]);

    expect(automatic[1]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
  });

  dbIt('a la vendedora no se le exige separación', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2');
    const appointmentId = await book(db, patientId, [bio.id], 'attended');

    const { automatic } = await attend(db, appointmentId, [bio]);

    expect(automatic[0]).toMatchObject({ salesPersonId: sellerId, scheme: 'sales' });
  });

  dbIt('la separación de la vendedora no le quita la suya a cabina: sólo cuentan los paquetes que agendó cabina', async (db) => {
    const patientId = await newPatient(db);
    const bySeller = await sell(db, patientId, 'hifu');
    const byCabin = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const appointmentId = await book(db, patientId, [bySeller.id, byCabin.id], 'attended');
    await reserve(db, appointmentId, 30);

    const { automatic } = await attend(db, appointmentId, [bySeller, byCabin]);

    expect(automatic[0]).toMatchObject({ salesPersonId: sellerId, scheme: 'sales' });
    expect(automatic[1]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
  });
});

describe('la comisión de cabina se decide una sola vez, en la primera sesión atendida', () => {
  dbIt('un cambio en cabina que no paga (cuadro «por cambio» en 0) no cobra «por venta» en la segunda sesión', async (db) => {
    // bioX2NoChange: cambio S/ 0, venta S/ 50.
    await db.servicePackage.update({ where: { id: bioX2 }, data: { cabinChangeCommissionFixedAmount: 0 } });
    try {
      const { patientId, appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });
      expect((await attend(db, appointmentId, [bio])).automatic).toEqual([null]);

      const second = await book(db, patientId, [], 'attended');
      await db.session.create({ data: { appointmentId: second, serviceInstanceId: bio.id, sessionNumber: 2 } });

      expect((await attend(db, second, [bio])).automatic).toEqual([null]);
      expect(await db.commission.count({ where: { serviceInstanceId: bio.id } })).toBe(0);
    } finally {
      await db.servicePackage.update({ where: { id: bioX2 }, data: { cabinChangeCommissionFixedAmount: 30 } });
    }
  });

  dbIt('ese mismo cambio tampoco cobra si después se registra un adelanto en la cita', async (db) => {
    await db.servicePackage.update({ where: { id: bioX2 }, data: { cabinChangeCommissionFixedAmount: 0 } });
    try {
      const { appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });
      await attend(db, appointmentId, [bio]);
      await reserve(db, appointmentId, 30);

      const created = await db.$transaction((tx) => ensureCommissionsAfterReservation(tx, appointmentId));

      expect(created.filter((c) => c.serviceInstanceId === bio.id)).toEqual([]);
    } finally {
      await db.servicePackage.update({ where: { id: bioX2 }, data: { cabinChangeCommissionFixedAmount: 30 } });
    }
  });

  dbIt('a la vendedora no le cambia: si su comisión no nació en la primera sesión, nace en la siguiente', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2');
    const first = await book(db, patientId, [bio.id], 'attended'); // atendida antes, sin comisión
    const second = await book(db, patientId, [], 'attended');
    await db.session.create({ data: { appointmentId: second, serviceInstanceId: bio.id, sessionNumber: 2 } });
    await db.appointment.update({ where: { id: first }, data: { attendedAt: new Date(Date.now() - 86_400_000) } });

    expect((await attend(db, second, [bio])).automatic[0]).toMatchObject({ salesPersonId: sellerId, scheme: 'sales' });
  });
});

describe('separación: quién la comparte y qué pasa si se anula', () => {
  dbIt('un tratamiento que no paga comisión a cabina no pide su propia separación', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const hifu = await sell(db, patientId, 'hifu', { createdById: cabinId }); // HIFU sin cuadros de cabina
    const appointmentId = await book(db, patientId, [bio.id, hifu.id], 'attended');
    await reserve(db, appointmentId, 30);

    const { automatic } = await attend(db, appointmentId, [bio, hifu]);

    expect(automatic[0]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
    expect(automatic[1]).toBeNull();
  });

  dbIt('un paquete reagendado trae su separación de la cita original: no le quita la suya al nuevo', async (db) => {
    const patientId = await newPatient(db);
    const old = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const missed = await book(db, patientId, [old.id], 'reserved');
    await reserve(db, missed, 30);
    await db.appointment.update({ where: { id: missed }, data: { status: 'no_show', createdAt: new Date(Date.now() - 86_400_000) } });
    const fresh = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const again = await book(db, patientId, [old.id, fresh.id], 'attended');
    await reserve(db, again, 30);

    const { automatic } = await attend(db, again, [old, fresh]);

    expect(automatic.map((c) => Number(c!.commissionAmount))).toEqual([50, 50]);
  });

  dbIt('anular el adelanto cancela la comisión pendiente de cabina; con un adelanto nuevo vuelve a nacer', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const appointmentId = await book(db, patientId, [bio.id], 'attended');
    const payment = await reserve(db, appointmentId, 30);
    const born = (await attend(db, appointmentId, [bio])).automatic[0]!;

    await db.$transaction((tx) => voidPaymentInTx(tx, payment.id, adminId, 'Se registró por error'));

    expect(await db.commission.findUniqueOrThrow({ where: { id: born.id } }))
      .toMatchObject({ status: 'cancelled', systemCancelReason: 'reservation_voided' });

    await reserve(db, appointmentId, 30);
    const again = await db.$transaction((tx) => ensureCommissionsAfterReservation(tx, appointmentId));
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ salesPersonId: cabinId, status: 'pending' });
  });

  dbIt('anular el adelanto no toca la comisión de la vendedora', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2');
    const appointmentId = await book(db, patientId, [bio.id], 'attended');
    const payment = await reserve(db, appointmentId, 30);
    const born = (await attend(db, appointmentId, [bio])).automatic[0]!;

    await db.$transaction((tx) => voidPaymentInTx(tx, payment.id, adminId, 'Se registró por error'));

    expect(await db.commission.findUniqueOrThrow({ where: { id: born.id } })).toMatchObject({ status: 'pending' });
  });

  dbIt('el servicio de interés que separó alguien de cabina sin adelanto no le comisiona al cambiarse', async (db) => {
    const patientId = await newPatient(db);
    const interest = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const appointmentId = await book(db, patientId, [interest.id]);
    await db.appointment.update({ where: { id: appointmentId }, data: { createdById: cabinId } });
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [interest.id]));
    await db.session.deleteMany({ where: { serviceInstanceId: interest.id } });
    await db.serviceInstance.delete({ where: { id: interest.id } });
    const done = await sell(db, patientId, 'hifu', { createdById: adminId, saleOrigin: 'upsell' });
    await db.session.create({ data: { appointmentId, serviceInstanceId: done.id, sessionNumber: 1 } });
    await db.appointment.update({ where: { id: appointmentId }, data: { status: 'attended' } });

    expect((await attend(db, appointmentId, [done])).interest).toEqual([]);

    // Con el adelanto mínimo sí: S/ 50 de su cuadro «por venta».
    await db.commission.deleteMany({ where: { appointmentId } });
    await reserve(db, appointmentId, 30);
    const { interest: paid } = await attend(db, appointmentId, [done]);
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_sale' });
  });
});

describe('cambio en cabina, el paciente se va sin atenderse y la cita se reagenda', () => {
  dbIt('la cita nueva conserva el servicio de interés: la vendedora cobra el suyo y cabina «por cambio»', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db, { what: 'bioX2' });
    await db.appointment.update({ where: { id: appointmentId }, data: { status: 'no_show' } });

    const { appointment } = await db.$transaction((tx) => rescheduleAppointment(tx, {
      appointmentId, scheduledDate: new Date(Date.now() + 7 * 86_400_000), reason: null, userId: adminId,
    }));
    appointmentIds.push(appointment.id);
    await db.appointment.update({ where: { id: appointment.id }, data: { status: 'attended' } });

    const { automatic, interest } = await attend(db, appointment.id, [bio]);

    expect(automatic[0]).toMatchObject({ salesPersonId: cabinId, scheme: 'cabin_change' });
    expect(Number(automatic[0]!.commissionAmount)).toBe(30);
    expect(interest).toHaveLength(1);
    expect(interest[0]).toMatchObject({ salesPersonId: sellerId, serviceId: hifuId, scheme: 'sales' });
  });

  dbIt('sin cambio en cabina, reagendar sigue como siempre: el motivo es lo que se reagenda', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const missed = await book(db, patientId, [hifu.id]);
    await db.$transaction((tx) => addAppointmentInterests(tx, missed, [hifu.id]));
    await db.appointment.update({ where: { id: missed }, data: { status: 'no_show' } });

    const { appointment } = await db.$transaction((tx) => rescheduleAppointment(tx, {
      appointmentId: missed, scheduledDate: new Date(Date.now() + 7 * 86_400_000), reason: null, userId: adminId,
    }));
    appointmentIds.push(appointment.id);

    const interests = await db.appointmentInterest.findMany({ where: { appointmentId: appointment.id } });
    expect(interests.map((i) => [i.serviceInstanceId, i.sellerId])).toEqual([[hifu.id, sellerId]]);
  });
});

describe('la separación llega tarde: se registra cuando el paciente ya se atendió', () => {
  /** Cabina agenda el bioestimulador x2 (S/ 50 «por venta») sin adelanto y el paciente se atiende. */
  async function attendedWithoutReservation(db: PrismaClient) {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const appointmentId = await book(db, patientId, [bio.id], 'attended');
    expect((await attend(db, appointmentId, [bio])).automatic).toEqual([null]);
    return { patientId, appointmentId, bio };
  }

  const afterReservation = (db: PrismaClient, appointmentId: string) =>
    db.$transaction((tx) => ensureCommissionsAfterReservation(tx, appointmentId));

  dbIt('al registrar el adelanto nace la comisión de cabina, con la cita en que se atendió', async (db) => {
    const { appointmentId, bio } = await attendedWithoutReservation(db);
    await reserve(db, appointmentId, 30);

    const created = await afterReservation(db, appointmentId);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      salesPersonId: cabinId, serviceInstanceId: bio.id, appointmentId, scheme: 'cabin_sale', status: 'pending',
    });
    expect(Number(created[0].commissionAmount)).toBe(50);
  });

  dbIt('si el adelanto no alcanza el mínimo, sigue sin comisión', async (db) => {
    const { appointmentId } = await attendedWithoutReservation(db);
    await reserve(db, appointmentId, 29);

    expect(await afterReservation(db, appointmentId)).toEqual([]);
  });

  dbIt('no duplica: volver a pasar por aquí no crea una segunda comisión', async (db) => {
    const { appointmentId } = await attendedWithoutReservation(db);
    await reserve(db, appointmentId, 30);
    await afterReservation(db, appointmentId);

    expect(await afterReservation(db, appointmentId)).toEqual([]);
    expect(await db.commission.count({ where: { appointmentId } })).toBe(1);
  });

  dbIt('si el paciente todavía no vino, no nace nada: nacerá al atender', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const appointmentId = await book(db, patientId, [bio.id], 'reserved');
    await reserve(db, appointmentId, 30);

    expect(await afterReservation(db, appointmentId)).toEqual([]);
  });

  dbIt('faltó, se reagendó y se atendió: el adelanto registrado en la cita original crea la comisión en la que sí vino', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2', { createdById: cabinId });
    const missed = await book(db, patientId, [bio.id], 'reserved');
    await db.appointment.update({ where: { id: missed }, data: { status: 'no_show' } });
    const again = await book(db, patientId, [bio.id], 'attended');
    await attend(db, again, [bio]);
    await reserve(db, missed, 30);

    const created = await afterReservation(db, missed);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ salesPersonId: cabinId, appointmentId: again });
  });

  dbIt('a la vendedora no le cambia nada: la suya ya nació al atender', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bioX2');
    const appointmentId = await book(db, patientId, [bio.id], 'attended');
    await attend(db, appointmentId, [bio]);
    await reserve(db, appointmentId, 30);

    expect(await afterReservation(db, appointmentId)).toEqual([]);
    expect(await db.commission.count({ where: { appointmentId } })).toBe(1);
  });
});

describe('el paquete del interés sobrevive al cambio en cabina', () => {
  /** Faltó a la cita A (queda no_show con su sesión); se reagenda en B y ahí se cambia en cabina. */
  async function missedThenChanged(db: PrismaClient) {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const missed = await book(db, patientId, [hifu.id]);
    await db.appointment.update({ where: { id: missed }, data: { status: 'no_show' } });
    const appointmentId = await book(db, patientId, [hifu.id]);
    await db.$transaction((tx) => addAppointmentInterests(tx, appointmentId, [hifu.id]));
    // En cabina se quita el HIFU de B (soft delete); su paquete sigue vivo por la sesión de A.
    await db.session.updateMany({ where: { appointmentId, serviceInstanceId: hifu.id }, data: { deletedAt: new Date() } });
    const bio = await sell(db, patientId, 'bio', { createdById: cabinId, saleOrigin: 'upsell' });
    await db.session.create({ data: { appointmentId, serviceInstanceId: bio.id, sessionNumber: 1 } });
    await db.appointment.update({ where: { id: appointmentId }, data: { status: 'attended' } });
    return { patientId, appointmentId, hifu, bio };
  }

  dbIt('tras un «no asistió» reagendado, la vendedora cobra igual su servicio de interés', async (db) => {
    const { appointmentId, hifu, bio } = await missedThenChanged(db);

    const { interest } = await attend(db, appointmentId, [bio]);

    expect(interest).toHaveLength(1);
    expect(interest[0]).toMatchObject({ salesPersonId: sellerId, serviceId: hifuId, serviceInstanceId: null });
    expect(Number(interest[0].commissionAmount)).toBe(50);

    // Si ese HIFU se retoma y se atiende después, no se paga otra vez.
    const later = await book(db, patientId0(hifu), [hifu.id], 'attended');
    expect((await attend(db, later, [hifu])).automatic).toEqual([null]);
  });

  dbIt('si el HIFU sigue agendado en otra cita, cobrará por su camino normal: aquí no nace nada', async (db) => {
    const { patientId, appointmentId, hifu, bio } = await missedThenChanged(db);
    await book(db, patientId, [hifu.id], 'reserved');

    expect((await attend(db, appointmentId, [bio])).interest).toEqual([]);
  });

  dbIt('deshacer la atención cancela la automática pero deja viva la manual', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);
    const auto = (await attend(db, appointmentId, [bio])).interest[0];
    const cabin = await manual(db, appointmentId, bio.id);

    await db.$transaction((tx) => releasePackageCommissions(tx, appointmentId));

    expect(await db.commission.findUnique({ where: { id: auto.id } })).toMatchObject({ status: 'cancelled' });
    expect(await db.commission.findUnique({ where: { id: cabin.id } })).toMatchObject({ status: 'pending', systemCancelReason: null });
  });

  dbIt('la manual no es un segundo pago a quien ya cobra la automática de ese tratamiento', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id], 'attended');
    await attend(db, appointmentId, [hifu]);

    await expect(manual(db, appointmentId, hifu.id, { salesPersonId: sellerId })).rejects.toMatchObject({ statusCode: 409 });
    await expect(manual(db, appointmentId, hifu.id)).resolves.toMatchObject({ salesPersonId: cabinId });
  });
});

describe('comisión manual por un cambio en cabina', () => {
  dbIt('se registra pendiente sobre un tratamiento de una cita atendida', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);

    const commission = await manual(db, appointmentId, bio.id);

    expect(commission).toMatchObject({
      salesPersonId: cabinId, createdById: cabinId, appointmentId, serviceInstanceId: bio.id,
      serviceId: bioId, servicePackageId: bioX1, status: 'pending', origin: 'manual',
      notes: 'Vino por HIFU; se le ofreció el bioestimulador',
    });
    expect(Number(commission.commissionAmount)).toBe(60);
    expect(Number(commission.baseAmount)).toBe(1200);
  });

  dbIt('convive con la automática de la vendedora: son dos ventas y dos personas', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);
    await attend(db, appointmentId, [bio]);

    await manual(db, appointmentId, bio.id);

    const all = await db.commission.findMany({ where: { appointmentId }, orderBy: { createdAt: 'asc' } });
    expect(all.map((c) => [c.origin, c.salesPersonId, Number(c.commissionAmount)])).toEqual([
      ['automatic', sellerId, 50],
      ['manual', cabinId, 60],
    ]);
  });

  dbIt('una sola viva por tratamiento; tras rechazarla se puede registrar otra', async (db) => {
    const { appointmentId, bio } = await changedInCabin(db);
    const first = await manual(db, appointmentId, bio.id);

    await expect(manual(db, appointmentId, bio.id)).rejects.toMatchObject({
      statusCode: 409, message: 'Ese tratamiento ya tiene una comisión por cambio en cabina esperando aprobación',
    });

    await db.commission.update({ where: { id: first.id }, data: { status: 'rejected' } });
    await expect(manual(db, appointmentId, bio.id)).resolves.toMatchObject({ status: 'pending' });
  });

  dbIt('sin asistencia no hay comisión', async (db) => {
    const patientId = await newPatient(db);
    const bio = await sell(db, patientId, 'bio');
    const appointmentId = await book(db, patientId, [bio.id], 'reserved');

    await expect(manual(db, appointmentId, bio.id)).rejects.toMatchObject({
      statusCode: 409, message: 'La comisión se registra cuando la cita ya fue atendida',
    });
  });

  dbIt('el tratamiento tiene que ser de esa cita, la persona activa y el monto no pasar del precio', async (db) => {
    const { patientId, appointmentId, bio } = await changedInCabin(db);
    const other = await sell(db, patientId, 'hifu');

    await expect(manual(db, appointmentId, other.id)).rejects.toMatchObject({ statusCode: 400, message: 'Ese tratamiento no es de la cita elegida' });
    await expect(manual(db, appointmentId, bio.id, { salesPersonId: inactiveId })).rejects.toMatchObject({ statusCode: 400 });
    await expect(manual(db, appointmentId, bio.id, { commissionAmount: 1200.01 })).rejects.toMatchObject({
      statusCode: 400, message: 'La comisión no puede ser mayor que el precio del tratamiento (S/ 1200.00)',
    });
    expect(await db.commission.count({ where: { appointmentId } })).toBe(0);
  });
});

describe('liberación: cita atendida y tratamiento pagado al menos en parte', () => {
  dbIt('sin pago espera; con un pago parcial se libera', async (db) => {
    const { patientId, appointmentId, bio } = await changedInCabin(db);
    const commission = await manual(db, appointmentId, bio.id);

    expect(await releaseOf(db, commission.id)).toEqual({ releasable: false, waitingFor: 'payment', paid: 0 });

    const orderId = await payOrder(db, patientId, [bio.id], 0);
    expect(await releaseOf(db, commission.id)).toMatchObject({ releasable: false, waitingFor: 'payment' });

    await db.payment.create({
      data: {
        patientId, paymentOrderId: orderId, amountPaid: 300, paymentMethod: 'yape',
        paymentType: 'payment_order_payment', paymentDate: new Date(), createdById: adminId,
      },
    });
    expect(await releaseOf(db, commission.id)).toEqual({ releasable: true, waitingFor: null, paid: 300 });
  });

  dbIt('un pago anulado, una reserva o un abono de saldo no cuentan', async (db) => {
    const { patientId, appointmentId, bio } = await changedInCabin(db);
    const commission = await manual(db, appointmentId, bio.id);
    const orderId = await payOrder(db, patientId, [bio.id], 0);
    const base = { patientId, paymentMethod: 'cash' as const, paymentDate: new Date(), createdById: adminId };
    await db.payment.create({
      data: { ...base, paymentOrderId: orderId, amountPaid: 300, paymentType: 'payment_order_payment', voidedAt: new Date(), voidedById: adminId, voidReason: 'Error' },
    });
    await db.payment.create({ data: { ...base, appointmentId, amountPaid: 50, paymentType: 'reservation' } });
    await db.payment.create({ data: { ...base, amountPaid: 100, paymentType: 'account_credit' } });

    expect(await releaseOf(db, commission.id)).toMatchObject({ releasable: false, waitingFor: 'payment', paid: 0 });
  });

  dbIt('en una orden con dos tratamientos lo pagado cubre primero el que se vendió antes', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const bio = await sell(db, patientId, 'bio', { createdById: cabinId, saleOrigin: 'upsell' });
    const appointmentId = await book(db, patientId, [hifu.id, bio.id], 'attended');
    const { automatic } = await attend(db, appointmentId, [hifu, bio]);
    const cabin = await manual(db, appointmentId, bio.id);

    // S/ 400 no alcanzan a cubrir el HIFU (S/ 500): al bioestimulador no le llega nada.
    const orderId = await payOrder(db, patientId, [hifu.id, bio.id], 400);
    expect(await releaseOf(db, automatic[0]!.id)).toMatchObject({ releasable: true, paid: 400 });
    expect(await releaseOf(db, cabin.id)).toMatchObject({ releasable: false, waitingFor: 'payment', paid: 0 });

    await db.payment.create({
      data: {
        patientId, paymentOrderId: orderId, amountPaid: 200, paymentMethod: 'cash',
        paymentType: 'payment_order_payment', paymentDate: new Date(), createdById: adminId,
      },
    });
    expect(await releaseOf(db, cabin.id)).toMatchObject({ releasable: true, paid: 100 });
  });

  dbIt('la del servicio de interés que no se hizo se libera cuando se paga lo que sí se hizo', async (db) => {
    const { patientId, appointmentId, bio } = await changedInCabin(db);
    const interest = (await attend(db, appointmentId, [bio])).interest[0];

    expect(await releaseOf(db, interest.id)).toMatchObject({ releasable: false, waitingFor: 'payment' });
    await payOrder(db, patientId, [bio.id], 150);
    expect(await releaseOf(db, interest.id)).toEqual({ releasable: true, waitingFor: null, paid: 150 });
  });

  dbIt('un tratamiento gratuito no tiene nada que pagar: basta la asistencia', async (db) => {
    const patientId = await newPatient(db);
    const free = await sell(db, patientId, 'hifu', { finalPrice: 0 });
    const appointmentId = await book(db, patientId, [free.id], 'attended');
    const { automatic } = await attend(db, appointmentId, [free]);

    expect(await releaseOf(db, automatic[0]!.id)).toEqual({ releasable: true, waitingFor: null, paid: 0 });
  });

  dbIt('si la cita deja de estar atendida, espera la asistencia', async (db) => {
    const { patientId, appointmentId, bio } = await changedInCabin(db);
    const commission = await manual(db, appointmentId, bio.id);
    await payOrder(db, patientId, [bio.id], 300);
    await db.appointment.update({ where: { id: appointmentId }, data: { status: 'in_progress' } });

    expect(await releaseOf(db, commission.id)).toMatchObject({ releasable: false, waitingFor: 'attendance' });
  });
});

describe('reglas que sostiene la base', () => {
  dbIt('por tratamiento: una automática viva y una manual viva, nunca dos del mismo origen', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id], 'attended');
    const row = (origin: string, extra: Record<string, unknown> = {}) => db.commission.create({
      data: {
        salesPersonId: sellerId, appointmentId, serviceInstanceId: hifu.id, serviceId: hifuId, servicePackageId: hifuX1,
        commissionRate: 0, baseAmount: 500, commissionAmount: 10, origin, ...extra,
      },
    });

    await row('automatic');
    await row('manual', { createdById: cabinId });
    // Índice único parcial commissions_one_live_per_instance (tratamiento, origen).
    const duplicated = /Unique constraint failed on the fields: \(`service_instance_id`,\s*`origin`\)/;
    await expect(row('automatic')).rejects.toThrow(duplicated);
    await expect(row('manual', { createdById: cabinId })).rejects.toThrow(duplicated);
  });

  dbIt('una manual siempre dice quién la registró; el origen y la venta sólo admiten sus valores', async (db) => {
    const patientId = await newPatient(db);
    const hifu = await sell(db, patientId, 'hifu');
    const appointmentId = await book(db, patientId, [hifu.id], 'attended');
    const row = (data: Record<string, unknown>) => db.commission.create({
      data: {
        salesPersonId: sellerId, appointmentId, serviceInstanceId: hifu.id, serviceId: hifuId, servicePackageId: hifuX1,
        commissionRate: 0, baseAmount: 500, commissionAmount: 10, ...data,
      },
    });

    await expect(row({ origin: 'manual' })).rejects.toThrow(/commissions_manual_has_author/);
    await expect(row({ origin: 'regalo' })).rejects.toThrow(/commissions_origin_check/);
    await expect(sell(db, patientId, 'bio', { saleOrigin: 'otro' })).rejects.toThrow(/service_instances_sale_origin_check/);
  });
});
