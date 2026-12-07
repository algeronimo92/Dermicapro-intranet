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

/** Período del reporte: días de la clínica, los dos incluidos. `months`: «últimos N meses»; null si son fechas a mano. */
export interface LeadPeriod { fromKey: string; toKey: string; months: number | null }

/** Lo que hizo el paciente dentro del período elegido. */
export interface LeadPeriodActivity {
  active: boolean;
  /** Se registró en el período. */
  registered: boolean;
  /** Citas no canceladas con fecha en el período. */
  appointments: number;
  /** Citas atendidas en el período. */
  visits: number;
  boughtTreatments: number;
  spent: number;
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
  /** null si no se eligió período. */
  inPeriod: LeadPeriodActivity | null;
}

export interface LeadFilters {
  /** Últimos N meses (hasta hoy). No va junto con `from`/`to`. */
  months?: number | '';
  /** Período a mano, YYYY-MM-DD, los dos incluidos. */
  from?: string;
  to?: string;
  search?: string;
  serviceId?: string;
  recency?: LeadRecency | '';
  tier?: SpendTier | '';
  sort?: LeadSort;
}

export interface LeadListResponse {
  data: Lead[];
  /** Pacientes que cumplen los filtros: los mismos que trae la descarga. */
  total: number;
  /** Totales de todo lo que cumple los filtros (no sólo de la página). */
  filtered: {
    patients: number; requestedTreatments: number; completedTreatments: number; spent: number;
    /** null si no se eligió período. */
    spentInPeriod: number | null;
    newInPeriod: number | null;
  };
  /** Pacientes registrados en toda la clínica, sin filtros. */
  allPatients: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Cada grupo cuenta lo que cumple los demás filtros (los de última visita no miran ese filtro; los de categoría tampoco el suyo). */
  summary: { patients: number; byRecency: Record<LeadRecency, number>; byTier: Record<SpendTier, number> };
  tiers: SpendTierThresholds;
  /** Período aplicado, con las fechas ya resueltas por el servidor (hora de la clínica). */
  period: LeadPeriod | null;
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
