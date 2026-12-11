import api from './api';

/** Hace cuánto vino por última vez (días de la clínica). `never`: nunca asistió a una cita. */
export type LeadRecency = '0-30' | '31-90' | '91-180' | '181-365' | '365+' | 'never';
export type LeadSort = 'recent' | 'oldest' | 'name' | 'registered' | 'spent';
/** Categoría por lo gastado (montos fijos de Configuración). */
export type SpendTier = 'vip' | 'high' | 'medium' | 'low' | 'none';
/** Desde cuántos soles (incluido) se entra a cada categoría: medium < high < vip. */
export interface SpendTierThresholds { vip: number; high: number; medium: number }

/**
 * Lo gastado, en soles: pagos de sus órdenes no anulados menos lo devuelto a saldo,
 * más sus compras de productos no anuladas.
 */
export interface LeadSpend { treatments: number; products: number; total: number; last12Months: number }

export interface LeadTreatment {
  serviceInstanceId: string;
  serviceId: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  /** Sesiones hechas (citas atendidas). */
  attendedSessions: number;
  firstSessionAt: string | null;
  lastSessionAt: string | null;
  daysSinceLastSession: number | null;
  soldAt: string;
  concluded: boolean;
  /** Concluido: hizo todas sus sesiones o se dio por concluido antes. */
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
    sex: string | null;
    age: number | null;
  };
  registeredAt: string;
  lastVisitAt: string | null;
  daysSinceLastVisit: number | null;
  recency: LeadRecency;
  visits: number;
  /** Primero los que tienen sesiones hechas, de la más reciente a la más antigua. */
  treatments: LeadTreatment[];
  /** Tratamientos (paquetes) que pidió y cuántos ya concluyeron (todas las sesiones hechas o concluido antes). */
  requestedTreatments: number;
  completedTreatments: number;
  spent: LeadSpend;
  /** Gastado entre citas atendidas; null si nunca vino. */
  averageTicket: number | null;
  tier: SpendTier;
  /** Deuda pendiente hoy (la misma cuenta que «Deudas»); 0 si no debe. */
  debt: number;
}

export type LeadDebtFilter = 'with' | 'without';

/**
 * Antigüedad de la última visita (reactivación). `months`: no viene hace N meses o más (última visita
 * hasta `toKey`, sin `fromKey`); a mano: última visita entre `fromKey` y `toKey`. Nunca incluye a quien no asistió.
 */
export interface LeadAbsence { fromKey: string | null; toKey: string; months: number | null }

export interface LeadFilters {
  /** No viene hace N meses o más. No va junto con `from`/`to`. */
  months?: number | '';
  /** Última visita entre estas fechas, YYYY-MM-DD, las dos incluidas. */
  from?: string;
  to?: string;
  search?: string;
  serviceId?: string;
  recency?: LeadRecency | '';
  tier?: SpendTier | '';
  /** Con deuda pendiente o sin ella. */
  debt?: LeadDebtFilter | '';
  sort?: LeadSort;
}

export interface LeadListResponse {
  data: Lead[];
  /** Pacientes que cumplen los filtros: los mismos que trae la descarga. */
  total: number;
  /** Totales de todo lo que cumple los filtros (no sólo de la página). */
  filtered: {
    patients: number; requestedTreatments: number; completedTreatments: number; spent: number;
    /** Cuántos deben y cuánto suman. */
    debtors: number; debt: number;
  };
  /** Pacientes registrados en toda la clínica, sin filtros. */
  allPatients: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Cada grupo cuenta lo que cumple los demás filtros (los de última visita no miran ese filtro; los de categoría tampoco el suyo). */
  summary: { patients: number; byRecency: Record<LeadRecency, number>; byTier: Record<SpendTier, number> };
  tiers: SpendTierThresholds;
  /** Antigüedad aplicada, con las fechas ya resueltas por el servidor (hora de la clínica). */
  absence: LeadAbsence | null;
  services: { id: string; name: string }[];
}

function cleanParams(params: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value !== undefined));
}

async function download(path: string, filters: LeadFilters, fallbackName: string): Promise<void> {
  const response = await api.get(path, { params: cleanParams(filters), responseType: 'blob' });
  const disposition = String(response.headers['content-disposition'] ?? '');
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const href = URL.createObjectURL(response.data as Blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = match ? decodeURIComponent(match[1]) : fallbackName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export interface SpendTiersOverview {
  tiers: SpendTierThresholds;
  defaults: SpendTierThresholds;
  patients: number;
  /** Total gastado de cada paciente que gastó algo, de mayor a menor. */
  spends: number[];
}

export const leadsService = {
  async getTiers(): Promise<SpendTiersOverview> {
    const response = await api.get<SpendTiersOverview>('/leads/tiers');
    return response.data;
  },

  async saveTiers(tiers: { vip: string; high: string; medium: string }): Promise<SpendTierThresholds> {
    const response = await api.put<{ tiers: SpendTierThresholds }>('/leads/tiers', tiers);
    return response.data.tiers;
  },

  async list(filters: LeadFilters & { page?: number; limit?: number } = {}): Promise<LeadListResponse> {
    const response = await api.get<LeadListResponse>('/leads', { params: cleanParams(filters) });
    return response.data;
  },

  /** Descarga toda la lista que cumple los filtros. */
  downloadExcel: (filters: LeadFilters = {}) => download('/leads/export', filters, 'leads.xlsx'),
  downloadPdf: (filters: LeadFilters = {}) => download('/leads/export/pdf', filters, 'leads.pdf'),
};
