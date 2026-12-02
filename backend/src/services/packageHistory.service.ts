import { Prisma } from '@prisma/client';
import { CONCLUDE_REASONS } from './packageAdjustment.service';

/**
 * Lo que le pasó a un paquete vendido después de la venta, listo para pintar.
 *
 * `service_instance_adjustments` guarda el antes y el después de cada cambio de
 * paquete, conclusión y conclusión deshecha. Aquí se leen con los nombres ya
 * resueltos (paquete, servicio, quién, motivo) para que el historial del
 * paciente, la orden de pago y la cita cuenten lo mismo con las mismas cifras.
 */

type Decimal = Prisma.Decimal;
type Db = Pick<Prisma.TransactionClient, 'serviceInstanceAdjustment'>;

export type PackageEventKind = 'package_change' | 'early_conclusion' | 'conclusion_reversal';

const KINDS: readonly PackageEventKind[] = ['package_change', 'early_conclusion', 'conclusion_reversal'];

export interface PackageRef {
  /** Etiqueta del catálogo («x3»), si la tiene. */
  label: string | null;
  sessions: number;
}

export interface PackageEvent {
  id: string;
  kind: PackageEventKind;
  serviceInstanceId: string;
  paymentOrderId: string | null;
  appointmentId: string | null;
  serviceName: string | null;
  date: Date;
  createdBy: { id: string; firstName: string; lastName: string } | null;
  packageBefore: PackageRef;
  packageAfter: PackageRef;
  finalPriceBefore: number;
  finalPriceAfter: number;
  orderTotalBefore: number | null;
  orderTotalAfter: number | null;
  /** Sesiones realizadas con las que se calculó (conclusión). */
  attendedSessions: number;
  /** Precio por sesión sin descuento usado en la conclusión. */
  unitPriceUsed: number | null;
  /** Con signo: lo que sumó (o restó, al deshacer) al saldo a favor. */
  balanceDelta: number;
  /** Motivo en palabras, si se dio. */
  reasonText: string | null;
  /** La conclusión ya fue deshecha (sigue en la historia, pero no rige). */
  reverted: boolean;
}

const PERSON = { select: { id: true, firstName: true, lastName: true } } as const;
const PACKAGE = { select: { label: true, sessions: true } } as const;

const SELECT = {
  id: true, kind: true, serviceInstanceId: true, paymentOrderId: true, appointmentId: true, createdAt: true,
  totalSessionsBefore: true, totalSessionsAfter: true,
  finalPriceBefore: true, finalPriceAfter: true,
  orderTotalBefore: true, orderTotalAfter: true,
  attendedSessions: true, unitPriceUsed: true, balanceDelta: true,
  reason: true, note: true,
  servicePackageBefore: PACKAGE,
  servicePackageAfter: PACKAGE,
  serviceInstance: { select: { service: { select: { name: true } } } },
  createdBy: PERSON,
  revertedBy: { select: { id: true } },
} satisfies Prisma.ServiceInstanceAdjustmentSelect;

export type PackageEventRow = Prisma.ServiceInstanceAdjustmentGetPayload<{ select: typeof SELECT }>;

const num = (value: Decimal | null): number | null => (value === null ? null : value.toDecimalPlaces(2).toNumber());

/**
 * El motivo como lo leerá una persona. En una conclusión `reason` es un código
 * («patient_declined») y `note` el detalle; en lo demás `reason` ya es texto.
 */
export function reasonText(kind: string, reason: string | null, note: string | null): string | null {
  if (kind === 'early_conclusion' && reason && reason in CONCLUDE_REASONS) {
    const label = CONCLUDE_REASONS[reason as keyof typeof CONCLUDE_REASONS];
    return note ? `${label}: ${note}` : label;
  }
  return [reason, note].filter(Boolean).join(': ') || null;
}

export function toPackageEvent(row: PackageEventRow): PackageEvent {
  return {
    id: row.id,
    kind: row.kind as PackageEventKind,
    serviceInstanceId: row.serviceInstanceId,
    paymentOrderId: row.paymentOrderId,
    appointmentId: row.appointmentId,
    serviceName: row.serviceInstance?.service.name ?? null,
    date: row.createdAt,
    createdBy: row.createdBy,
    // El número de sesiones es el que tenía el paquete vendido en ese momento
    // (el catálogo pudo cambiar después); la etiqueta sí sale del catálogo.
    packageBefore: { label: row.servicePackageBefore.label, sessions: row.totalSessionsBefore },
    packageAfter: { label: row.servicePackageAfter.label, sessions: row.totalSessionsAfter },
    finalPriceBefore: num(row.finalPriceBefore)!,
    finalPriceAfter: num(row.finalPriceAfter)!,
    orderTotalBefore: num(row.orderTotalBefore),
    orderTotalAfter: num(row.orderTotalAfter),
    attendedSessions: row.attendedSessions,
    unitPriceUsed: num(row.unitPriceUsed),
    balanceDelta: num(row.balanceDelta)!,
    reasonText: reasonText(row.kind, row.reason, row.note),
    reverted: row.revertedBy !== null,
  };
}

/** Historia de los paquetes que cumplen `where`, de lo más reciente a lo más antiguo. */
export async function getPackageEvents(
  db: Db,
  where: Prisma.ServiceInstanceAdjustmentWhereInput,
): Promise<PackageEvent[]> {
  const rows = await db.serviceInstanceAdjustment.findMany({
    where: { ...where, kind: { in: [...KINDS] } },
    select: SELECT,
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(toPackageEvent);
}

/** La misma historia repartida por paquete vendido. */
export function groupByPackage(events: readonly PackageEvent[]): Map<string, PackageEvent[]> {
  const byPackage = new Map<string, PackageEvent[]>();
  for (const event of events) {
    const list = byPackage.get(event.serviceInstanceId);
    if (list) list.push(event);
    else byPackage.set(event.serviceInstanceId, [event]);
  }
  return byPackage;
}
