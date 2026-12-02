import { Commission, Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { lockAppointment } from './appointmentSessions.service';
import { lockPackageCommissions } from './commission.service';

type Tx = Prisma.TransactionClient;

/** De dónde salió una comisión (commissions.origin). */
export const COMMISSION_ORIGIN = {
  /** La generó el sistema al atender: es de quien separó la cita. */
  AUTOMATIC: 'automatic',
  /** La registró una persona por un cambio en cabina (upselling). */
  MANUAL: 'manual',
} as const;

export const MANUAL_NOTE_MAX = 500;

export interface ManualCommissionInput {
  appointmentId: string;
  serviceInstanceId: string;
  /** Quien hizo el cambio en cabina y cobra la comisión. */
  salesPersonId: string;
  commissionAmount: number;
  notes: string;
  /** Quien la registra. */
  createdById: string;
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Monto de una comisión manual: soles, mayor que 0, al céntimo. */
export function parseManualAmount(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    throw new AppError('Indique el monto de la comisión', 400);
  }
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : NaN;
  // Se redondea antes de comprobar: S/ 0.004 es S/ 0.00, no una comisión.
  const amount = Math.round(parsed * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError('El monto de la comisión debe ser mayor que 0', 400);
  }
  return amount;
}

/**
 * Lee y valida la petición. Sólo administración elige a quién se le paga; el
 * resto registra la suya (y administración la aprueba o la rechaza).
 */
export function parseManualCommission(
  body: Record<string, unknown>,
  user: { id: string; isAdmin: boolean },
): ManualCommissionInput {
  if (!isId(body.appointmentId)) throw new AppError('Elija la cita de la comisión', 400);
  if (!isId(body.serviceInstanceId)) throw new AppError('Elija el tratamiento de la cita que se comisiona', 400);

  let salesPersonId = user.id;
  if (user.isAdmin) {
    if (!isId(body.salesPersonId)) throw new AppError('Elija a quién se le paga la comisión', 400);
    salesPersonId = body.salesPersonId;
  } else if (isId(body.salesPersonId) && body.salesPersonId !== user.id) {
    throw new AppError('Sólo administración puede registrar una comisión para otra persona', 403);
  }

  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes === '') throw new AppError('Explique el cambio que se hizo en cabina', 400);
  if (notes.length > MANUAL_NOTE_MAX) {
    throw new AppError(`La explicación no puede pasar de ${MANUAL_NOTE_MAX} caracteres`, 400);
  }

  return {
    appointmentId: body.appointmentId,
    serviceInstanceId: body.serviceInstanceId,
    salesPersonId,
    commissionAmount: parseManualAmount(body.commissionAmount),
    notes,
    createdById: user.id,
  };
}

/**
 * Comisión manual por un cambio en cabina (upselling): alguien del personal le
 * vendió al paciente un tratamiento distinto o mayor del que venía a hacerse.
 *
 * - Va siempre contra una cita ya atendida y uno de los tratamientos que se
 *   hicieron en ella: sin asistencia no hay comisión.
 * - Nace pendiente: administración la aprueba (y sólo cuando el paciente pagó
 *   al menos una parte, como cualquier comisión) o la rechaza.
 * - Una sola viva por tratamiento. Convive con la automática de quien separó
 *   la cita: son dos personas y dos ventas distintas.
 * - El monto lo pone quien la registra; nunca más que el precio del tratamiento.
 */
export async function createManualCommission(tx: Tx, input: ManualCommissionInput): Promise<Commission> {
  const { status } = await lockAppointment(tx, input.appointmentId);
  if (status !== 'attended') {
    throw new AppError('La comisión se registra cuando la cita ya fue atendida', 409);
  }

  const session = await tx.session.findFirst({
    where: { appointmentId: input.appointmentId, serviceInstanceId: input.serviceInstanceId, deletedAt: null },
    select: {
      serviceInstance: { select: { id: true, serviceId: true, servicePackageId: true, finalPrice: true } },
    },
  });
  if (!session) {
    throw new AppError('Ese tratamiento no es de la cita elegida', 400);
  }
  const treatment = session.serviceInstance;

  if (input.commissionAmount > Number(treatment.finalPrice)) {
    throw new AppError(
      `La comisión no puede ser mayor que el precio del tratamiento (S/ ${Number(treatment.finalPrice).toFixed(2)})`,
      400,
    );
  }

  const person = await tx.user.findUnique({
    where: { id: input.salesPersonId },
    select: { id: true, isActive: true },
  });
  if (!person || !person.isActive) {
    throw new AppError('La persona elegida no existe o está inactiva', 400);
  }

  // Turno por tratamiento: dos personas registrando la misma comisión pasan de a una.
  await lockPackageCommissions(tx, [treatment.id]);
  const existing = await tx.commission.findFirst({
    where: {
      serviceInstanceId: treatment.id,
      origin: COMMISSION_ORIGIN.MANUAL,
      status: { in: ['pending', 'approved', 'paid'] },
    },
    select: { status: true },
  });
  if (existing) {
    throw new AppError(
      existing.status === 'pending'
        ? 'Ese tratamiento ya tiene una comisión por cambio en cabina esperando aprobación'
        : 'Ese tratamiento ya tiene una comisión por cambio en cabina aprobada',
      409,
    );
  }

  // La manual es de quien hizo el cambio en cabina, no un segundo pago a quien
  // ya cobra la automática de ese mismo tratamiento.
  const sameSale = await tx.commission.findFirst({
    where: {
      serviceInstanceId: treatment.id,
      origin: COMMISSION_ORIGIN.AUTOMATIC,
      salesPersonId: input.salesPersonId,
      status: { in: ['pending', 'approved', 'paid'] },
    },
    select: { id: true },
  });
  if (sameSale) {
    throw new AppError(
      'Esa persona ya tiene la comisión automática de este tratamiento; la de cabina es para quien hizo el cambio',
      409,
    );
  }

  return tx.commission.create({
    data: {
      salesPersonId: input.salesPersonId,
      appointmentId: input.appointmentId,
      serviceInstanceId: treatment.id,
      serviceId: treatment.serviceId,
      servicePackageId: treatment.servicePackageId,
      // Monto definido a mano: no hay tasa.
      commissionRate: 0,
      baseAmount: treatment.finalPrice,
      commissionAmount: input.commissionAmount,
      status: 'pending',
      origin: COMMISSION_ORIGIN.MANUAL,
      createdById: input.createdById,
      notes: input.notes,
    },
  });
}
