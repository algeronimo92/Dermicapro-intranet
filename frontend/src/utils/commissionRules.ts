import type { Commission } from '../services/commissions.service';
import { formatSoles } from './money';

/**
 * Cómo se muestra una comisión. Qué tipo es y si ya se puede aprobar lo decide
 * el servidor (`origin`, `appointmentInterestId`, `release`); aquí sólo se
 * traduce a textos y se valida lo que la persona escribe antes de enviarlo.
 */

export type CommissionKind = 'automatic' | 'manual' | 'interest' | 'cabin_change' | 'cabin_sale';

type KindFields = Pick<Commission, 'origin' | 'appointmentInterestId' | 'scheme'>;

export function commissionKind(commission: KindFields): CommissionKind {
  if (commission.origin === 'manual') return 'manual';
  if (commission.appointmentInterestId) return 'interest';
  // Las del personal de cabina salen de sus propios cuadros del paquete.
  if (commission.scheme === 'cabin_change' || commission.scheme === 'cabin_sale') return commission.scheme;
  return 'automatic';
}

export const COMMISSION_KIND_LABEL: Record<CommissionKind, string> = {
  automatic: 'Automática',
  manual: 'Cabina (manual)',
  interest: 'Servicio de interés',
  cabin_change: 'Cabina: cambio',
  cabin_sale: 'Cabina: venta',
};

export const COMMISSION_KIND_HINT: Record<CommissionKind, string> = {
  automatic: 'La generó el sistema al atender la cita: es de quien la separó.',
  manual: 'Se registró a mano por una venta hecha en cabina.',
  interest: 'Es de quien separó la cita: el paciente vino por este servicio y en cabina se cambió por otro.',
  cabin_change: 'La generó el sistema al atender: en cabina se cambió el servicio de interés por este tratamiento. Quien separó la cita cobra aparte el suyo.',
  cabin_sale: 'La generó el sistema al atender: este tratamiento lo vendió personal de cabina.',
};

export const COMMISSION_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  paid: 'Pagada',
  cancelled: 'Cancelada',
  rejected: 'Rechazada',
};

export const commissionStatusLabel = (status: string): string => COMMISSION_STATUS_LABEL[status] ?? status;

type ReleaseFields = Pick<Commission, 'status' | 'release'> & { appointment?: { status: string } | null };

/** Qué falta para poder aprobar una comisión pendiente; null si ya se puede (o no está pendiente). */
export function waitingFor(commission: ReleaseFields): 'attendance' | 'payment' | null {
  if (commission.status !== 'pending') return null;
  if (commission.release) return commission.release.waitingFor;
  // Sin el dato del servidor sólo se sabe lo que dice la cita.
  return commission.appointment?.status === 'attended' ? null : 'attendance';
}

/** «Esperando pago» / «Esperando asistencia». */
export function waitingLabel(commission: ReleaseFields): string | null {
  const waiting = waitingFor(commission);
  if (waiting === 'payment') return 'Esperando pago';
  if (waiting === 'attendance') return 'Esperando asistencia';
  return null;
}

/** Por qué «Aprobar» está deshabilitado; null si se puede aprobar. */
export function approveBlockedReason(commission: ReleaseFields): string | null {
  const waiting = waitingFor(commission);
  if (waiting === 'payment') {
    return 'Se podrá aprobar cuando el paciente haya pagado al menos una parte del tratamiento';
  }
  if (waiting === 'attendance') return 'Se podrá aprobar cuando la cita esté atendida';
  return null;
}

/**
 * ¿Se puede marcar para las acciones en lote? Las pendientes sólo si ya se
 * liberaron (aprobar); las aprobadas siempre (pagar). El resto no tiene acción.
 */
export function canSelect(commission: ReleaseFields): boolean {
  if (commission.status === 'approved') return true;
  return commission.status === 'pending' && waitingFor(commission) === null;
}

const LIVE_STATUSES = new Set(['pending', 'approved', 'paid']);

/**
 * La comisión manual viva (pendiente, aprobada o pagada) de cada tratamiento.
 * El servidor admite una sola por tratamiento.
 */
export function liveManualByTreatment<T extends Pick<Commission, 'origin' | 'status' | 'serviceInstanceId'>>(
  commissions: readonly T[],
): Map<string, T> {
  const byTreatment = new Map<string, T>();
  for (const commission of commissions) {
    if (commission.origin !== 'manual' || !commission.serviceInstanceId) continue;
    if (!LIVE_STATUSES.has(commission.status) || byTreatment.has(commission.serviceInstanceId)) continue;
    byTreatment.set(commission.serviceInstanceId, commission);
  }
  return byTreatment;
}

/** Para el formulario: tratamiento → cómo está su comisión de cabina («pendiente», «aprobada»…). */
export function takenStatusByTreatment(
  commissions: ReadonlyArray<Pick<Commission, 'origin' | 'status' | 'serviceInstanceId'>>,
): Map<string, string> {
  const taken = new Map<string, string>();
  for (const [treatmentId, commission] of liveManualByTreatment(commissions)) {
    taken.set(treatmentId, commissionStatusLabel(commission.status).toLowerCase());
  }
  return taken;
}

export type AmountResult = { ok: true; value: number } | { ok: false; error: string };

/**
 * Lee el monto que se escribió: soles, mayor que 0 y no mayor que el precio
 * del tratamiento (las mismas reglas que comprueba el servidor). `maxPrice`
 * null = no se conoce el precio y el tope lo comprueba sólo el servidor.
 */
export function parseCommissionAmount(text: string, maxPrice: number | null): AmountResult {
  const clean = text.trim().replace(',', '.');
  if (clean === '') return { ok: false, error: 'Indique el monto de la comisión' };
  if (!/^\d+(\.\d+)?$/.test(clean)) return { ok: false, error: 'Escriba el monto sólo con números, por ejemplo 50 o 50.50' };
  const value = Math.round(Number(clean) * 100) / 100;
  if (value <= 0) return { ok: false, error: 'El monto debe ser mayor que 0' };
  if (maxPrice !== null && value > maxPrice) {
    return { ok: false, error: `No puede ser mayor que el precio del tratamiento (${formatSoles(maxPrice)})` };
  }
  return { ok: true, value };
}

export const MANUAL_NOTE_MAX = 500;

/** La explicación del cambio en cabina: obligatoria y de hasta 500 caracteres. */
export function noteError(text: string): string | null {
  const clean = text.trim();
  if (clean === '') return 'Explique qué se cambió o se vendió en cabina';
  if (clean.length > MANUAL_NOTE_MAX) return `La explicación no puede pasar de ${MANUAL_NOTE_MAX} caracteres`;
  return null;
}

/**
 * Tratamiento que el formulario trae elegido: el único de la cita o, si hay
 * varios, la única venta en cabina que todavía no tiene comisión manual.
 */
export function defaultTreatmentId(
  treatments: ReadonlyArray<{ serviceInstanceId: string; saleOrigin: string | null }>,
  takenIds: ReadonlySet<string>,
): string | null {
  const free = treatments.filter((treatment) => !takenIds.has(treatment.serviceInstanceId));
  if (treatments.length === 1) return free[0]?.serviceInstanceId ?? null;
  const upsells = free.filter((treatment) => treatment.saleOrigin === 'upsell');
  return upsells.length === 1 ? upsells[0].serviceInstanceId : null;
}
