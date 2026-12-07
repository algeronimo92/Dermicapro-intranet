import type { PrismaClient } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { clinicDaysBetween } from './debts.service';
import { ORDER_PAYMENTS } from './paymentOrderBalance.service';
import { clinicDateKey, clinicTodayKey, isValidDateString } from '../utils/dateUtils';

/**
 * Leads: todas las personas registradas como pacientes, qué tratamientos se
 * hicieron y hace cuánto vinieron por última vez. Sólo lectura; sirve para
 * volver a contactarlas (lista en pantalla, Excel y PDF).
 *
 * «Realizado» = sesión no eliminada en una cita atendida (misma regla que
 * `countAttendedSessions`). La fecha de una visita es la de la cita.
 */

/** Hace cuánto vino por última vez, en días de la clínica. `never`: nunca asistió a una cita. */
export const LEAD_RECENCY = ['0-30', '31-90', '91-180', '181-365', '365+', 'never'] as const;
export type LeadRecency = (typeof LEAD_RECENCY)[number];

/** `recent`: última visita más reciente primero (nunca vino, al final). `oldest`: más tiempo sin venir primero. */
export const LEAD_SORTS = ['recent', 'oldest', 'name', 'registered', 'spent'] as const;
export type LeadSort = (typeof LEAD_SORTS)[number];

export const LEAD_PAGE_DEFAULT = 25;
export const LEAD_PAGE_MAX = 100;

export interface LeadTreatment {
  serviceInstanceId: string;
  serviceId: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  attendedSessions: number;
  /** Fecha de la cita de la primera y la última sesión hecha; null si no tiene ninguna. */
  firstSessionAt: Date | null;
  lastSessionAt: Date | null;
  /** Días de la clínica desde la última sesión hecha. */
  daysSinceLastSession: number | null;
  /** Fecha de venta del paquete. */
  soldAt: Date;
  /** Se dio por concluido antes de completar todas las sesiones. */
  concluded: boolean;
  /** Terminado: hizo todas sus sesiones o se dio por concluido. */
  completed: boolean;
}

/**
 * Categoría por lo gastado (montos fijos que define el admin): VIP, alto, medio,
 * bajo (gastó algo, menos que «medio») y sin compras.
 */
export const SPEND_TIERS = ['vip', 'high', 'medium', 'low', 'none'] as const;
export type SpendTier = (typeof SPEND_TIERS)[number];

/** Desde cuánto (en soles, incluido) se entra a cada categoría. Siempre medium < high < vip. */
export interface SpendTierThresholds { vip: number; high: number; medium: number }

export const DEFAULT_SPEND_TIERS: SpendTierThresholds = { vip: 3000, high: 1000, medium: 300 };
export const SPEND_TIER_SETTING_KEYS: Record<keyof SpendTierThresholds, string> = {
  vip: 'lead_tier_vip_min',
  high: 'lead_tier_high_min',
  medium: 'lead_tier_medium_min',
};
export const SPEND_TIER_MAX = 10_000_000;

/**
 * Lo que gastó el paciente, en soles:
 * - `treatments`: pagos de sus órdenes no anulados (también los pagados con saldo),
 *   menos lo que se le devolvió a saldo al concluir o cambiar un paquete;
 * - `products`: ventas de productos a su nombre no anuladas;
 * - `last12Months`: lo mismo, contando sólo pagos, devoluciones y ventas de los últimos 365 días.
 * Reservas y recargas de saldo no suman al entrar: suman cuando el saldo paga una orden.
 */
export interface LeadSpend { treatments: number; products: number; total: number; last12Months: number }

export interface Lead {
  patient: {
    id: string;
    firstName: string;
    lastName: string;
    dni: string;
    phone: string | null;
    email: string | null;
    sex: string;
    age: number | null;
  };
  registeredAt: Date;
  /** Última cita atendida (de cualquier tratamiento). */
  lastVisitAt: Date | null;
  daysSinceLastVisit: number | null;
  recency: LeadRecency;
  /** Citas atendidas. */
  visits: number;
  /** Primero los que tienen sesiones hechas, de la más reciente a la más antigua. */
  treatments: LeadTreatment[];
  /** Tratamientos (paquetes) que pidió, y cuántos ya terminaron (`completed`). */
  requestedTreatments: number;
  completedTreatments: number;
  spent: LeadSpend;
  /** Total gastado entre citas atendidas; null si nunca vino. */
  averageTicket: number | null;
  tier: SpendTier;
}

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

export interface LeadQuery {
  /** Sólo quienes vinieron por última vez en estas fechas. */
  absence?: LeadAbsence;
  search?: string;
  serviceId?: string;
  recency?: LeadRecency;
  tier?: SpendTier;
  sort: LeadSort;
  page: number;
  limit: number;
}

export interface LeadTotals { patients: number; requestedTreatments: number; completedTreatments: number; spent: number }

export interface LeadServiceOption { id: string; name: string }

export interface LeadListResponse {
  data: Lead[];
  /** Pacientes que cumplen los filtros: los mismos que trae la descarga. */
  total: number;
  /** Totales de todo lo que cumple los filtros (no sólo de la página). */
  filtered: LeadTotals;
  /** Pacientes registrados en toda la clínica, sin filtros. */
  allPatients: number;
  page: number;
  limit: number;
  totalPages: number;
  summary: { patients: number; byRecency: Record<LeadRecency, number>; byTier: Record<SpendTier, number> };
  /** Montos con que se calcularon las categorías. */
  tiers: SpendTierThresholds;
  /** Antigüedad aplicada (fechas ya resueltas), o null. */
  absence: LeadAbsence | null;
  /** Servicios que alguien se hizo (para el filtro). */
  services: LeadServiceOption[];
}

// ─── Fuentes (lo que se lee de la base) ─────────────────────────────────────

export interface LeadSources {
  patients: {
    id: string; firstName: string; lastName: string; dni: string; phone: string | null; email: string | null;
    sex: string; dateOfBirth: Date | null; createdAt: Date;
  }[];
  packages: {
    id: string; patientId: string; serviceId: string; totalSessions: number; concludedAt: Date | null; createdAt: Date;
    service: { name: string }; servicePackage: { label: string | null } | null;
  }[];
  /** Sesiones hechas: una por sesión no eliminada en cita atendida. */
  attendedSessions: { serviceInstanceId: string; appointmentDate: Date }[];
  /** Citas atendidas del paciente (con o sin sesiones). */
  attendedAppointments: { patientId: string; scheduledDate: Date }[];
  /** Pagos de orden no anulados (paymentDate). */
  orderPayments: MoneyMovement[];
  /** Devoluciones a saldo de sus órdenes (ajustes: positivo = devuelto, negativo = conclusión deshecha). */
  refunds: MoneyMovement[];
  /** Ventas de productos no anuladas, a nombre del paciente. */
  productSales: MoneyMovement[];
  tiers: SpendTierThresholds;
}

export interface MoneyMovement { patientId: string; amount: number | string | { toString(): string }; date: Date }

const DAY_MS = 24 * 60 * 60 * 1000;
const toCents = (amount: MoneyMovement['amount']): number => Math.round(Number(amount.toString()) * 100);
const fromCents = (cents: number): number => cents / 100;

export function tierOf(total: number, tiers: SpendTierThresholds): SpendTier {
  if (total <= 0) return 'none';
  if (total >= tiers.vip) return 'vip';
  if (total >= tiers.high) return 'high';
  if (total >= tiers.medium) return 'medium';
  return 'low';
}

export function ageOn(dateOfBirth: Date | null, now: Date): number | null {
  if (!dateOfBirth || Number.isNaN(dateOfBirth.getTime())) return null;
  let age = now.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const beforeBirthday =
    now.getUTCMonth() < dateOfBirth.getUTCMonth() ||
    (now.getUTCMonth() === dateOfBirth.getUTCMonth() && now.getUTCDate() < dateOfBirth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

export function recencyOf(days: number | null): LeadRecency {
  if (days === null) return 'never';
  if (days <= 30) return '0-30';
  if (days <= 90) return '31-90';
  if (days <= 180) return '91-180';
  if (days <= 365) return '181-365';
  return '365+';
}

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

const maxDate = (a: Date | null, b: Date): Date => (a && a.getTime() >= b.getTime() ? a : b);
const minDate = (a: Date | null, b: Date): Date => (a && a.getTime() <= b.getTime() ? a : b);

export function buildLeads(sources: LeadSources, now: Date): Lead[] {
  const sessionsByPackage = new Map<string, Date[]>();
  for (const s of sources.attendedSessions) {
    const list = sessionsByPackage.get(s.serviceInstanceId) ?? [];
    list.push(s.appointmentDate);
    sessionsByPackage.set(s.serviceInstanceId, list);
  }

  const treatmentsByPatient = new Map<string, LeadTreatment[]>();
  for (const p of sources.packages) {
    const dates = sessionsByPackage.get(p.id) ?? [];
    let first: Date | null = null;
    let last: Date | null = null;
    for (const d of dates) { first = minDate(first, d); last = maxDate(last, d); }
    const list = treatmentsByPatient.get(p.patientId) ?? [];
    list.push({
      serviceInstanceId: p.id,
      serviceId: p.serviceId,
      serviceName: p.service.name,
      packageLabel: p.servicePackage?.label ?? null,
      totalSessions: p.totalSessions,
      attendedSessions: dates.length,
      firstSessionAt: first,
      lastSessionAt: last,
      daysSinceLastSession: last ? clinicDaysBetween(last, now) : null,
      soldAt: p.createdAt,
      concluded: p.concludedAt !== null,
      completed: p.concludedAt !== null || (p.totalSessions > 0 && dates.length >= p.totalSessions),
    });
    treatmentsByPatient.set(p.patientId, list);
  }

  // Gasto en céntimos, por paciente: [tratamientos, productos, últimos 12 meses].
  const yearAgo = now.getTime() - 365 * DAY_MS;
  const spend = new Map<string, [number, number, number]>();
  const add = (list: readonly MoneyMovement[], slot: 0 | 1, sign: 1 | -1) => {
    for (const m of list) {
      const row = spend.get(m.patientId) ?? [0, 0, 0];
      const cents = sign * toCents(m.amount);
      row[slot] += cents;
      if (m.date.getTime() >= yearAgo) row[2] += cents;
      spend.set(m.patientId, row);
    }
  };
  add(sources.orderPayments, 0, 1);
  add(sources.refunds, 0, -1);
  add(sources.productSales, 1, 1);

  const visitsByPatient = new Map<string, { count: number; last: Date | null }>();
  for (const a of sources.attendedAppointments) {
    const v = visitsByPatient.get(a.patientId) ?? { count: 0, last: null };
    v.count += 1;
    v.last = maxDate(v.last, a.scheduledDate);
    visitsByPatient.set(a.patientId, v);
  }

  return sources.patients.map((p) => {
    const visits = visitsByPatient.get(p.id);
    const lastVisitAt = visits?.last ?? null;
    const daysSinceLastVisit = lastVisitAt ? clinicDaysBetween(lastVisitAt, now) : null;
    const treatments = (treatmentsByPatient.get(p.id) ?? []).sort((a, b) => {
      const at = a.lastSessionAt?.getTime() ?? -Infinity;
      const bt = b.lastSessionAt?.getTime() ?? -Infinity;
      if (at !== bt) return bt - at;
      return b.soldAt.getTime() - a.soldAt.getTime();
    });
    const [treatmentCents, productCents, yearCents] = spend.get(p.id) ?? [0, 0, 0];
    // Nunca negativo: una devolución de un pago anterior al período no lo deja «debiendo».
    const spent: LeadSpend = {
      treatments: fromCents(Math.max(0, treatmentCents)),
      products: fromCents(Math.max(0, productCents)),
      total: fromCents(Math.max(0, treatmentCents) + Math.max(0, productCents)),
      last12Months: fromCents(Math.max(0, yearCents)),
    };
    const visitCount = visits?.count ?? 0;
    return {
      patient: {
        id: p.id,
        firstName: p.firstName,
        lastName: p.lastName,
        dni: p.dni,
        phone: p.phone,
        email: p.email,
        sex: p.sex,
        age: ageOn(p.dateOfBirth, now),
      },
      registeredAt: p.createdAt,
      lastVisitAt,
      daysSinceLastVisit,
      recency: recencyOf(daysSinceLastVisit),
      visits: visits?.count ?? 0,
      treatments,
      requestedTreatments: treatments.length,
      completedTreatments: treatments.filter((t) => t.completed).length,
      spent,
      averageTicket: visitCount > 0 ? Math.round((spent.total / visitCount) * 100) / 100 : null,
      tier: tierOf(spent.total, sources.tiers),
    };
  });
}

// ─── Filtros y orden ────────────────────────────────────────────────────────

const searchKey = (text: string): string =>
  text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export const leadName = (l: Lead): string => `${l.patient.firstName} ${l.patient.lastName}`.trim();

type LeadFilterQuery = Pick<LeadQuery, 'absence' | 'search' | 'serviceId' | 'recency' | 'tier'>;

export function filterLeads(leads: readonly Lead[], query: LeadFilterQuery): Lead[] {
  const words = query.search ? searchKey(query.search).split(' ').filter(Boolean) : [];
  return leads.filter((l) => {
    if (query.absence && !matchesAbsence(l.lastVisitAt, query.absence)) return false;
    if (query.recency && l.recency !== query.recency) return false;
    if (query.tier && l.tier !== query.tier) return false;
    // Por servicio: quien tiene al menos una sesión hecha de ese servicio.
    if (query.serviceId && !l.treatments.some((t) => t.serviceId === query.serviceId && t.attendedSessions > 0)) {
      return false;
    }
    if (words.length > 0) {
      const haystack = searchKey(
        `${l.patient.firstName} ${l.patient.lastName} ${l.patient.dni} ${l.patient.phone ?? ''} ${l.patient.email ?? ''}`,
      );
      if (!words.every((w) => haystack.includes(w))) return false;
    }
    return true;
  });
}

export function sortLeads(leads: readonly Lead[], sort: LeadSort): Lead[] {
  const byName = (a: Lead, b: Lead) => leadName(a).localeCompare(leadName(b), 'es');
  const visit = (l: Lead) => l.lastVisitAt?.getTime() ?? null;
  return [...leads].sort((a, b) => {
    if (sort === 'name') return byName(a, b);
    if (sort === 'spent') return b.spent.total - a.spent.total || byName(a, b);
    if (sort === 'registered') return b.registeredAt.getTime() - a.registeredAt.getTime() || byName(a, b);
    const va = visit(a);
    const vb = visit(b);
    if (va === vb) return byName(a, b);
    if (sort === 'recent') {
      if (va === null) return 1;
      if (vb === null) return -1;
      return vb - va;
    }
    // oldest: nunca vino primero, luego el que hace más tiempo no viene.
    if (va === null) return -1;
    if (vb === null) return 1;
    return va - vb;
  });
}

/**
 * Cuántos hay en cada grupo. Los de última visita no miran los filtros de última
 * visita (ni el grupo ni la antigüedad: en pantalla se elige uno u otro), y los
 * de categoría no miran el de categoría: así cada botón dice cuántos quedarían
 * al elegirlo.
 */
export function summarizeLeads(
  leads: readonly Lead[],
  query: LeadFilterQuery = {},
): LeadListResponse['summary'] {
  const byRecency = Object.fromEntries(LEAD_RECENCY.map((r) => [r, 0])) as Record<LeadRecency, number>;
  const byTier = Object.fromEntries(SPEND_TIERS.map((t) => [t, 0])) as Record<SpendTier, number>;
  const base = { search: query.search, serviceId: query.serviceId };
  for (const l of filterLeads(leads, { ...base, tier: query.tier })) byRecency[l.recency] += 1;
  for (const l of filterLeads(leads, { ...base, recency: query.recency, absence: query.absence })) byTier[l.tier] += 1;
  return { patients: filterLeads(leads, base).length, byRecency, byTier };
}

/** Totales de una lista: pacientes, tratamientos pedidos y terminados (va en la pantalla, el Excel y el PDF). */
export function leadTotals(leads: readonly Lead[]): LeadTotals {
  let requestedTreatments = 0;
  let completedTreatments = 0;
  let spentCents = 0;
  for (const l of leads) {
    requestedTreatments += l.requestedTreatments;
    completedTreatments += l.completedTreatments;
    spentCents += Math.round(l.spent.total * 100);
  }
  return { patients: leads.length, requestedTreatments, completedTreatments, spent: spentCents / 100 };
}

export function serviceOptions(leads: readonly Lead[]): LeadServiceOption[] {
  const map = new Map<string, string>();
  for (const l of leads) {
    for (const t of l.treatments) if (t.attendedSessions > 0) map.set(t.serviceId, t.serviceName);
  }
  return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

// ─── Query string ───────────────────────────────────────────────────────────

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  throw new AppError(`${label} no válido`, 400);
}

function positiveInt(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1) throw new AppError(`${label} no válido`, 400);
  return parsed;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function parseLeadQuery(raw: Record<string, unknown>, now: Date = new Date()): LeadQuery {
  const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, 100) : '';
  let serviceId: string | undefined;
  if (raw.serviceId !== undefined && raw.serviceId !== '') {
    if (typeof raw.serviceId !== 'string' || !UUID.test(raw.serviceId)) throw new AppError('Servicio no válido', 400);
    serviceId = raw.serviceId;
  }
  return {
    absence: parseLeadAbsence(raw, now),
    search: search || undefined,
    serviceId,
    recency: oneOf(raw.recency, LEAD_RECENCY, 'Última visita'),
    tier: oneOf(raw.tier, SPEND_TIERS, 'Categoría'),
    sort: oneOf(raw.sort, LEAD_SORTS, 'Orden') ?? 'recent',
    page: positiveInt(raw.page, 1, 'Página'),
    limit: Math.min(positiveInt(raw.limit, LEAD_PAGE_DEFAULT, 'Límite'), LEAD_PAGE_MAX),
  };
}

// ─── Lectura de la base ─────────────────────────────────────────────────────

type LeadDb = Pick<
  PrismaClient,
  'patient' | 'serviceInstance' | 'session' | 'appointment' | 'payment' | 'serviceInstanceAdjustment' | 'productSale' | 'systemSetting'
>;

/** Un monto guardado en system_settings; si falta o no se lee, el de por defecto. */
function readAmount(value: string | undefined, fallback: number): number {
  const num = value === undefined ? NaN : Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

/** Los montos de las categorías. Si quedaran desordenados (no debería), se usan los de por defecto. */
export async function loadSpendTiers(db: Pick<PrismaClient, 'systemSetting'>): Promise<SpendTierThresholds> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: Object.values(SPEND_TIER_SETTING_KEYS) } } });
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const tiers = {
    vip: readAmount(byKey.get(SPEND_TIER_SETTING_KEYS.vip), DEFAULT_SPEND_TIERS.vip),
    high: readAmount(byKey.get(SPEND_TIER_SETTING_KEYS.high), DEFAULT_SPEND_TIERS.high),
    medium: readAmount(byKey.get(SPEND_TIER_SETTING_KEYS.medium), DEFAULT_SPEND_TIERS.medium),
  };
  return tiers.medium < tiers.high && tiers.high < tiers.vip ? tiers : { ...DEFAULT_SPEND_TIERS };
}

/** Valida los montos que manda el admin: números con hasta 2 decimales, 0 < medio < alto < VIP. */
export function parseSpendTiers(raw: unknown): SpendTierThresholds {
  const body = (raw ?? {}) as Record<string, unknown>;
  const read = (key: keyof SpendTierThresholds, label: string): number => {
    const value = body[key];
    const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
    if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new AppError(`${label}: escribe un monto en soles, con hasta 2 decimales`, 400);
    const num = Number(text);
    if (num <= 0 || num > SPEND_TIER_MAX) throw new AppError(`${label}: debe ser mayor que 0 y hasta S/ ${SPEND_TIER_MAX}`, 400);
    return num;
  };
  const tiers = { vip: read('vip', 'VIP'), high: read('high', 'Alto'), medium: read('medium', 'Medio') };
  if (!(tiers.medium < tiers.high && tiers.high < tiers.vip)) {
    throw new AppError('Los montos deben ir de menor a mayor: Medio < Alto < VIP', 400);
  }
  return tiers;
}

export async function saveSpendTiers(
  db: Pick<PrismaClient, '$transaction'>,
  tiers: SpendTierThresholds,
  userId: string,
): Promise<SpendTierThresholds> {
  const descriptions: Record<keyof SpendTierThresholds, string> = {
    vip: 'Leads: desde cuántos soles gastados un paciente es VIP',
    high: 'Leads: desde cuántos soles gastados un paciente es de gasto alto',
    medium: 'Leads: desde cuántos soles gastados un paciente es de gasto medio',
  };
  await db.$transaction(
    (Object.keys(SPEND_TIER_SETTING_KEYS) as (keyof SpendTierThresholds)[]).map((k) => {
      const key = SPEND_TIER_SETTING_KEYS[k];
      const value = String(tiers[k]);
      return (db as unknown as PrismaClient).systemSetting.upsert({
        where: { key },
        update: { value, updatedById: userId },
        create: { key, value, description: descriptions[k], updatedById: userId },
      });
    }),
  );
  return tiers;
}

export async function loadLeadSources(db: LeadDb): Promise<LeadSources> {
  const [patients, packages, sessions, appointments, payments, adjustments, sales, tiers] = await Promise.all([
    db.patient.findMany({
      select: {
        id: true, firstName: true, lastName: true, dni: true, phone: true, email: true,
        sex: true, dateOfBirth: true, createdAt: true,
      },
    }),
    db.serviceInstance.findMany({
      select: {
        id: true, patientId: true, serviceId: true, totalSessions: true, concludedAt: true, createdAt: true,
        service: { select: { name: true } },
        servicePackage: { select: { label: true } },
      },
    }),
    db.session.findMany({
      where: { deletedAt: null, appointment: { status: 'attended' } },
      select: { serviceInstanceId: true, appointment: { select: { scheduledDate: true } } },
    }),
    db.appointment.findMany({
      where: { status: 'attended' },
      select: { patientId: true, scheduledDate: true },
    }),
    // Misma regla que «pagado» de una orden (ORDER_PAYMENTS): pagos de orden no anulados.
    db.payment.findMany({
      where: { ...ORDER_PAYMENTS, paymentOrderId: { not: null } },
      select: { patientId: true, amountPaid: true, paymentDate: true },
    }),
    db.serviceInstanceAdjustment.findMany({
      where: { paymentOrderId: { not: null } },
      select: { patientId: true, balanceDelta: true, createdAt: true },
    }),
    db.productSale.findMany({
      where: { voidedAt: null, patientId: { not: null } },
      select: { patientId: true, total: true, createdAt: true },
    }),
    loadSpendTiers(db),
  ]);
  return {
    patients,
    packages,
    attendedSessions: sessions.map((s) => ({ serviceInstanceId: s.serviceInstanceId, appointmentDate: s.appointment.scheduledDate })),
    attendedAppointments: appointments,
    orderPayments: payments.map((p) => ({ patientId: p.patientId, amount: p.amountPaid, date: p.paymentDate })),
    refunds: adjustments.map((a) => ({ patientId: a.patientId, amount: a.balanceDelta, date: a.createdAt })),
    productSales: sales.map((s) => ({ patientId: s.patientId as string, amount: s.total, date: s.createdAt })),
    tiers,
  };
}

/** Para la pantalla de Configuración: los montos y lo gastado por cada paciente (para ver cuántos caen en cada rango). */
export async function spendTiersOverview(db: LeadDb, now: Date = new Date()) {
  const sources = await loadLeadSources(db);
  const leads = buildLeads(sources, now);
  return {
    tiers: sources.tiers,
    defaults: DEFAULT_SPEND_TIERS,
    patients: leads.length,
    /** Total gastado de cada paciente que gastó algo, de mayor a menor. */
    spends: leads.map((l) => l.spent.total).filter((v) => v > 0).sort((a, b) => b - a),
  };
}

/** Toda la lista que cumple los filtros, ordenada (para Excel y PDF). */
export async function listLeadsForExport(
  db: LeadDb,
  query: LeadQuery,
  now: Date = new Date(),
): Promise<{ leads: Lead[]; tiers: SpendTierThresholds }> {
  const sources = await loadLeadSources(db);
  const leads = buildLeads(sources, now);
  return { leads: sortLeads(filterLeads(leads, query), query.sort), tiers: sources.tiers };
}

export async function listLeads(db: LeadDb, query: LeadQuery, now: Date = new Date()): Promise<LeadListResponse> {
  const sources = await loadLeadSources(db);
  const leads = buildLeads(sources, now);
  const matching = sortLeads(filterLeads(leads, query), query.sort);
  const totalPages = Math.max(1, Math.ceil(matching.length / query.limit));
  const start = (query.page - 1) * query.limit;
  return {
    data: matching.slice(start, start + query.limit),
    total: matching.length,
    filtered: leadTotals(matching),
    allPatients: leads.length,
    page: query.page,
    limit: query.limit,
    totalPages,
    summary: summarizeLeads(leads, query),
    tiers: sources.tiers,
    absence: query.absence ?? null,
    services: serviceOptions(leads),
  };
}

// ─── Textos compartidos por Excel y PDF ─────────────────────────────────────

/** «Hoy», «12 días», «3 meses», «1 año y 2 meses». */
export function timeAgoText(days: number | null): string {
  if (days === null) return '';
  if (days === 0) return 'Hoy';
  if (days < 31) return days === 1 ? '1 día' : `${days} días`;
  const months = Math.max(1, Math.round(days / 30.44));
  if (months < 12) return months === 1 ? '1 mes' : `${months} meses`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const y = years === 1 ? '1 año' : `${years} años`;
  return rest === 0 ? y : `${y} y ${rest === 1 ? '1 mes' : `${rest} meses`}`;
}

export const SPEND_TIER_LABELS: Record<SpendTier, string> = {
  vip: 'VIP',
  high: 'Alto',
  medium: 'Medio',
  low: 'Bajo',
  none: 'Sin compras',
};

export const LEAD_RECENCY_LABELS: Record<LeadRecency, string> = {
  '0-30': 'Vino en los últimos 30 días',
  '31-90': 'Hace 1 a 3 meses',
  '91-180': 'Hace 3 a 6 meses',
  '181-365': 'Hace 6 meses a 1 año',
  '365+': 'Hace más de 1 año',
  never: 'Nunca asistió',
};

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

export const treatmentLabel = (t: Pick<LeadTreatment, 'serviceName' | 'packageLabel'>): string =>
  (t.packageLabel ? `${t.serviceName} ${t.packageLabel}` : t.serviceName);

/** «HIFU facial x6: 3 de 6 sesiones, la última hace 2 meses». */
export function doneTreatmentText(t: LeadTreatment): string {
  const sessions = `${t.attendedSessions} de ${t.totalSessions} ${t.totalSessions === 1 ? 'sesión' : 'sesiones'}`;
  const ago = t.daysSinceLastSession === 0 ? 'la última hoy' : `la última hace ${timeAgoText(t.daysSinceLastSession)}`;
  return `${treatmentLabel(t)}: ${sessions}, ${ago}${t.completed ? ' (concluido)' : ''}`;
}

export const doneTreatments = (l: Lead): LeadTreatment[] => l.treatments.filter((t) => t.attendedSessions > 0);
export const notStartedTreatments = (l: Lead): LeadTreatment[] => l.treatments.filter((t) => t.attendedSessions === 0);
