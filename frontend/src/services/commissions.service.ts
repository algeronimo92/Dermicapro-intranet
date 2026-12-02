import api from './api';
import type { AppointmentInterest, SaleOrigin } from '../types';

/** `automatic`: la generó el sistema al atender. `manual`: se registró a mano por una venta en cabina. */
export type CommissionOrigin = 'automatic' | 'manual';

/**
 * ¿Ya se puede aprobar? Lo decide el servidor: el paciente vino a su cita y
 * pagó al menos una parte del tratamiento.
 */
export interface CommissionRelease {
  releasable: boolean;
  /** Lo que falta para liberarla; null si ya se puede aprobar. */
  waitingFor: 'attendance' | 'payment' | null;
  /** Lo pagado del tratamiento. */
  paid: number;
}

/** Tratamiento de la cita de una comisión (lo que se hizo). */
export interface CommissionAppointmentService {
  serviceInstance: {
    id: string;
    saleOrigin: SaleOrigin;
    service: { id: string; name: string };
    servicePackage: { id: string; label: string | null; sessions: number };
  };
}

export interface Commission {
  id: string;
  salesPersonId: string;
  appointmentId: string;
  serviceInstanceId?: string | null;
  serviceId?: string | null;
  servicePackageId?: string | null;
  commissionRate: number;
  baseAmount: number;
  commissionAmount: number;
  status: 'pending' | 'approved' | 'paid' | 'cancelled' | 'rejected';
  origin?: CommissionOrigin;
  /**
   * Cuadro del paquete con el que se calculó: vendedores, o personal de cabina
   * por cambio del servicio de interés o por venta. Null en las manuales.
   */
  scheme?: 'sales' | 'cabin_change' | 'cabin_sale' | null;
  /** No nulo: comisión de quien separó la cita por un servicio de interés que no se hizo. */
  appointmentInterestId?: string | null;
  /** Quién registró una comisión manual. */
  createdBy?: { id: string; firstName: string; lastName: string } | null;
  /** Sólo en la lista (`GET /commissions`). */
  release?: CommissionRelease | null;
  approvedAt?: string | null;
  approvedById?: string | null;
  paidAt?: string | null;
  paidById?: string | null;
  paymentMethod?: string | null;
  paymentReference?: string | null;
  notes?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
  updatedAt: string;
  salesPerson?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  };
  appointment?: {
    id: string;
    scheduledDate: string;
    status: string;
    attendedAt?: string | null;
    patient: {
      id: string;
      firstName: string;
      lastName: string;
      dni: string;
    };
    /** Con qué se separó la cita («vino por»). */
    interests?: AppointmentInterest[];
    /** Lo que la cita tiene hoy («se hizo»). */
    appointmentServices?: CommissionAppointmentService[];
  };
  service?: {
    id: string;
    name: string;
  };
  servicePackage?: {
    id: string;
    label?: string | null;
    sessions: number;
    price: number;
  };
  serviceInstance?: {
    id: string;
    finalPrice: number;
    totalSessions: number;
  };
  approvedBy?: {
    id: string;
    firstName: string;
    lastName: string;
  };
  paidBy?: {
    id: string;
    firstName: string;
    lastName: string;
  };
}

export interface CommissionsResponse {
  data: Commission[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  summary?: {
    totals: Array<{
      status: string;
      count: number;
      amount: number;
    }>;
  };
}

export interface CommissionSummary {
  salesPerson: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  };
  byStatus: Record<string, { count: number; amount: number }>;
  totalAmount: number;
  totalCount: number;
}

export interface CommissionsFilters {
  page?: number;
  limit?: number;
  status?: string;
  salesPersonId?: string;
  startDate?: string;
  endDate?: string;
  serviceId?: string;
  /** Sólo las de una cita. */
  appointmentId?: string;
  origin?: CommissionOrigin;
}

export interface CreateManualCommissionDto {
  appointmentId: string;
  /** Tratamiento de la cita que se comisiona. */
  serviceInstanceId: string;
  /** Para quién es. Sólo lo envía administración; el resto la registra para sí. */
  salesPersonId?: string;
  commissionAmount: number;
  /** Explicación del cambio hecho en cabina (obligatoria, máx. 500). */
  notes: string;
}

const commissionsService = {
  /**
   * Obtener todas las comisiones con filtros
   */
  getAllCommissions: async (filters: CommissionsFilters = {}): Promise<CommissionsResponse> => {
    const params = new URLSearchParams();

    if (filters.page) params.append('page', filters.page.toString());
    if (filters.limit) params.append('limit', filters.limit.toString());
    if (filters.status) params.append('status', filters.status);
    if (filters.salesPersonId) params.append('salesPersonId', filters.salesPersonId);
    if (filters.startDate) params.append('startDate', filters.startDate);
    if (filters.endDate) params.append('endDate', filters.endDate);
    if (filters.serviceId) params.append('serviceId', filters.serviceId);
    if (filters.appointmentId) params.append('appointmentId', filters.appointmentId);
    if (filters.origin) params.append('origin', filters.origin);

    const response = await api.get(`/commissions?${params.toString()}`);
    return response.data;
  },

  /**
   * Obtener una comisión por ID
   */
  getCommissionById: async (id: string): Promise<Commission> => {
    const response = await api.get(`/commissions/${id}`);
    return response.data;
  },

  /**
   * Obtener resumen de comisiones por vendedor
   */
  getCommissionsSummary: async (startDate?: string, endDate?: string): Promise<CommissionSummary[]> => {
    const params = new URLSearchParams();
    if (startDate) params.append('startDate', startDate);
    if (endDate) params.append('endDate', endDate);

    const response = await api.get(`/commissions/summary?${params.toString()}`);
    return response.data;
  },

  /**
   * Registrar a mano la comisión de una venta en cabina sobre una cita
   * atendida. Nace pendiente; la aprueba administración.
   */
  createManualCommission: async (data: CreateManualCommissionDto): Promise<Commission> => {
    const response = await api.post('/commissions', data);
    return response.data;
  },

  /**
   * Aprobar una comisión. `commissionAmount` corrige el monto y sólo vale para
   * las registradas a mano.
   */
  approveCommission: async (id: string, notes?: string, commissionAmount?: number): Promise<Commission> => {
    const response = await api.post(`/commissions/${id}/approve`, { notes, commissionAmount });
    return response.data;
  },

  /**
   * Rechazar una comisión
   */
  rejectCommission: async (id: string, rejectionReason: string): Promise<Commission> => {
    const response = await api.post(`/commissions/${id}/reject`, { rejectionReason });
    return response.data;
  },

  /**
   * Marcar comisión como pagada
   */
  markAsPaid: async (
    id: string,
    paymentMethod?: string,
    paymentReference?: string,
    notes?: string
  ): Promise<Commission> => {
    const response = await api.post(`/commissions/${id}/pay`, {
      paymentMethod,
      paymentReference,
      notes,
    });
    return response.data;
  },

  /**
   * Cancelar una comisión
   */
  cancelCommission: async (id: string, notes?: string): Promise<Commission> => {
    const response = await api.post(`/commissions/${id}/cancel`, { notes });
    return response.data;
  },

  /**
   * Aprobar múltiples comisiones en lote
   */
  batchApprove: async (commissionIds: string[], notes?: string): Promise<{ message: string; count: number }> => {
    const response = await api.post('/commissions/batch/approve', { commissionIds, notes });
    return response.data;
  },

  /**
   * Marcar múltiples comisiones como pagadas en lote
   */
  batchMarkAsPaid: async (
    commissionIds: string[],
    paymentMethod?: string,
    paymentReference?: string,
    notes?: string
  ): Promise<{ message: string; count: number }> => {
    const response = await api.post('/commissions/batch/pay', {
      commissionIds,
      paymentMethod,
      paymentReference,
      notes,
    });
    return response.data;
  },
};

export default commissionsService;
