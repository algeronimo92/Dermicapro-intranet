import { Prisma, PrismaClient } from '@prisma/client';
import { clinicDateKey, clinicDayRange, clinicDayStartUtc } from '../utils/dateUtils';
import { cabinChangeAssignments } from './interestCommission.service';
import { SALE_ORIGIN } from './appointmentInterest.service';

/**
 * «Según las citas del periodo» (pantalla Pagos): cuánto valían los
 * tratamientos con que se separaron las citas, y qué pasó en cabina con eso.
 *
 * - Va por la fecha de la cita (días de la clínica), no por la del pago, y son
 *   precios de tratamientos completos, no dinero cobrado.
 * - Lo esperado: cada tratamiento nuevo se cuenta una sola vez, en su primera
 *   cita vigente (reservada, en atención o atendida), al precio con que se
 *   separó. Las citas para continuar un tratamiento no suman otra vez.
 * - En cabina (sólo citas atendidas o en atención):
 *     · venta adicional: algo que el paciente se llevó además de lo separado;
 *     · cambio: se llevó otra cosa en lugar de lo separado, o le cambiaron el
 *       paquete del mismo servicio el día de la cita. Un cambio puede subir
 *       (más caro), bajar (más barato) o quedar igual.
 *   Upselling = ventas adicionales + cambios que subieron. La venta de
 *   productos no entra aquí: no es un tratamiento.
 */

export type CabinEventKind = 'extra' | 'upgrade' | 'downgrade' | 'same';

export interface CabinEvent {
  appointmentId: string;
  appointmentDate: Date;
  patientName: string;
  kind: CabinEventKind;
  /** Cómo ocurrió: venta además de lo separado, otro tratamiento en lugar del separado, u otro paquete del mismo servicio. */
  how: 'sale' | 'replaced' | 'package_change';
  goldenOffer: boolean;
  /** Lo que estaba separado (null en una venta adicional). */
  from: { label: string; price: number } | null;
  to: { label: string; price: number };
  /** to.price − from.price; en una venta adicional, su precio completo. */
  difference: number;
  sellerName: string | null;
}

export interface AppointmentSalesSummary {
  /** Día de la clínica desde el que se registra qué se separó y qué se vendió en cabina; null = aún no hay datos. */
  trackedSince: string | null;
  /** El periodo no tiene inicio o empieza antes de `trackedSince`. */
  partlyUntracked: boolean;
  appointments: { attended: number; pending: number; noShow: number; cancelled: number; continuation: number };
  expected: {
    amount: number;
    treatments: number;
    appointments: number;
    attendedAmount: number;
    pendingAmount: number;
    pendingAppointments: number;
  };
  /** Separado por pacientes que no vinieron y no tienen nueva fecha. No está en lo esperado. */
  missed: { amount: number; treatments: number; appointments: number };
  cabin: {
    /** Citas atendidas desde `trackedSince`, y en cuántas hubo venta o cambio. */
    appointmentsBase: number;
    appointmentsWithSale: number;
    /** Ventas adicionales + cambios que subieron: cuántos y cuánto sumaron sobre lo separado. */
    upselling: { count: number; amount: number };
    extras: { count: number; amount: number };
    upgrades: { count: number; amount: number };
    /** Cambios a algo más barato: cuánto restaron (en positivo). */
    downgrades: { count: number; amount: number };
    sameValue: { count: number };
    goldenOffers: number;
    /** upselling.amount − downgrades.amount (puede ser negativo). */
    aboveBooked: number;
    bySeller: { userId: string; name: string; upsells: number; amount: number; downgrades: number }[];
  };
  /** Separado en citas atendidas que no se hizo ni se cambió por otra cosa. */
  dropped: { count: number; amount: number };
  /** expected.attendedAmount − dropped.amount + cabin.aboveBooked */
  finalAmount: number;
  /** Cada venta o cambio en cabina, del más reciente al más antiguo (tope EVENTS_LIMIT). */
  events: CabinEvent[];
  eventsTotal: number;
}

export const EVENTS_LIMIT = 200;

// ── Filas que lee el resumen ────────────────────────────────────────────────

export interface InterestRow {
  id: string;
  appointmentId: string;
  status: string;
  appointmentDate: Date;
  patientName: string;
  serviceInstanceId: string | null;
  label: string;
  price: number;
  createdAt: Date;
  /** Su paquete ya no existe o no tiene sesión en ninguna cita vigente. */
  notDone: boolean;
}

export interface SaleRow {
  id: string;
  goldenOfferSaleId: string | null;
  appointmentId: string;
  appointmentDate: Date;
  patientName: string;
  label: string;
  amount: number;
  createdAt: Date;
  sellerId: string;
}

/** Cambio de paquete (mismo servicio) de un tratamiento separado. */
export interface PackageChangeRow {
  serviceInstanceId: string;
  priceBefore: number;
  priceAfter: number;
  labelAfter: string;
  createdAt: Date;
  createdById: string;
  /** Fecha de la cita desde la que se pidió (null en cambios sin cita). */
  requestedOnDate: Date | null;
}

export interface SummaryInput {
  dateFrom: string | null;
  trackedSince: string | null;
  statusCounts: Partial<Record<string, number>>;
  appointmentsBase: number;
  interests: InterestRow[];
  sales: SaleRow[];
  packageChanges: PackageChangeRow[];
  sellerNames: ReadonlyMap<string, string>;
}

const ATTENDED: readonly string[] = ['attended', 'in_progress'];
const cents = (value: number): number => Math.round(value * 100);
const soles = (value: number): number => value / 100;

/**
 * Un cambio de paquete cuenta como hecho en cabina si se hizo el día de la
 * cita desde la que se pidió, o después. Antes de ese día es una corrección de
 * la reserva: sólo cambia lo que se esperaba.
 */
const madeInCabin = (change: PackageChangeRow): boolean =>
  change.requestedOnDate !== null && clinicDateKey(change.createdAt) >= clinicDateKey(change.requestedOnDate);

const kindOf = (difference: number): CabinEventKind => (difference > 0 ? 'upgrade' : difference < 0 ? 'downgrade' : 'same');

/** Todo el cálculo, sin base de datos (lo que prueban los tests). En céntimos, para que las sumas cuadren. */
export function summarizeAppointmentSales(input: SummaryInput): AppointmentSalesSummary {
  const changesByInstance = new Map<string, PackageChangeRow[]>();
  for (const change of input.packageChanges) {
    const list = changesByInstance.get(change.serviceInstanceId) ?? [];
    list.push(change);
    changesByInstance.set(change.serviceInstanceId, list);
  }

  // Lo esperado de cada fila: el precio con que se separó, corregido por los
  // cambios de paquete hechos antes del día de la cita.
  const expectedCents = (row: InterestRow): number => {
    const corrections = (row.serviceInstanceId ? changesByInstance.get(row.serviceInstanceId) ?? [] : [])
      .filter((change) => !madeInCabin(change));
    return cents(row.price) + corrections.reduce((sum, c) => sum + cents(c.priceAfter) - cents(c.priceBefore), 0);
  };

  const live = input.interests.filter((row) => row.status !== 'no_show');
  const missedRows = input.interests.filter((row) => row.status === 'no_show');
  const attendedRows = live.filter((row) => ATTENDED.includes(row.status));
  const pendingRows = live.filter((row) => !ATTENDED.includes(row.status));
  const sum = (rows: InterestRow[]) => rows.reduce((total, row) => total + expectedCents(row), 0);
  const appointmentsOf = (rows: InterestRow[]) => new Set(rows.map((row) => row.appointmentId)).size;

  // Una golden offer es una sola venta, aunque cobre más de un paquete.
  interface Unit { id: string; goldenOfferSaleId: string | null; appointmentId: string; appointmentDate: Date; patientName: string; label: string; cents: number; createdAt: Date; sellerId: string }
  const units = new Map<string, Unit>();
  for (const sale of input.sales) {
    const key = sale.goldenOfferSaleId ?? sale.id;
    const unit = units.get(key);
    if (!unit) {
      units.set(key, { ...sale, id: key, cents: cents(sale.amount) });
    } else {
      unit.cents += cents(sale.amount);
      unit.label = `${unit.label} + ${sale.label}`;
      if (sale.createdAt < unit.createdAt) unit.createdAt = sale.createdAt;
    }
  }

  const events: (CabinEvent & { sellerId: string | null; at: Date })[] = [];
  let droppedCount = 0;
  let droppedCents = 0;

  const unitsByAppointment = new Map<string, Unit[]>();
  for (const unit of units.values()) {
    unitsByAppointment.set(unit.appointmentId, [...(unitsByAppointment.get(unit.appointmentId) ?? []), unit]);
  }
  const attendedByAppointment = new Map<string, InterestRow[]>();
  for (const row of attendedRows) {
    attendedByAppointment.set(row.appointmentId, [...(attendedByAppointment.get(row.appointmentId) ?? []), row]);
  }

  for (const appointmentId of new Set([...unitsByAppointment.keys(), ...attendedByAppointment.keys()])) {
    const sold = unitsByAppointment.get(appointmentId) ?? [];
    const rows = attendedByAppointment.get(appointmentId) ?? [];
    const notDone = rows.filter((row) => row.notDone)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    // La misma regla que las comisiones: por cada tratamiento separado que no
    // se hizo, una venta de cabina es un cambio (la golden offer primero).
    const replaced = cabinChangeAssignments(
      sold.map((unit) => ({ id: unit.id, service: { name: unit.label }, saleOrigin: SALE_ORIGIN.UPSELL, isGift: false, goldenOfferSaleId: unit.goldenOfferSaleId, createdAt: unit.createdAt })),
      notDone,
    );
    for (const unit of sold) {
      const interest = replaced.get(unit.id);
      const difference = unit.cents - (interest ? expectedCents(interest) : 0);
      events.push({
        appointmentId, appointmentDate: unit.appointmentDate, patientName: unit.patientName,
        kind: interest ? kindOf(difference) : 'extra',
        how: interest ? 'replaced' : 'sale',
        goldenOffer: unit.goldenOfferSaleId !== null,
        from: interest ? { label: interest.label, price: soles(expectedCents(interest)) } : null,
        to: { label: unit.label, price: soles(unit.cents) },
        difference: soles(difference),
        sellerName: input.sellerNames.get(unit.sellerId) ?? null,
        sellerId: unit.sellerId, at: unit.createdAt,
      });
    }
    const replacedIds = new Set([...replaced.values()].map((row) => row.id));
    for (const row of notDone.filter((r) => !replacedIds.has(r.id))) {
      droppedCount += 1;
      droppedCents += expectedCents(row);
    }
    // Cambio de paquete del mismo servicio hecho el día de la cita: el
    // tratamiento separado sigue ahí, con otro tamaño y otro precio.
    for (const row of rows.filter((r) => !r.notDone && r.serviceInstanceId)) {
      const inCabin = (changesByInstance.get(row.serviceInstanceId!) ?? []).filter(madeInCabin)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      if (inCabin.length === 0) continue;
      const last = inCabin[inCabin.length - 1];
      const before = expectedCents(row);
      const difference = inCabin.reduce((total, c) => total + cents(c.priceAfter) - cents(c.priceBefore), 0);
      events.push({
        appointmentId, appointmentDate: row.appointmentDate, patientName: row.patientName,
        kind: kindOf(difference), how: 'package_change', goldenOffer: false,
        from: { label: row.label, price: soles(before) },
        to: { label: last.labelAfter, price: soles(before + difference) },
        difference: soles(difference),
        sellerName: input.sellerNames.get(last.createdById) ?? null,
        sellerId: last.createdById, at: last.createdAt,
      });
    }
  }

  const of = (kind: CabinEventKind) => events.filter((event) => event.kind === kind);
  const total = (list: typeof events) => list.reduce((sumCents, event) => sumCents + Math.abs(cents(event.difference)), 0);
  const extras = of('extra');
  const upgrades = of('upgrade');
  const downgrades = of('downgrade');
  const upsellingCents = total(extras) + total(upgrades);
  const aboveBookedCents = upsellingCents - total(downgrades);

  const sellers = new Map<string, { userId: string; name: string; upsells: number; cents: number; downgrades: number }>();
  for (const event of events) {
    if (!event.sellerId) continue;
    const entry = sellers.get(event.sellerId)
      ?? { userId: event.sellerId, name: event.sellerName ?? '—', upsells: 0, cents: 0, downgrades: 0 };
    if (event.kind === 'extra' || event.kind === 'upgrade') { entry.upsells += 1; entry.cents += cents(event.difference); }
    if (event.kind === 'downgrade') entry.downgrades += 1;
    sellers.set(event.sellerId, entry);
  }

  const counts = input.statusCounts;
  const liveAppointments = (counts.attended ?? 0) + (counts.in_progress ?? 0) + (counts.reserved ?? 0);
  const attendedCents = sum(attendedRows);
  const pendingCents = sum(pendingRows);
  const sorted = [...events].sort((a, b) => b.appointmentDate.getTime() - a.appointmentDate.getTime() || b.at.getTime() - a.at.getTime());

  return {
    trackedSince: input.trackedSince,
    partlyUntracked: input.trackedSince === null || input.dateFrom === null || input.dateFrom < input.trackedSince,
    appointments: {
      attended: (counts.attended ?? 0) + (counts.in_progress ?? 0),
      pending: counts.reserved ?? 0,
      noShow: counts.no_show ?? 0,
      cancelled: counts.cancelled ?? 0,
      continuation: Math.max(0, liveAppointments - appointmentsOf(live)),
    },
    expected: {
      amount: soles(attendedCents + pendingCents),
      treatments: live.length,
      appointments: appointmentsOf(live),
      attendedAmount: soles(attendedCents),
      pendingAmount: soles(pendingCents),
      pendingAppointments: appointmentsOf(pendingRows),
    },
    missed: { amount: soles(sum(missedRows)), treatments: missedRows.length, appointments: appointmentsOf(missedRows) },
    cabin: {
      appointmentsBase: input.appointmentsBase,
      appointmentsWithSale: new Set(events.map((event) => event.appointmentId)).size,
      upselling: { count: extras.length + upgrades.length, amount: soles(upsellingCents) },
      extras: { count: extras.length, amount: soles(total(extras)) },
      upgrades: { count: upgrades.length, amount: soles(total(upgrades)) },
      downgrades: { count: downgrades.length, amount: soles(total(downgrades)) },
      sameValue: { count: of('same').length },
      goldenOffers: events.filter((event) => event.goldenOffer).length,
      aboveBooked: soles(aboveBookedCents),
      bySeller: [...sellers.values()]
        .map(({ cents: amount, ...seller }) => ({ ...seller, amount: soles(amount) }))
        .sort((a, b) => b.amount - a.amount || b.upsells - a.upsells || a.name.localeCompare(b.name)),
    },
    dropped: { count: droppedCount, amount: soles(droppedCents) },
    finalAmount: soles(attendedCents - droppedCents + aboveBookedCents),
    events: sorted.slice(0, EVENTS_LIMIT).map(({ sellerId: _sellerId, at: _at, ...event }) => event),
    eventsTotal: events.length,
  };
}

// ── Lectura ────────────────────────────────────────────────────────────────

type Db = Pick<PrismaClient, '$queryRaw' | 'appointment' | 'appointmentInterest' | 'serviceInstanceAdjustment' | 'user'>;

/** Las columnas son `timestamp` sin zona (UTC): el límite va como texto sin zona, para no depender de la sesión. */
const stamp = (date: Date) => Prisma.sql`${date.toISOString().slice(0, 23).replace('T', ' ')}::timestamp`;

const inRange = (range: { gte?: Date; lt?: Date }) => Prisma.sql`
  ${range.gte ? Prisma.sql`AND a.scheduled_date >= ${stamp(range.gte)}` : Prisma.empty}
  ${range.lt ? Prisma.sql`AND a.scheduled_date < ${stamp(range.lt)}` : Prisma.empty}`;

const LABEL = Prisma.sql`sv.name || COALESCE(' ' || sp.label, '')`;
const PATIENT = Prisma.sql`btrim(p.first_name || ' ' || p.last_name)`;

interface RawInterest {
  id: string; appointment_id: string; status: string; scheduled_date: Date; patient_name: string;
  service_instance_id: string | null; label: string; price: Prisma.Decimal; created_at: Date; not_done: boolean;
}
interface RawSale {
  id: string; golden_offer_sale_id: string | null; appointment_id: string; scheduled_date: Date; patient_name: string;
  label: string; amount: Prisma.Decimal; created_at: Date; seller_id: string;
}

export async function getAppointmentSalesSummary(
  db: Db,
  period: { dateFrom: string | null; dateTo: string | null },
): Promise<AppointmentSalesSummary> {
  const range = clinicDayRange(period.dateFrom ?? undefined, period.dateTo ?? undefined) ?? {};
  const bounded = range.gte !== undefined || range.lt !== undefined;

  // Tratamientos separados: en una cita vigente, la primera cita vigente de ese
  // paquete en toda la historia (así un paquete de 6 sesiones cuenta una vez);
  // en una cita a la que no vino, sólo si no se reagendó ni tiene otra cita.
  const interests = await db.$queryRaw<RawInterest[]>`
    SELECT i.id, i.appointment_id, a.status::text AS status, a.scheduled_date, ${PATIENT} AS patient_name,
           i.service_instance_id, ${LABEL} AS label, i.price, i.created_at,
           (i.service_instance_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM sessions s JOIN appointments ax ON ax.id = s.appointment_id
              WHERE s.service_instance_id = i.service_instance_id AND s.deleted_at IS NULL
                AND ax.status IN ('reserved', 'in_progress', 'attended'))) AS not_done
    FROM appointment_interests i
    JOIN appointments a ON a.id = i.appointment_id
    JOIN patients p ON p.id = a.patient_id
    JOIN services sv ON sv.id = i.service_id
    JOIN service_packages sp ON sp.id = i.service_package_id
    LEFT JOIN service_instances si ON si.id = i.service_instance_id
    WHERE a.status IN ('reserved', 'in_progress', 'attended', 'no_show')
      ${inRange(range)}
      AND (si.id IS NULL OR si.sale_origin <> 'upsell')
      AND CASE WHEN a.status <> 'no_show' THEN
            i.service_instance_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM appointment_interests i2 JOIN appointments a2 ON a2.id = i2.appointment_id
              WHERE i2.service_instance_id = i.service_instance_id
                AND a2.status IN ('reserved', 'in_progress', 'attended')
                AND (a2.scheduled_date, a2.id) < (a.scheduled_date, a.id))
          ELSE
            NOT EXISTS (SELECT 1 FROM appointment_changes c WHERE c.replaced_appointment_id = a.id)
            AND (i.service_instance_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM appointment_interests i2 JOIN appointments a2 ON a2.id = i2.appointment_id
              WHERE i2.service_instance_id = i.service_instance_id AND a2.id <> a.id
                AND (a2.status IN ('reserved', 'in_progress', 'attended')
                     OR (a2.status = 'no_show' AND (a2.scheduled_date, a2.id) > (a.scheduled_date, a.id)))))
          END`;

  // Ventas en cabina: una fila por paquete cobrado (el regalo de una golden
  // offer no). Su cita es la de la golden offer si se atendió; si no, la
  // primera cita vigente con una sesión del paquete. Un tratamiento concluido
  // después vale lo que valía al venderse.
  const sales = await db.$queryRaw<RawSale[]>`
    WITH sold AS (
      SELECT si.id, si.golden_offer_sale_id, si.created_at, ${LABEL} AS label,
             COALESCE(gos.sold_by_id, si.created_by_id) AS seller_id,
             COALESCE((SELECT adj.final_price_before FROM service_instance_adjustments adj
                       WHERE adj.service_instance_id = si.id AND adj.kind = 'early_conclusion'
                         AND NOT EXISTS (SELECT 1 FROM service_instance_adjustments r WHERE r.reverts_adjustment_id = adj.id)
                       ORDER BY adj.created_at DESC LIMIT 1), si.final_price) AS amount,
             COALESCE(
               (SELECT ga.id FROM appointments ga
                WHERE ga.id = gos.appointment_id AND ga.status IN ('in_progress', 'attended')),
               (SELECT a1.id FROM sessions s1 JOIN appointments a1 ON a1.id = s1.appointment_id
                WHERE s1.service_instance_id = si.id AND s1.deleted_at IS NULL
                  AND a1.status IN ('reserved', 'in_progress', 'attended')
                ORDER BY a1.scheduled_date, a1.id LIMIT 1)) AS appointment_id
      FROM service_instances si
      JOIN services sv ON sv.id = si.service_id
      JOIN service_packages sp ON sp.id = si.service_package_id
      LEFT JOIN golden_offer_sales gos ON gos.id = si.golden_offer_sale_id
      WHERE si.sale_origin = 'upsell' AND si.is_gift = false
    )
    SELECT sold.id, sold.golden_offer_sale_id, sold.appointment_id, a.scheduled_date, ${PATIENT} AS patient_name,
           sold.label, sold.amount, sold.created_at, sold.seller_id
    FROM sold
    JOIN appointments a ON a.id = sold.appointment_id
    JOIN patients p ON p.id = a.patient_id
    WHERE a.status IN ('in_progress', 'attended')
      ${inRange(range)}`;

  const instanceIds = [...new Set(interests.map((row) => row.service_instance_id).filter((id): id is string => id !== null))];
  const packageChanges = instanceIds.length === 0 ? [] : await db.serviceInstanceAdjustment.findMany({
    where: { kind: 'package_change', serviceInstanceId: { in: instanceIds } },
    select: {
      serviceInstanceId: true, finalPriceBefore: true, finalPriceAfter: true, createdAt: true, createdById: true,
      appointment: { select: { scheduledDate: true } },
      servicePackageAfter: { select: { label: true, service: { select: { name: true } } } },
    },
  });

  const statusRows = await db.appointment.groupBy({
    by: ['status'], where: bounded ? { scheduledDate: range } : {}, _count: { _all: true },
  });
  const firstTracked = await db.appointmentInterest.aggregate({ where: { source: 'booking' }, _min: { createdAt: true } });
  const trackedSince = firstTracked._min.createdAt ? clinicDateKey(firstTracked._min.createdAt) : null;
  let appointmentsBase = 0;
  if (trackedSince !== null) {
    const trackedStart = clinicDayStartUtc(trackedSince);
    const gte = range.gte && range.gte > trackedStart ? range.gte : trackedStart;
    appointmentsBase = await db.appointment.count({
      where: { status: { in: ['attended', 'in_progress'] }, scheduledDate: { gte, ...(range.lt ? { lt: range.lt } : {}) } },
    });
  }

  const sellerIds = [...new Set([...sales.map((sale) => sale.seller_id), ...packageChanges.map((change) => change.createdById)])];
  const sellers = sellerIds.length === 0 ? [] : await db.user.findMany({
    where: { id: { in: sellerIds } }, select: { id: true, firstName: true, lastName: true },
  });

  return summarizeAppointmentSales({
    dateFrom: period.dateFrom,
    trackedSince,
    statusCounts: Object.fromEntries(statusRows.map((row) => [row.status, row._count._all])),
    appointmentsBase,
    interests: interests.map((row) => ({
      id: row.id, appointmentId: row.appointment_id, status: row.status, appointmentDate: row.scheduled_date,
      patientName: row.patient_name, serviceInstanceId: row.service_instance_id, label: row.label,
      price: Number(row.price), createdAt: row.created_at, notDone: row.not_done,
    })),
    sales: sales.map((row) => ({
      id: row.id, goldenOfferSaleId: row.golden_offer_sale_id, appointmentId: row.appointment_id,
      appointmentDate: row.scheduled_date, patientName: row.patient_name, label: row.label,
      amount: Number(row.amount), createdAt: row.created_at, sellerId: row.seller_id,
    })),
    packageChanges: packageChanges.map((change) => ({
      serviceInstanceId: change.serviceInstanceId,
      priceBefore: Number(change.finalPriceBefore), priceAfter: Number(change.finalPriceAfter),
      labelAfter: `${change.servicePackageAfter.service.name}${change.servicePackageAfter.label ? ` ${change.servicePackageAfter.label}` : ''}`,
      createdAt: change.createdAt, createdById: change.createdById,
      requestedOnDate: change.appointment?.scheduledDate ?? null,
    })),
    sellerNames: new Map(sellers.map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()])),
  });
}
