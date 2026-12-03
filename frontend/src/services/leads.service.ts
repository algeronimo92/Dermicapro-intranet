import api from './api';

/** Hace cuánto vino por última vez (días de la clínica). `never`: nunca asistió a una cita. */
export type LeadRecency = '0-30' | '31-90' | '91-180' | '181-365' | '365+' | 'never';
export type LeadSort = 'recent' | 'oldest' | 'name' | 'registered';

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
}

export interface LeadFilters {
  search?: string;
  serviceId?: string;
  recency?: LeadRecency | '';
  sort?: LeadSort;
}

export interface LeadListResponse {
  data: Lead[];
  /** Pacientes que cumplen los filtros: los mismos que trae la descarga. */
  total: number;
  /** Totales de todo lo que cumple los filtros (no sólo de la página). */
  filtered: { patients: number; requestedTreatments: number; completedTreatments: number };
  /** Pacientes registrados en toda la clínica, sin filtros. */
  allPatients: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Cuenta todo lo que cumple búsqueda y servicio, sin el filtro de última visita. */
  summary: { patients: number; byRecency: Record<LeadRecency, number> };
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

export const leadsService = {
  async list(filters: LeadFilters & { page?: number; limit?: number } = {}): Promise<LeadListResponse> {
    const response = await api.get<LeadListResponse>('/leads', { params: cleanParams(filters) });
    return response.data;
  },

  /** Descarga toda la lista que cumple los filtros. */
  downloadExcel: (filters: LeadFilters = {}) => download('/leads/export', filters, 'leads.xlsx'),
  downloadPdf: (filters: LeadFilters = {}) => download('/leads/export/pdf', filters, 'leads.pdf'),
};
