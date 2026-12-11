import { AppError } from '../middlewares/errorHandler';
import { clinicDateKey, clinicTodayKey, isValidDateString } from '../utils/dateUtils';

/**
 * Antigüedad de la última visita de un paciente: el mismo filtro en Leads
 * (campañas de reactivación) y en Deudas (clientes antiguos que deben).
 */

/**
 * Antigüedad de la última visita, para campañas de reactivación (días de la clínica, incluidos).
 * - `months`: «no viene hace N meses o más» = última visita hasta `toKey` (hoy menos N meses), sin `fromKey`;
 *   se recalcula cada día.
 * - a mano: última visita entre `fromKey` y `toKey` (`months` null).
 * Quien nunca asistió no tiene última visita y no entra.
 */
export interface LeadAbsence { fromKey: string | null; toKey: string; months: number | null }

/** «Hace N meses o más»: de 1 a 60. */
export const LEAD_ABSENCE_MONTHS_MAX = 60;

/** Clave YYYY-MM-DD de hace `months` meses de calendario (el 31 de un mes corto queda en su último día). */
export function monthsAgoKey(dateKey: string, months: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 - months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** ¿Su última visita cae en la antigüedad pedida? Quien nunca asistió, no. */
export function matchesAbsence(lastVisitAt: Date | null, absence: LeadAbsence): boolean {
  if (!lastVisitAt) return false;
  const key = clinicDateKey(lastVisitAt);
  return key <= absence.toKey && (absence.fromKey === null || key >= absence.fromKey);
}

const isDateKey = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && isValidDateString(value) && monthsAgoKey(value, 0) === value;

/**
 * Antigüedad del query string: `months` (no viene hace N meses o más) o `from` y `to`
 * (última visita entre esas fechas, YYYY-MM-DD, las dos incluidas). Ninguno: sin filtro.
 */
export function parseLeadAbsence(raw: Record<string, unknown>, now: Date = new Date()): LeadAbsence | undefined {
  const given = (v: unknown) => v !== undefined && v !== null && v !== '';
  const hasMonths = given(raw.months);
  const hasDates = given(raw.from) || given(raw.to);
  if (hasMonths && hasDates) throw new AppError('Elige «hace N meses o más» o fechas, no los dos', 400);
  if (hasMonths) {
    const months = typeof raw.months === 'string' && /^\d+$/.test(raw.months) ? Number(raw.months) : NaN;
    if (!Number.isInteger(months) || months < 1 || months > LEAD_ABSENCE_MONTHS_MAX) {
      throw new AppError(`Antigüedad no válida: de 1 a ${LEAD_ABSENCE_MONTHS_MAX} meses`, 400);
    }
    return { fromKey: null, toKey: monthsAgoKey(clinicTodayKey(now), months), months };
  }
  if (!hasDates) return undefined;
  if (!given(raw.from) || !given(raw.to)) throw new AppError('Indica las dos fechas: desde y hasta', 400);
  if (!isDateKey(raw.from)) throw new AppError('Fecha «desde» no válida', 400);
  if (!isDateKey(raw.to)) throw new AppError('Fecha «hasta» no válida', 400);
  if (raw.from > raw.to) throw new AppError('La fecha «desde» debe ser anterior o igual a «hasta»', 400);
  return { fromKey: raw.from, toKey: raw.to, months: null };
}

/** «12/03/2026» de una clave YYYY-MM-DD. */
export const dateKeyText = (key: string): string => `${key.slice(8, 10)}/${key.slice(5, 7)}/${key.slice(0, 4)}`;

/** «3 meses», «1 año», «18 meses». */
export const monthsText = (months: number): string =>
  (months === 1 ? '1 mes' : months === 12 ? '1 año' : `${months} meses`);

/** «no vienen hace 3 meses o más (última visita hasta el 07/09/2026)» o «última visita del 01/01/2026 al 31/03/2026». */
export function absenceText(absence: LeadAbsence): string {
  if (absence.months !== null) {
    return `no vienen hace ${monthsText(absence.months)} o más (última visita hasta el ${dateKeyText(absence.toKey)})`;
  }
  return `última visita del ${dateKeyText(absence.fromKey ?? absence.toKey)} al ${dateKeyText(absence.toKey)}`;
}
