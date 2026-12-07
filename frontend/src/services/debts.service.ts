import api from './api';

/** `unpaid`: no ha pagado nada de lo que debe. `partial`: lo está pagando por partes. */
export type DebtSituation = 'unpaid' | 'partial';
export type DebtAgeBucket = '0-30' | '31-60' | '61-90' | '90+';
/** `nextAppointment`: la próxima cita más cercana primero; quien no tiene va al final. */
export type DebtSort = 'debt' | 'oldest' | 'lastPayment' | 'attendedUnpaid' | 'nextAppointment';

/**
 * Qué hay para resolver: cita pasada sin marcar, falta sin nueva fecha, sesiones
 * hechas sin pagar, paciente sin próxima cita, o paciente que viene hoy o mañana
 * (`comingSoon`, lo decide el servidor con el día de la clínica).
 */
export type DebtAttention = 'unmarked' | 'missed' | 'attendedUnpaid' | 'noNextAppointment' | 'comingSoon';

/** Estado de la cita de una sesión. `cancelled`: la cita se canceló y la sesión se dio de baja con ella. */
export type DebtSessionStatus = 'attended' | 'reserved' | 'in_progress' | 'no_show' | 'cancelled';
/** La última cita nunca es una cancelada. */
export type DebtAppointmentStatus = Exclude<DebtSessionStatus, 'cancelled'>;

/**
 * Qué hay que hacer con la cita de una sesión (lo decide el servidor):
 * - `unmarked`: es de un día anterior a hoy y sigue reservada o en atención;
 * - `missed`: el paciente no asistió y esa sesión no tiene nueva fecha.
 */
export type DebtSessionAction = 'unmarked' | 'missed';

/** Una sesión del tratamiento con la cita en la que está (o estuvo, si se canceló). */
export interface DebtSession {
  sessionNumber: number | null;
  appointmentId: string;
  date: string;
  status: DebtSessionStatus;
  /** Sólo en las canceladas: cuándo y quién canceló la cita. */
  cancelledAt: string | null;
  cancelledBy: string | null;
  /** Dónde ofrecer botones; `null` si no hay nada que hacer. */
  needsAction: DebtSessionAction | null;
  /** En una falta o cancelación: la cita que hoy tiene ese mismo número de sesión. */
  rescheduledIn: string | null;
}

export interface DebtAppointment {
  id: string;
  scheduledDate: string;
  status: DebtAppointmentStatus;
}

/**
 * Asistencia a las citas de lo que se debe. En un tratamiento se cuentan
 * sesiones; en el paciente, `attended`, `noShow`, `cancelled` y `unmarked` son
 * citas distintas y `rescheduled` y `withoutNewDate` la suma de sus tratamientos.
 */
export interface DebtCounters {
  attended: number;
  noShow: number;
  cancelled: number;
  /** Citas de un día anterior a hoy que siguen reservadas o en atención. */
  unmarked: number;
  /** Veces que una sesión cambió de fecha. */
  rescheduled: number;
  /** Números de sesión libres por una falta o cancelación que hoy no están en ninguna cita. */
  withoutNewDate: number;
}

export interface DebtTreatment {
  serviceInstanceId: string;
  serviceName: string;
  /** Nombre del paquete en el catálogo («x6»), si tiene. */
  packageLabel: string | null;
  totalSessions: number;
  /** Sesiones realizadas, contadas de las citas atendidas (igual a `counters.attended`). */
  attendedSessions: number;
  finalPrice: number;
  soldBy: string;
  concluded: boolean;
  counters: DebtCounters;
  /** Sus citas, de la más antigua a la más nueva, incluidas las canceladas. */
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
  /** Parte de `debt` que corresponde a sesiones ya hechas. */
  attendedUnpaid: number;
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
  /** Asistencia a las citas de los tratamientos que debe. */
  counters: DebtCounters;
  /** Citas en las que hay algo que hacer: sin marcar, y faltas sin nueva fecha. */
  pendingActions: { unmarked: number; missed: number };
  /** Lo ya recibido en sesiones que no ha pagado. Es parte de `debt`, no se suma. */
  attendedUnpaid: number;
  /** La cita más reciente (ya pasada) de alguno de los tratamientos que debe; nunca una cancelada. */
  lastAppointment: DebtAppointment | null;
  /** Última vez que asistió a la clínica (a cualquier cita); null si nunca asistió. */
  lastVisitAt: string | null;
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
  /** Cuántos pacientes hay por resolver en cada motivo, en toda la clínica. */
  attention: {
    unmarked: { patients: number };
    missed: { patients: number };
    attendedUnpaid: { patients: number; amount: number };
    comingSoon: { patients: number };
    noNextAppointment: { patients: number };
  };
}

export interface DebtFilters {
  search?: string;
  situation?: DebtSituation | '';
  age?: DebtAgeBucket | '';
  attention?: DebtAttention | '';
  /** Clientes antiguos: no viene hace N meses o más. No va junto con `from`/`to`. */
  months?: number | '';
  /** Última visita entre estas fechas, YYYY-MM-DD, las dos incluidas. */
  from?: string;
  to?: string;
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
  /** Todos los que cumplen los filtros (no sólo la página), para seleccionarlos. */
  filteredPatients: { id: string; debt: number }[];
  /** La antigüedad aplicada, con sus fechas ya resueltas. */
  absence: { fromKey: string | null; toKey: string; months: number | null } | null;
}

export type SettleMethod = 'cash' | 'card' | 'transfer' | 'yape' | 'plin';

/** Lo que se registraría al marcar como pagados a los pacientes elegidos. */
export interface SettlementPreview {
  patients: {
    patient: PatientDebt['patient'];
    debt: number;
    /** Pagos que se registrarán (uno por orden de pago con deuda). */
    payments: number;
    /** Tiene tratamientos sin orden de pago: se le crea una para poder registrar el pago. */
    createsOrder: boolean;
  }[];
  total: number;
  payments: number;
  /** Elegidos que ya no deben nada. */
  withoutDebt: number;
}

export interface SettlementResult { patients: number; payments: number; total: number; ordersCreated: number }


/** Sin valores vacíos: la API rechaza un filtro que no reconoce. */
function cleanParams(params: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value !== undefined));
}

export const debtsService = {
  async list(filters: DebtFilters & { page?: number; limit?: number } = {}): Promise<DebtListResponse> {
    const response = await api.get<DebtListResponse>('/debts', { params: cleanParams(filters) });
    return response.data;
  },

  /** Qué pagos se registrarían; no guarda nada. */
  async previewSettle(patientIds: string[]): Promise<SettlementPreview> {
    const response = await api.post<SettlementPreview>('/debts/settle/preview', { patientIds });
    return response.data;
  },

  /** Registra el pago completo de lo que deben (todo o nada). `expectedTotal`: el total que se confirmó. */
  async settle(input: {
    patientIds: string[]; paymentMethod: SettleMethod; note: string; expectedTotal: number;
  }): Promise<SettlementResult> {
    const response = await api.post<SettlementResult>('/debts/settle', input);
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
