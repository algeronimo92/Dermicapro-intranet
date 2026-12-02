import api from './api';

/** `unpaid`: no ha pagado nada de lo que debe. `partial`: lo está pagando por partes. */
export type DebtSituation = 'unpaid' | 'partial';
export type DebtAgeBucket = '0-30' | '31-60' | '61-90' | '90+';
export type DebtSort = 'debt' | 'oldest' | 'lastPayment';

export type DebtAppointmentStatus = 'attended' | 'reserved' | 'in_progress' | 'no_show';

/** Una sesión del tratamiento con la cita en la que está. */
export interface DebtSession {
  sessionNumber: number | null;
  appointmentId: string;
  date: string;
  status: DebtAppointmentStatus;
}

export interface DebtTreatment {
  serviceInstanceId: string;
  serviceName: string;
  totalSessions: number;
  /** Sesiones realizadas, contadas de las citas atendidas. */
  attendedSessions: number;
  finalPrice: number;
  soldBy: string;
  concluded: boolean;
  /** Sus citas, de la más antigua a la más nueva (sin las canceladas). */
  sessions: DebtSession[];
}

/** Una deuda concreta: una orden de pago con saldo o un paquete sin orden de pago. */
export interface DebtItem {
  kind: 'payment_order' | 'unbilled';
  id: string;
  paymentOrderId: string | null;
  since: string;
  total: number;
  paid: number;
  debt: number;
  treatments: DebtTreatment[];
}

export interface PatientDebt {
  patient: { id: string; firstName: string; lastName: string; dni: string; phone: string | null };
  situation: DebtSituation;
  debt: number;
  /** Total y pagado de lo que todavía debe (no de toda su historia). */
  total: number;
  paid: number;
  oldestSince: string;
  daysOwing: number;
  lastPaymentAt: string | null;
  /** Sesiones hechas y totales de los tratamientos que debe. */
  attendedSessions: number;
  totalSessions: number;
  /** La cita más reciente (ya pasada) de alguno de los tratamientos que debe. */
  lastAppointment: { id: string; scheduledDate: string; status: DebtAppointmentStatus } | null;
  nextAppointment: { id: string; scheduledDate: string } | null;
  /** Informativo: el saldo a favor no reduce la deuda. */
  accountBalance: number;
  soldBy: string[];
  items: DebtItem[];
}

export interface DebtSummary {
  totalDebt: number;
  patients: number;
  unpaid: { patients: number; debt: number };
  partial: { patients: number; debt: number };
}

export interface DebtFilters {
  search?: string;
  situation?: DebtSituation | '';
  age?: DebtAgeBucket | '';
  sort?: DebtSort;
}

export interface DebtListResponse {
  data: PatientDebt[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
  /** De toda la clínica, sin importar los filtros. */
  summary: DebtSummary;
  /** De lo que cumple los filtros (todas las páginas). */
  filtered: { patients: number; debt: number };
}

/** Sin valores vacíos: la API rechaza un filtro que no reconoce. */
function cleanParams(params: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value !== undefined));
}

export const debtsService = {
  async list(filters: DebtFilters & { page?: number; limit?: number } = {}): Promise<DebtListResponse> {
    const response = await api.get<DebtListResponse>('/debts', { params: cleanParams(filters) });
    return response.data;
  },

  /** Descarga en Excel toda la lista que cumple los filtros. */
  async downloadExcel(filters: DebtFilters = {}): Promise<void> {
    const response = await api.get('/debts/export', { params: cleanParams(filters), responseType: 'blob' });
    const disposition = String(response.headers['content-disposition'] ?? '');
    const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
    const href = URL.createObjectURL(response.data as Blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = match ? decodeURIComponent(match[1]) : 'deudas-pendientes.xlsx';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  },
};
