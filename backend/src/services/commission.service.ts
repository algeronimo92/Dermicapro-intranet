import { Commission, Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { hasCabinReservation } from './cabinReservation.service';
import { goldenOfferCabinCommission } from './goldenOffer.service';

type Decimal = Prisma.Decimal;

/** Estados que cuentan como comisión ganada: las canceladas y rechazadas no suman. */
export const EARNED_COMMISSION_STATUSES = ['pending', 'approved', 'paid'] as const;

/** Por qué canceló el sistema una comisión (columna system_cancel_reason). */
export const SYSTEM_CANCEL_REASON = {
  /** Sobraba: con la regla vieja nacía una por cada sesión atendida. */
  DUPLICATE_PER_SESSION: 'duplicate_per_session',
  /** Se deshizo la atención de la cita que la generó; puede nacer otra. */
  APPOINTMENT_REVERTED: 'appointment_reverted',
  /** Se anuló la separación (adelanto) de la que dependía; puede nacer otra con un adelanto válido. */
  RESERVATION_VOIDED: 'reservation_voided',
} as const;

/** Cancelaciones del sistema que no cuentan: dejan nacer otra comisión del mismo paquete. */
const REBORN_CANCEL_REASONS: string[] = [
  SYSTEM_CANCEL_REASON.APPOINTMENT_REVERTED,
  SYSTEM_CANCEL_REASON.RESERVATION_VOIDED,
];

/**
 * Las comisiones que atan a su paquete: todas, salvo la que el sistema canceló
 * al deshacerse la atención (ya no hay nada calculado sobre ese paquete).
 */
export const BINDING_COMMISSIONS = {
  OR: [
    { systemCancelReason: null },
    { systemCancelReason: { notIn: REBORN_CANCEL_REASONS } },
  ],
} satisfies Prisma.CommissionWhereInput;

/** Lo que hace falta del paquete vendido para calcular su comisión. */
export interface CommissionableServiceInstance {
  id: string;
  serviceId: string;
  servicePackageId: string;
  createdById: string;
  finalPrice: Decimal;
  /** 'upsell' = vendido en cabina (agregado en Editar cita por quien no separó la cita). */
  saleOrigin?: string | null;
  /** Salió de una venta de golden offer: su comisión es la de la oferta, no la del paquete. */
  goldenOfferSaleId?: string | null;
  /** El regalo de una golden offer: no genera comisión. */
  isGift?: boolean | null;
  service: { name: string };
  servicePackage: PackageCommissionTables;
}

export interface CommissionSettings {
  commissionType: string | null;
  commissionRate: Decimal | null;
  commissionFixedAmount: Decimal | null;
}

/**
 * Con qué cuadro del paquete se calcula una comisión (reglas del dueño,
 * 2026-12-02). Lo decide el rol de quien vendió:
 * - `sales`: vendedores. Siempre por el servicio de interés de la cita.
 * - `cabin_change`: personal de cabina que cambió el servicio de interés por
 *   otro. Paga menos que una venta porque quien separó la cita también comisiona.
 * - `cabin_sale`: personal de cabina que vendió el tratamiento.
 * Personal de cabina es todo el que no es vendedor: médico, asistentes y
 * administración.
 */
export const COMMISSION_SCHEMES = ['sales', 'cabin_change', 'cabin_sale'] as const;
export type CommissionScheme = typeof COMMISSION_SCHEMES[number];

/** Los tres cuadros de un paquete del catálogo, como están en la tabla. */
export interface PackageCommissionTables extends CommissionSettings {
  cabinChangeCommissionType?: string | null;
  cabinChangeCommissionRate?: Decimal | null;
  cabinChangeCommissionFixedAmount?: Decimal | null;
  cabinSaleCommissionType?: string | null;
  cabinSaleCommissionRate?: Decimal | null;
  cabinSaleCommissionFixedAmount?: Decimal | null;
}

/** Prefijo de las columnas (y de los campos de la petición) de cada cuadro. */
const SCHEME_FIELDS = {
  sales: { type: 'commissionType', rate: 'commissionRate', fixed: 'commissionFixedAmount' },
  cabin_change: {
    type: 'cabinChangeCommissionType',
    rate: 'cabinChangeCommissionRate',
    fixed: 'cabinChangeCommissionFixedAmount',
  },
  cabin_sale: {
    type: 'cabinSaleCommissionType',
    rate: 'cabinSaleCommissionRate',
    fixed: 'cabinSaleCommissionFixedAmount',
  },
} as const satisfies Record<CommissionScheme, { type: string; rate: string; fixed: string }>;

const SCHEME_LABEL: Record<CommissionScheme, string> = {
  sales: 'de vendedores',
  cabin_change: 'de cabina por cambio',
  cabin_sale: 'de cabina por venta',
};

/**
 * El cuadro que le toca a quien vendió. `replacedInterest`: lo vendido ocupó
 * el lugar del servicio de interés de la cita (sólo importa en cabina).
 */
export function commissionSchemeFor(sellerRoleName: string | null | undefined, replacedInterest: boolean): CommissionScheme {
  if (sellerRoleName === 'sales') return 'sales';
  return replacedInterest ? 'cabin_change' : 'cabin_sale';
}

/** La configuración de uno de los cuadros del paquete, con la forma de siempre. */
export function commissionSettingsOf(servicePackage: PackageCommissionTables, scheme: CommissionScheme): CommissionSettings {
  const fields = SCHEME_FIELDS[scheme];
  return {
    commissionType: servicePackage[fields.type] ?? null,
    commissionRate: servicePackage[fields.rate] ?? null,
    commissionFixedAmount: servicePackage[fields.fixed] ?? null,
  };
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

/** ¿La petición trae algo de ese cuadro de comisión del paquete? */
const touchesScheme = (body: Record<string, unknown>, scheme: CommissionScheme): boolean =>
  Object.values(SCHEME_FIELDS[scheme]).some((field) => body[field] !== undefined);

/** ¿La petición trae algo de la comisión de vendedores del paquete? */
export const touchesCommission = (body: Record<string, unknown>): boolean => touchesScheme(body, 'sales');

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
  return parseSchemeCommission(body, 'sales');
}

function parseSchemeCommission(body: Record<string, unknown>, scheme: CommissionScheme): PackageCommission {
  const fields = SCHEME_FIELDS[scheme];
  // El cuadro de vendedores conserva sus mensajes de siempre; los de cabina dicen cuál es.
  const which = scheme === 'sales' ? '' : ` ${SCHEME_LABEL[scheme]}`;
  const commissionType = body[fields.type];
  if (commissionType !== 'percentage' && commissionType !== 'fixed') {
    throw new AppError(`Indique la comisión${which} del paquete: porcentaje o monto fijo`, 400);
  }

  if (commissionType === 'percentage') {
    const rate = commissionNumber(body[fields.rate]);
    if (rate === null) {
      throw new AppError(`Indique el porcentaje de comisión${which} del paquete (0 si no paga comisión)`, 400);
    }
    if (!(rate >= 0 && rate <= 1)) {
      throw new AppError(`La tasa de comisión${which} debe estar entre 0 y 1 (0% - 100%)`, 400);
    }
    return { commissionType, commissionRate: rate, commissionFixedAmount: null };
  }

  const fixed = commissionNumber(body[fields.fixed]);
  if (fixed === null) {
    throw new AppError(`Indique el monto de comisión${which} del paquete (0 si no paga comisión)`, 400);
  }
  if (!(fixed >= 0)) {
    throw new AppError(`El monto fijo de comisión${which} debe ser mayor o igual a 0`, 400);
  }
  return { commissionType, commissionRate: null, commissionFixedAmount: Math.round(fixed * 100) / 100 };
}

/** Columnas de los cuadros de cabina que la petición trae, listas para guardar. */
export type CabinCommissionData = Partial<Record<
  | 'cabinChangeCommissionType' | 'cabinSaleCommissionType', 'percentage' | 'fixed'
> & Record<
  | 'cabinChangeCommissionRate' | 'cabinChangeCommissionFixedAmount'
  | 'cabinSaleCommissionRate' | 'cabinSaleCommissionFixedAmount', number | null
>>;

/**
 * Los cuadros de cabina del paquete («por cambio» y «por venta»). Son
 * opcionales en la petición: la versión anterior de la pantalla no los envía
 * (despliegue blue-green) y un cuadro que no llega no se toca. El que llega,
 * llega completo: tipo y valor, igual que el de vendedores.
 */
export function parseCabinCommissions(body: Record<string, unknown>): CabinCommissionData {
  const data: CabinCommissionData = {};
  for (const scheme of ['cabin_change', 'cabin_sale'] as const) {
    if (!touchesScheme(body, scheme)) continue;
    const fields = SCHEME_FIELDS[scheme];
    const parsed = parseSchemeCommission(body, scheme);
    Object.assign(data, {
      [fields.type]: parsed.commissionType,
      [fields.rate]: parsed.commissionRate,
      [fields.fixed]: parsed.commissionFixedAmount,
    });
  }
  return data;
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
 * Se calcula con el cuadro del paquete que le toca a quien lo vendió
 * (commissionSchemeFor): vendedores, o personal de cabina «por cambio»
 * (`replacedInterest`: ocupó el lugar del servicio de interés de la cita) o
 * «por venta». Al personal de cabina, lo que agenda al separar la cita sólo le
 * comisiona con la separación mínima pagada (cabinReservation.service.ts); lo
 * que vende el mismo día de la atención, siempre. Un cuadro de cabina en 0 no deja fila: antes de existir estos
 * cuadros la venta en cabina no generaba comisión, y sin monto sigue sin hacerlo.
 *
 * El llamador debe haber tomado antes el turno con lockPackageCommissions.
 */
export async function ensurePackageCommission(
  tx: Prisma.TransactionClient,
  serviceInstance: CommissionableServiceInstance,
  appointmentId: string,
  options: {
    replacedInterest?: boolean;
    /** Lo que cobra quien separó la cita por el servicio de interés que este paquete reemplazó. */
    sellerInterestCommission?: number;
  } = {},
): Promise<Commission | null> {
  // El regalo de una golden offer no comisiona.
  if (serviceInstance.isGift) return null;

  const existing = await tx.commission.findFirst({
    where: {
      serviceInstanceId: serviceInstance.id,
      // Sólo las automáticas: una manual por un cambio en cabina convive con ella.
      origin: 'automatic',
      // Con NULL, "distinto de" no se cumple en SQL: hay que pedirlo aparte.
      OR: [
        { systemCancelReason: null },
        { systemCancelReason: { notIn: REBORN_CANCEL_REASONS } },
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

  if (serviceInstance.goldenOfferSaleId) {
    if (!(await isFirstAttendedAppointment(tx, serviceInstance.id, appointmentId))) return null;
    return createGoldenOfferCommission(tx, serviceInstance, appointmentId, options);
  }

  const scheme = commissionSchemeFor(
    await sellerRoleName(tx, serviceInstance.createdById),
    options.replacedInterest === true,
  );
  // La comisión de cabina se decide una sola vez, en la primera sesión atendida
  // del paquete: ahí se sabe si fue un cambio (no paga) o una venta. Si entonces
  // no pagó, una sesión posterior no la crea: en esa otra cita ya no hay un
  // servicio de interés que comparar y el cambio pasaría por venta. Tampoco se
  // crea para lo vendido en cabina antes de que existieran estos cuadros.
  if (scheme !== 'sales' && !(await isFirstAttendedAppointment(tx, serviceInstance.id, appointmentId))) {
    return null;
  }
  const baseAmount = serviceInstance.finalPrice;
  const effectiveCommission = resolveEffectiveCommission(commissionSettingsOf(serviceInstance.servicePackage, scheme));
  const { commissionRate, commissionAmount } = calculateCommissionAmount(baseAmount, effectiveCommission);
  if (scheme !== 'sales' && !(commissionAmount > 0)) return null;
  // Lo que el personal de cabina agenda sólo le comisiona si la cita se separó
  // con el adelanto mínimo. Lo que vende el mismo día de la atención (upsell)
  // no lo necesita, y a los vendedores no se les exige.
  if (scheme !== 'sales' && serviceInstance.saleOrigin !== 'upsell'
    && !(await hasCabinReservation(tx, serviceInstance.id))) {
    return null;
  }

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
      scheme,
      status: 'pending',
      notes: COMMISSION_NOTE[scheme](serviceInstance.service.name),
    },
  });
}

/**
 * La comisión de una golden offer es de quien la vendió en cabina y no sale
 * de los cuadros del paquete sino de la oferta: su comisión total menos lo que
 * cobra quien separó la cita por el servicio de interés que la oferta
 * reemplazó. Si no reemplazó nada (el paciente se hizo lo suyo y además tomó
 * la oferta), es el total. Exige que la separación de la venta siga en pie.
 */
async function createGoldenOfferCommission(
  tx: Prisma.TransactionClient,
  serviceInstance: CommissionableServiceInstance,
  appointmentId: string,
  options: { replacedInterest?: boolean; sellerInterestCommission?: number },
): Promise<Commission | null> {
  const replaced = options.replacedInterest === true;
  const commissionAmount = await goldenOfferCabinCommission(
    tx,
    serviceInstance,
    replaced ? options.sellerInterestCommission ?? 0 : 0,
  );
  if (commissionAmount === null) return null;

  return tx.commission.create({
    data: {
      salesPersonId: serviceInstance.createdById,
      appointmentId,
      serviceInstanceId: serviceInstance.id,
      serviceId: serviceInstance.serviceId,
      servicePackageId: serviceInstance.servicePackageId,
      commissionRate: 0,
      baseAmount: serviceInstance.finalPrice,
      commissionAmount,
      scheme: replaced ? 'cabin_change' : 'cabin_sale',
      status: 'pending',
      notes: replaced
        ? `Golden offer: cambio en cabina a ${serviceInstance.service.name}`
        : `Golden offer: venta de ${serviceInstance.service.name}`,
    },
  });
}

/** ¿`appointmentId` es la cita en que el paquete tuvo su primera sesión atendida? */
async function isFirstAttendedAppointment(
  tx: Prisma.TransactionClient,
  serviceInstanceId: string,
  appointmentId: string,
): Promise<boolean> {
  const first = await tx.session.findFirst({
    where: { serviceInstanceId, deletedAt: null, appointment: { status: 'attended' } },
    orderBy: [{ appointment: { attendedAt: 'asc' } }, { appointment: { scheduledDate: 'asc' } }, { appointmentId: 'asc' }],
    select: { appointmentId: true },
  });
  // Sin ninguna sesión atendida a la vista (el llamador aún no la marcó): es la primera.
  return first === null || first.appointmentId === appointmentId;
}

const COMMISSION_NOTE: Record<CommissionScheme, (serviceName: string) => string> = {
  sales: (name) => `Comisión por asistencia a ${name}`,
  cabin_change: (name) => `Cambio en cabina a ${name}`,
  cabin_sale: (name) => `Venta de ${name} (personal de cabina)`,
};

/** Rol de quien vendió: decide con qué cuadro del paquete se le paga. */
export async function sellerRoleName(tx: Prisma.TransactionClient, userId: string): Promise<string | null> {
  const seller = await tx.user.findUnique({
    where: { id: userId },
    select: { role: { select: { name: true } } },
  });
  return seller?.role?.name ?? null;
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
