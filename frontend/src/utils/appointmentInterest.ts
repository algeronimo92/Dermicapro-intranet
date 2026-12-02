import type { AppointmentInterest, SaleOrigin, TreatmentRef } from '../types';
import { packageName } from './packageEvents';

/**
 * «Vino por» y «se hizo» de una cita. El servidor guarda con qué servicio se
 * separó la cita (servicio de interés) y marca qué tratamientos se vendieron en
 * cabina (`saleOrigin: 'upsell'`); aquí sólo se pone en palabras, para que la
 * cita, la lista de comisiones y el formulario de la comisión digan lo mismo.
 */

/** Un tratamiento que la cita tiene hoy (lo que se hizo o se va a hacer). */
export interface DoneTreatment extends TreatmentRef {
  serviceInstanceId: string;
  saleOrigin: SaleOrigin | null;
  /** Precio del tratamiento; null si la respuesta no lo trae. */
  price: number | null;
}

/** Sesión de una cita tal como llega en el detalle de la cita o en una comisión. */
export interface SessionLike {
  serviceInstanceId?: string;
  serviceInstance?: {
    id?: string;
    saleOrigin?: SaleOrigin | null;
    finalPrice?: number | string | null;
    service?: { id: string; name: string } | null;
    servicePackage?: { id: string; label?: string | null; sessions: number } | null;
  } | null;
}

/** Los tratamientos de la cita, uno por paquete aunque tenga varias sesiones en ella. */
export function doneTreatments(sessions: readonly SessionLike[] | null | undefined): DoneTreatment[] {
  const seen = new Set<string>();
  const result: DoneTreatment[] = [];
  for (const session of sessions ?? []) {
    const instance = session.serviceInstance;
    const id = instance?.id ?? session.serviceInstanceId;
    if (!instance || !id || !instance.service || !instance.servicePackage || seen.has(id)) continue;
    seen.add(id);
    const price = instance.finalPrice === undefined || instance.finalPrice === null ? null : Number(instance.finalPrice);
    result.push({
      serviceInstanceId: id,
      saleOrigin: instance.saleOrigin ?? null,
      price: price !== null && Number.isFinite(price) ? price : null,
      service: { id: instance.service.id, name: instance.service.name },
      servicePackage: {
        id: instance.servicePackage.id,
        label: instance.servicePackage.label ?? null,
        sessions: instance.servicePackage.sessions,
      },
    });
  }
  return result;
}

/** «HIFU (x3 · 3 sesiones)». */
export const treatmentName = (ref: TreatmentRef): string =>
  `${ref.service.name} (${packageName(ref.servicePackage)})`;

/** «A», «A y B», «A, B y C». Sin repetidos. */
export function joinNames(names: readonly string[]): string {
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique[0] ?? '';
  return `${unique.slice(0, -1).join(', ')} y ${unique[unique.length - 1]}`;
}

export interface VisitSummary {
  /** Con qué se separó la cita, en el orden en que se anotó. */
  interests: AppointmentInterest[];
  /** Servicios de interés que la cita ya no tiene. */
  dropped: AppointmentInterest[];
  /** Tratamientos de la cita vendidos en cabina. */
  upsells: DoneTreatment[];
  done: DoneTreatment[];
  /** La cita tiene lo mismo con lo que se separó: no hay nada que explicar. */
  unchanged: boolean;
}

export function summarizeVisit(
  interests: readonly AppointmentInterest[] | null | undefined,
  done: readonly DoneTreatment[],
): VisitSummary {
  const list = [...(interests ?? [])];
  const inAppointment = new Set(done.map((treatment) => treatment.serviceInstanceId));
  const dropped = list.filter(
    (interest) => interest.serviceInstanceId === null || !inAppointment.has(interest.serviceInstanceId),
  );
  const upsells = done.filter((treatment) => treatment.saleOrigin === 'upsell');
  return { interests: list, dropped, upsells, done: [...done], unchanged: dropped.length === 0 && upsells.length === 0 };
}

export interface VisitSentence {
  /** «Vino por HIFU (1 sesión)». */
  cameFor: string;
  /** Qué cambió en cabina; null si la cita tiene lo mismo con lo que se separó. */
  change: string | null;
}

/**
 * La frase del detalle de la cita. null cuando no hay servicio de interés
 * anotado (no se inventa un «vino por»).
 */
export function visitSentence(summary: VisitSummary): VisitSentence | null {
  if (summary.interests.length === 0) return null;
  const cameFor = `Vino por ${joinNames(summary.interests.map(treatmentName))}`;
  const { dropped, upsells } = summary;
  if (dropped.length === 0 && upsells.length === 0) return { cameFor, change: null };

  const added = joinNames(upsells.map(treatmentName));
  if (dropped.length === 0) return { cameFor, change: `en cabina se agregó ${added}` };

  const droppedNames = joinNames(dropped.map((interest) => interest.service.name));
  if (upsells.length === 0) {
    return { cameFor, change: `${droppedNames} ya no ${dropped.length === 1 ? 'está' : 'están'} en la cita` };
  }
  // Si se cambió todo aquello por lo que vino, no hace falta repetir el nombre.
  const allDropped = dropped.length === summary.interests.length;
  return {
    cameFor,
    change: allDropped ? `en cabina se cambió por ${added}` : `en cabina ${droppedNames} se cambió por ${added}`,
  };
}

/** La frase completa en una línea: «Vino por HIFU (1 sesión) · en cabina se cambió por …». */
export function visitSentenceText(summary: VisitSummary): string | null {
  const sentence = visitSentence(summary);
  if (!sentence) return null;
  return sentence.change ? `${sentence.cameFor} · ${sentence.change}` : sentence.cameFor;
}

export interface CameForDone {
  /** Por qué vino; null si la cita no tiene servicio de interés anotado. */
  cameFor: string | null;
  /** Lo que la cita tiene hoy; null si no tiene tratamientos. */
  done: string | null;
  /** Vino por lo mismo que se hizo. */
  same: boolean;
}

/**
 * Versión corta para tablas: sólo nombres de servicio. Si el cambio fue de
 * paquete dentro del mismo servicio, los nombres solos dirían lo mismo a los
 * dos lados y se agrega el paquete.
 */
export function cameForDone(summary: VisitSummary): CameForDone {
  const serviceNames = (refs: readonly TreatmentRef[]) => joinNames(refs.map((ref) => ref.service.name));
  let cameFor = summary.interests.length > 0 ? serviceNames(summary.interests) : null;
  let done = summary.done.length > 0 ? serviceNames(summary.done) : null;
  const same = summary.interests.length > 0 && summary.unchanged;
  if (!same && cameFor !== null && cameFor === done) {
    cameFor = joinNames(summary.interests.map(treatmentName));
    done = joinNames(summary.done.map(treatmentName));
  }
  return { cameFor, done, same };
}
