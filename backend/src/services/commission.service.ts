import { Commission, Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

type Decimal = Prisma.Decimal;

/** Estados que cuentan como comisión ganada: las canceladas y rechazadas no suman. */
export const EARNED_COMMISSION_STATUSES = ['pending', 'approved', 'paid'] as const;

/** Por qué canceló el sistema una comisión (columna system_cancel_reason). */
export const SYSTEM_CANCEL_REASON = {
  /** Sobraba: con la regla vieja nacía una por cada sesión atendida. */
  DUPLICATE_PER_SESSION: 'duplicate_per_session',
  /** Se deshizo la atención de la cita que la generó; puede nacer otra. */
  APPOINTMENT_REVERTED: 'appointment_reverted',
} as const;

/**
 * Las comisiones que atan a su paquete: todas, salvo la que el sistema canceló
 * al deshacerse la atención (ya no hay nada calculado sobre ese paquete).
 */
export const BINDING_COMMISSIONS = {
  OR: [
    { systemCancelReason: null },
    { systemCancelReason: { not: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED } },
  ],
} satisfies Prisma.CommissionWhereInput;

/** Lo que hace falta del paquete vendido para calcular su comisión. */
export interface CommissionableServiceInstance {
  id: string;
  serviceId: string;
  servicePackageId: string;
  createdById: string;
  finalPrice: Decimal;
  /** 'upsell' = venta en cabina: no genera comisión sola. */
  saleOrigin?: string | null;
  service: { name: string };
  servicePackage: CommissionSettings;
}

export interface CommissionSettings {
  commissionType: string | null;
  commissionRate: Decimal | null;
  commissionFixedAmount: Decimal | null;
}

export interface EffectiveCommission {
  commissionType: string;
  commissionRate: number | null;
  commissionFixedAmount: number | null;
}

/** Comisión de un paquete del catálogo, como se guarda. */
export interface PackageCommission {
  commissionType: 'percentage' | 'fixed';
  commissionRate: number | null;
  commissionFixedAmount: number | null;
}

const COMMISSION_FIELDS = ['commissionType', 'commissionRate', 'commissionFixedAmount'] as const;

/** ¿La petición trae algo de la comisión del paquete? */
export const touchesCommission = (body: Record<string, unknown>): boolean =>
  COMMISSION_FIELDS.some((field) => body[field] !== undefined);

function commissionNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * La comisión es de cada paquete y va completa: tipo y valor. No hay una
 * comisión del servicio de la que heredar (no es lo mismo vender 1 sesión que
 * un paquete de 3), así que un paquete sin comisión se dice con 0, no dejando
 * el campo vacío.
 */
export function parsePackageCommission(body: Record<string, unknown>): PackageCommission {
  const { commissionType } = body;
  if (commissionType !== 'percentage' && commissionType !== 'fixed') {
    throw new AppError('Indique la comisión del paquete: porcentaje o monto fijo', 400);
  }

  if (commissionType === 'percentage') {
    const rate = commissionNumber(body.commissionRate);
    if (rate === null) {
      throw new AppError('Indique el porcentaje de comisión del paquete (0 si no paga comisión)', 400);
    }
    if (!(rate >= 0 && rate <= 1)) {
      throw new AppError('La tasa de comisión debe estar entre 0 y 1 (0% - 100%)', 400);
    }
    return { commissionType, commissionRate: rate, commissionFixedAmount: null };
  }

  const fixed = commissionNumber(body.commissionFixedAmount);
  if (fixed === null) {
    throw new AppError('Indique el monto de comisión del paquete (0 si no paga comisión)', 400);
  }
  if (!(fixed >= 0)) {
    throw new AppError('El monto fijo de comisión debe ser mayor o igual a 0', 400);
  }
  return { commissionType, commissionRate: null, commissionFixedAmount: Math.round(fixed * 100) / 100 };
}

/**
 * La comisión con la que se calcula un paquete vendido: la de su paquete del
 * catálogo. Un paquete sin tipo (sólo pudo crearlo la versión anterior, que
 * heredaba del servicio) no paga comisión.
 */
export function resolveEffectiveCommission(servicePackage: CommissionSettings): EffectiveCommission {
  return {
    commissionType: servicePackage.commissionType ?? 'percentage',
    commissionRate: servicePackage.commissionRate !== null ? Number(servicePackage.commissionRate) : null,
    commissionFixedAmount:
      servicePackage.commissionFixedAmount !== null ? Number(servicePackage.commissionFixedAmount) : null,
  };
}

/**
 * Calcula el monto de comisión sobre un monto base, dada una configuración
 * de comisión ya resuelta (ver resolveEffectiveCommission).
 */
export function calculateCommissionAmount(
  baseAmount: number | Decimal,
  commission: EffectiveCommission
): { commissionRate: number; commissionAmount: number } {
  if (commission.commissionType === 'fixed') {
    return {
      commissionRate: 0,
      commissionAmount: commission.commissionFixedAmount ?? 0,
    };
  }

  // Sin porcentaje no hay comisión. (Antes un porcentaje vacío pagaba 5 % sin
  // que ninguna pantalla lo dijera; la migración lo dejó escrito en cada paquete.)
  const commissionRate = commission.commissionRate ?? 0;
  return {
    commissionRate,
    commissionAmount: Number(baseAmount) * commissionRate,
  };
}

/**
 * Pone en fila, hasta el final de la transacción, a todo el que vaya a crear la
 * comisión de estos paquetes. Dos "Atender" simultáneos sobre el mismo paquete
 * pasan de a uno: el segundo ya ve la comisión que creó el primero.
 *
 * Es un bloqueo consultivo (pg_advisory_xact_lock) y no un FOR UPDATE sobre
 * service_instances: FOR UPDATE exige el privilegio UPDATE sobre la tabla, y
 * atender una cita no debe depender de un privilegio que administración puede
 * quitarle a un rol desde Empleados → Privilegios. Siempre en orden de id, para
 * que dos citas con los mismos paquetes no se esperen entre sí.
 */
export async function lockPackageCommissions(
  tx: Prisma.TransactionClient,
  serviceInstanceIds: string[],
): Promise<void> {
  const ids = [...new Set(serviceInstanceIds)].sort();
  for (const id of ids) {
    // $executeRaw: la función devuelve void y $queryRaw no sabe leerlo.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`package-commission:${id}`}, 0))`;
  }
}

/**
 * Una comisión automática por paquete vendido: nace al atender su primera sesión y es de
 * quien vendió el paquete. Si el paquete ya tiene una comisión (del estado que
 * sea) no crea otra y devuelve null; la única excepción es la que el sistema
 * canceló porque se deshizo la atención, que sí deja nacer una nueva.
 *
 * El llamador debe haber tomado antes el turno con lockPackageCommissions.
 */
export async function ensurePackageCommission(
  tx: Prisma.TransactionClient,
  serviceInstance: CommissionableServiceInstance,
  appointmentId: string,
): Promise<Commission | null> {
  // La venta en cabina (upselling) no genera comisión sola: la registra una
  // persona y la aprueba administración (manualCommission.service.ts).
  if (serviceInstance.saleOrigin === 'upsell') return null;

  const existing = await tx.commission.findFirst({
    where: {
      serviceInstanceId: serviceInstance.id,
      // Sólo las automáticas: una manual por un cambio en cabina convive con ella.
      origin: 'automatic',
      // Con NULL, "distinto de" no se cumple en SQL: hay que pedirlo aparte.
      OR: [
        { systemCancelReason: null },
        { systemCancelReason: { not: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED } },
      ],
    },
    select: { id: true },
  });
  if (existing) return null;

  // Su servicio de interés ya se comisionó cuando en cabina se cambió por otro
  // (interestCommission.service.ts): si el paquete se retoma, no se paga otra vez.
  const paidAsInterest = await tx.commission.findFirst({
    where: {
      appointmentInterest: { serviceInstanceId: serviceInstance.id },
      status: { in: ['pending', 'approved', 'paid'] },
    },
    select: { id: true },
  });
  if (paidAsInterest) return null;

  const baseAmount = serviceInstance.finalPrice;
  const effectiveCommission = resolveEffectiveCommission(serviceInstance.servicePackage);
  const { commissionRate, commissionAmount } = calculateCommissionAmount(baseAmount, effectiveCommission);

  return tx.commission.create({
    data: {
      salesPersonId: serviceInstance.createdById,
      // Cita de la primera sesión atendida del paquete.
      appointmentId,
      serviceInstanceId: serviceInstance.id,
      serviceId: serviceInstance.serviceId,
      servicePackageId: serviceInstance.servicePackageId,
      commissionRate,
      baseAmount,
      commissionAmount,
      status: 'pending',
      notes: `Comisión por asistencia a ${serviceInstance.service.name}`,
    },
  });
}

/**
 * Una cita deja de estar atendida (vuelve a "en atención" o se cancela): la
 * comisión que nació en ella ya no tiene una atención que la respalde.
 * - Pendiente: la cancela el sistema; nacerá otra en la siguiente sesión
 *   atendida del paquete.
 * - Aprobada o pagada: no se deshace la atención; administración ya la revisó
 *   y debe decidir primero qué hacer con ella.
 */
export async function releasePackageCommissions(
  tx: Prisma.TransactionClient,
  appointmentId: string,
): Promise<number> {
  // Bloquea las comisiones de la cita: una aprobación simultánea espera y no
  // se cuela entre la comprobación y la cancelación.
  const rows = await tx.$queryRaw<{ id: string; status: string; origin: string }[]>`
    SELECT id, status::text AS status, origin FROM commissions
    WHERE appointment_id = ${appointmentId} AND status IN ('pending', 'approved', 'paid')
    ORDER BY id FOR UPDATE`;

  if (rows.some((row) => row.status !== 'pending')) {
    throw new AppError(
      'La comisión de esta cita ya fue aprobada o pagada. Administración debe revisarla antes de deshacer la atención',
      409,
    );
  }
  // Sólo las automáticas: vuelven a nacer solas al atender de nuevo. Una manual
  // la escribió una persona y no renacería; se queda pendiente («esperando
  // asistencia») hasta que la cita se atienda otra vez o administración la rechace.
  const automatic = rows.filter((row) => row.origin !== 'manual');
  if (automatic.length === 0) return 0;

  const { count } = await tx.commission.updateMany({
    where: { id: { in: automatic.map((row) => row.id) } },
    data: { status: 'cancelled', systemCancelReason: SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED },
  });
  return count;
}
