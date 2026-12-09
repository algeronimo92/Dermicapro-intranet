import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { addAppointmentInterests } from '../../services/appointmentInterest.service';
import { getAppointmentSalesSummary } from '../../services/appointmentSales.service';

/**
 * «Según las citas del periodo» contra PostgreSQL real: lo que se separó, lo
 * que se vendió o cambió en cabina (sube, baja, igual, venta adicional) y lo
 * que no se hizo. Las citas van en marzo de 2031, un mes sin otros datos.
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

const sellerId = randomUUID();
const cabinId = randomUUID();
const hifuId = randomUUID();
const bioId = randomUUID();
const hifuX1 = randomUUID(); // S/ 500
const bioX1 = randomUUID(); // S/ 1200
const bioX2 = randomUUID(); // S/ 2000, dos sesiones
const patientIds: string[] = [];
const appointmentIds: string[] = [];

const SOLD = {
  hifu: { serviceId: hifuId, packageId: hifuX1, sessions: 1, price: 500 },
  bio: { serviceId: bioId, packageId: bioX1, sessions: 1, price: 1200 },
  bioX2: { serviceId: bioId, packageId: bioX2, sessions: 2, price: 2000 },
} as const;
type What = keyof typeof SOLD;

/** Un día de marzo de 2031 a mediodía de Lima. */
const march = (day: number) => new Date(Date.UTC(2031, 2, day, 17));
const PERIOD = { dateFrom: '2031-03-01', dateTo: '2031-03-31' };

async function newPatient(db: PrismaClient): Promise<string> {
  const patient = await db.patient.create({
    data: {
      firstName: 'Paciente', lastName: 'Cabina', sex: 'F',
      dni: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      dateOfBirth: new Date('1990-01-01'), createdById: sellerId,
    },
  });
  patientIds.push(patient.id);
  return patient.id;
}

const sell = (db: PrismaClient, patientId: string, what: What, upsell = false) =>
  db.serviceInstance.create({
    data: {
      patientId, serviceId: SOLD[what].serviceId, servicePackageId: SOLD[what].packageId,
      totalSessions: SOLD[what].sessions, originalPrice: SOLD[what].price, finalPrice: SOLD[what].price,
      createdById: upsell ? cabinId : sellerId, saleOrigin: upsell ? 'upsell' : 'booking',
    },
  });

type Status = 'reserved' | 'attended' | 'no_show';

/** Separa una cita por esos paquetes (con su servicio de interés) y la deja en el estado dado. */
async function book(db: PrismaClient, patientId: string, date: Date, instanceIds: string[], status: Status = 'attended') {
  const appointment = await db.appointment.create({ data: { patientId, scheduledDate: date, createdById: sellerId, status: 'reserved' } });
  appointmentIds.push(appointment.id);
  for (const serviceInstanceId of instanceIds) {
    await db.session.create({ data: { appointmentId: appointment.id, serviceInstanceId, sessionNumber: 1 } });
  }
  await db.$transaction((tx) => addAppointmentInterests(tx, appointment.id, instanceIds));
  if (status !== 'reserved') await db.appointment.update({ where: { id: appointment.id }, data: { status } });
  return appointment.id;
}

/** En cabina se quita lo separado (su paquete se elimina, como en Editar cita). */
async function removeInCabin(db: PrismaClient, instanceId: string) {
  await db.session.deleteMany({ where: { serviceInstanceId: instanceId } });
  await db.serviceInstance.delete({ where: { id: instanceId } });
}

/** En cabina se vende otro paquete y se agenda su primera sesión en la cita. */
async function sellInCabin(db: PrismaClient, patientId: string, appointmentId: string, what: What) {
  const sold = await sell(db, patientId, what, true);
  await db.session.create({ data: { appointmentId, serviceInstanceId: sold.id, sessionNumber: 1 } });
  return sold;
}

async function scenario(db: PrismaClient, day: number, booked: What[], status: Status = 'attended') {
  const patientId = await newPatient(db);
  const packages = [];
  for (const what of booked) packages.push(await sell(db, patientId, what));
  const appointmentId = await book(db, patientId, march(day), packages.map((pkg) => pkg.id), status);
  return { patientId, appointmentId, packages };
}

beforeAll(async () => {
  prisma = await connect();
  if (!prisma) return;
  const roleId = async (name: string) =>
    (await prisma!.role.upsert({ where: { name }, update: {}, create: { name, displayName: name } })).id;
  for (const [id, name, role] of [[sellerId, 'Vendedora', 'sales'], [cabinId, 'Cabina', 'medical_staff']] as const) {
    await prisma.user.create({
      data: { id, email: `${id}@integracion.test`, passwordHash: 'x', firstName: name, lastName: 'Prueba', roleId: await roleId(role) },
    });
  }
  await prisma.service.createMany({
    data: [{ id: hifuId, name: 'HIFU prueba', unitPrice: 500 }, { id: bioId, name: 'Bioestimulador prueba', unitPrice: 1200 }],
  });
  const commission = { commissionType: 'fixed', commissionFixedAmount: 0 } as const;
  await prisma.servicePackage.createMany({
    data: [
      { id: hifuX1, serviceId: hifuId, sessions: 1, price: 500, unitPrice: 500, label: 'x1', ...commission },
      { id: bioX1, serviceId: bioId, sessions: 1, price: 1200, unitPrice: 1200, label: 'x1', ...commission },
      { id: bioX2, serviceId: bioId, sessions: 2, price: 2000, unitPrice: 1200, label: 'x2', ...commission },
    ],
  });
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  const patients = { patientId: { in: patientIds } };
  await prisma.serviceInstanceAdjustment.deleteMany({ where: patients });
  await prisma.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await prisma.serviceInstance.deleteMany({ where: patients });
  await prisma.patient.deleteMany({ where: { id: { in: patientIds } } });
  await prisma.servicePackage.deleteMany({ where: { id: { in: [hifuX1, bioX1, bioX2] } } });
  await prisma.service.deleteMany({ where: { id: { in: [hifuId, bioId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [sellerId, cabinId] } } });
  await prisma.$disconnect();
}, 30_000);

describe('lo separado en las citas y lo vendido en cabina', () => {
  it('un mes completo: sube, baja, igual, venta adicional, cambio de paquete, no hecho, no vino y por atender', async () => {
    if (!prisma) {
      console.warn(`[integración] SALTADA: ${skipReason}`);
      return;
    }
    const db = prisma;

    // 1. Vino por HIFU y se hizo HIFU.
    await scenario(db, 3, ['hifu']);
    // 2. Vino por HIFU (500) y en cabina se cambió por bioestimulador (1200): sube 700.
    const up = await scenario(db, 4, ['hifu']);
    await removeInCabin(db, up.packages[0].id);
    await sellInCabin(db, up.patientId, up.appointmentId, 'bio');
    // 3. Vino por bioestimulador (1200) y se cambió por HIFU (500): baja 700.
    const down = await scenario(db, 5, ['bio']);
    await removeInCabin(db, down.packages[0].id);
    await sellInCabin(db, down.patientId, down.appointmentId, 'hifu');
    // 4. Vino por HIFU y se cambió por otro del mismo precio.
    const same = await scenario(db, 6, ['hifu']);
    await removeInCabin(db, same.packages[0].id);
    await sellInCabin(db, same.patientId, same.appointmentId, 'hifu');
    // 5. Se hizo su HIFU y además se llevó un bioestimulador: venta adicional de 1200.
    const extra = await scenario(db, 7, ['hifu']);
    await sellInCabin(db, extra.patientId, extra.appointmentId, 'bio');
    // 6. Vino por bioestimulador x1 (1200) y el día de la cita le cambiaron el paquete a x2 (2000): sube 800.
    const bigger = await scenario(db, 8, ['bio']);
    await db.serviceInstance.update({
      where: { id: bigger.packages[0].id },
      data: { servicePackageId: bioX2, totalSessions: 2, originalPrice: 2000, finalPrice: 2000 },
    });
    await db.serviceInstanceAdjustment.create({
      data: {
        serviceInstanceId: bigger.packages[0].id, patientId: bigger.patientId, appointmentId: bigger.appointmentId,
        kind: 'package_change', servicePackageIdBefore: bioX1, servicePackageIdAfter: bioX2,
        totalSessionsBefore: 1, totalSessionsAfter: 2, finalPriceBefore: 1200, finalPriceAfter: 2000,
        discountBefore: 0, discountAfter: 0, attendedSessions: 0, paidNetBefore: 0, balanceDelta: 0, balanceAfter: 0,
        createdById: cabinId, createdAt: march(8), clientRequestId: randomUUID(),
      },
    });
    // 7. Segunda sesión de un paquete cuya primera cita fue en febrero: no se espera otra vez.
    const followUp = await newPatient(db);
    const started = await sell(db, followUp, 'bioX2');
    await book(db, followUp, new Date(Date.UTC(2031, 1, 10, 17)), [started.id]);
    await book(db, followUp, march(10), [started.id]);
    // 8. No vino y no tiene nueva fecha.
    await scenario(db, 11, ['hifu'], 'no_show');
    // 9. Cita del periodo todavía por atender.
    await scenario(db, 28, ['hifu'], 'reserved');
    // 10. Vino por HIFU y bioestimulador; el bioestimulador no se hizo ni se cambió por nada.
    const dropped = await scenario(db, 12, ['hifu', 'bio']);
    await removeInCabin(db, dropped.packages[1].id);

    const summary = await getAppointmentSalesSummary(db, PERIOD);

    expect(summary.appointments).toEqual({ attended: 8, pending: 1, noShow: 1, cancelled: 0, continuation: 1 });
    expect(summary.expected).toEqual({
      amount: 6600, treatments: 9, appointments: 8, attendedAmount: 6100, pendingAmount: 500, pendingAppointments: 1,
    });
    expect(summary.missed).toEqual({ amount: 500, treatments: 1, appointments: 1 });
    expect(summary.dropped).toEqual({ count: 1, amount: 1200 });
    expect(summary.cabin).toMatchObject({
      upselling: { count: 3, amount: 2700 },
      extras: { count: 1, amount: 1200 },
      upgrades: { count: 2, amount: 1500 },
      downgrades: { count: 1, amount: 700 },
      sameValue: { count: 1 },
      goldenOffers: 0,
      aboveBooked: 2000,
      appointmentsWithSale: 5,
    });
    // Lo que las citas atendidas terminaron valiendo: 500 + 1200 + 500 + 500 + 1700 + 2000 + 500.
    expect(summary.finalAmount).toBe(6900);
    expect(summary.cabin.bySeller).toEqual([{ userId: cabinId, name: 'Cabina Prueba', upsells: 3, amount: 2700, downgrades: 1 }]);
    expect(summary.eventsTotal).toBe(5);
    expect(summary.events.map((event) => `${event.kind}/${event.how}`).sort()).toEqual([
      'downgrade/replaced', 'extra/sale', 'same/replaced', 'upgrade/package_change', 'upgrade/replaced',
    ]);

    // Fuera del periodo no hay nada de esto; el paquete de febrero se espera en febrero.
    const february = await getAppointmentSalesSummary(db, { dateFrom: '2031-02-01', dateTo: '2031-02-28' });
    expect(february.expected).toMatchObject({ amount: 2000, treatments: 1 });
    expect(february.cabin.upselling.count).toBe(0);
  }, 60_000);
});
