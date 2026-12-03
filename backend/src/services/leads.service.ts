import type { PrismaClient } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import { clinicDaysBetween } from './debts.service';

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
export const LEAD_SORTS = ['recent', 'oldest', 'name', 'registered'] as const;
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
}

export interface LeadQuery {
  search?: string;
  serviceId?: string;
  recency?: LeadRecency;
  sort: LeadSort;
  page: number;
  limit: number;
}

export interface LeadTotals { patients: number; requestedTreatments: number; completedTreatments: number }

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
  summary: { patients: number; byRecency: Record<LeadRecency, number> };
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
    };
  });
}

// ─── Filtros y orden ────────────────────────────────────────────────────────

const searchKey = (text: string): string =>
  text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export const leadName = (l: Lead): string => `${l.patient.firstName} ${l.patient.lastName}`.trim();

export function filterLeads(leads: readonly Lead[], query: Pick<LeadQuery, 'search' | 'serviceId' | 'recency'>): Lead[] {
  const words = query.search ? searchKey(query.search).split(' ').filter(Boolean) : [];
  return leads.filter((l) => {
    if (query.recency && l.recency !== query.recency) return false;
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

export function summarizeLeads(leads: readonly Lead[]): LeadListResponse['summary'] {
  const byRecency = Object.fromEntries(LEAD_RECENCY.map((r) => [r, 0])) as Record<LeadRecency, number>;
  for (const l of leads) byRecency[l.recency] += 1;
  return { patients: leads.length, byRecency };
}

/** Totales de una lista: pacientes, tratamientos pedidos y terminados (va en la pantalla, el Excel y el PDF). */
export function leadTotals(leads: readonly Lead[]): LeadTotals {
  let requestedTreatments = 0;
  let completedTreatments = 0;
  for (const l of leads) {
    requestedTreatments += l.requestedTreatments;
    completedTreatments += l.completedTreatments;
  }
  return { patients: leads.length, requestedTreatments, completedTreatments };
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

export function parseLeadQuery(raw: Record<string, unknown>): LeadQuery {
  const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, 100) : '';
  let serviceId: string | undefined;
  if (raw.serviceId !== undefined && raw.serviceId !== '') {
    if (typeof raw.serviceId !== 'string' || !UUID.test(raw.serviceId)) throw new AppError('Servicio no válido', 400);
    serviceId = raw.serviceId;
  }
  return {
    search: search || undefined,
    serviceId,
    recency: oneOf(raw.recency, LEAD_RECENCY, 'Última visita'),
    sort: oneOf(raw.sort, LEAD_SORTS, 'Orden') ?? 'recent',
    page: positiveInt(raw.page, 1, 'Página'),
    limit: Math.min(positiveInt(raw.limit, LEAD_PAGE_DEFAULT, 'Límite'), LEAD_PAGE_MAX),
  };
}

// ─── Lectura de la base ─────────────────────────────────────────────────────

type LeadDb = Pick<PrismaClient, 'patient' | 'serviceInstance' | 'session' | 'appointment'>;

export async function loadLeadSources(db: LeadDb): Promise<LeadSources> {
  const [patients, packages, sessions, appointments] = await Promise.all([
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
  ]);
  return {
    patients,
    packages,
    attendedSessions: sessions.map((s) => ({ serviceInstanceId: s.serviceInstanceId, appointmentDate: s.appointment.scheduledDate })),
    attendedAppointments: appointments,
  };
}

/** Toda la lista que cumple los filtros, ordenada (para Excel y PDF). */
export async function listLeadsForExport(db: LeadDb, query: LeadQuery, now: Date = new Date()): Promise<Lead[]> {
  const leads = buildLeads(await loadLeadSources(db), now);
  return sortLeads(filterLeads(leads, query), query.sort);
}

export async function listLeads(db: LeadDb, query: LeadQuery, now: Date = new Date()): Promise<LeadListResponse> {
  const leads = buildLeads(await loadLeadSources(db), now);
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
    // El resumen cuenta todo lo que cumple búsqueda y servicio, sin el filtro de última visita,
    // para que los chips muestren cuántos hay en cada grupo.
    summary: summarizeLeads(filterLeads(leads, { search: query.search, serviceId: query.serviceId })),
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

export const LEAD_RECENCY_LABELS: Record<LeadRecency, string> = {
  '0-30': 'Vino en los últimos 30 días',
  '31-90': 'Hace 1 a 3 meses',
  '91-180': 'Hace 3 a 6 meses',
  '181-365': 'Hace 6 meses a 1 año',
  '365+': 'Hace más de 1 año',
  never: 'Nunca asistió',
};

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
