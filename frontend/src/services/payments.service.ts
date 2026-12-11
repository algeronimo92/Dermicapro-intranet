import api from './api';
import { Payment, PaymentMethod, PaginatedResponse } from '../types';

export interface CreatePaymentDto {
  patientId: string;
  paymentOrderId?: string;
  appointmentId?: string;
  amountPaid: number;
  paymentMethod: 'cash' | 'card' | 'transfer' | 'yape' | 'plin';
  paymentType: 'reservation' | 'payment_order_payment' | 'service_payment';
  paymentDate?: string;
  receiptUrl?: string;
  notes?: string;
}

export interface PaymentsFilters {
  patientId?: string;
  paymentOrderId?: string;
  appointmentId?: string;
  paymentType?: string;
  paymentMethod?: string;
  /** Nombre, apellido o DNI del paciente. */
  search?: string;
  /** Periodo hecho que termina hoy (día de la clínica). No se combina con dateFrom/dateTo. */
  period?: PaymentPeriod;
  /** Días (YYYY-MM-DD), ambos incluidos. */
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
  includeVoided?: boolean;
}

export type PaymentPeriod = 'today' | 'week' | 'month' | '3months';

/** Totales de todo lo que cumple los filtros (no sólo de la página). Los calcula el servidor. */
export interface PaymentTotals {
  /** Dinero que entró: no incluye anulados ni pagos hechos con saldo a favor. */
  collected: number;
  collectedCount: number;
  /** Pagado con saldo a favor: no es ingreso. */
  paidWithBalance: number;
  paidWithBalanceCount: number;
  byMethod: { method: string; amount: number; count: number }[];
  /** El cuadre del periodo, sólo por fechas (no cambia con paciente, método ni tipo). */
  period: { collected: number; productSales: number; withdrawn: number; net: number };
}

/** Una venta o un cambio hecho en cabina durante una cita. */
export interface CabinEvent {
  appointmentId: string;
  appointmentDate: string;
  patientName: string;
  kind: 'extra' | 'upgrade' | 'downgrade' | 'same';
  how: 'sale' | 'replaced' | 'package_change';
  goldenOffer: boolean;
  from: { label: string; price: number } | null;
  to: { label: string; price: number };
  difference: number;
  sellerName: string | null;
}

/**
 * Lo que se esperaba según las citas del periodo y lo que pasó en cabina. Son
 * precios de tratamientos por fecha de cita, no dinero cobrado.
 */
export interface AppointmentSales {
  trackedSince: string | null;
  partlyUntracked: boolean;
  appointments: { attended: number; pending: number; noShow: number; cancelled: number; continuation: number };
  expected: {
    amount: number; treatments: number; appointments: number;
    attendedAmount: number; pendingAmount: number; pendingAppointments: number;
  };
  missed: { amount: number; treatments: number; appointments: number };
  cabin: {
    appointmentsBase: number;
    appointmentsWithSale: number;
    upselling: { count: number; amount: number };
    extras: { count: number; amount: number };
    upgrades: { count: number; amount: number };
    downgrades: { count: number; amount: number };
    sameValue: { count: number };
    goldenOffers: number;
    aboveBooked: number;
    bySeller: { userId: string; name: string; upsells: number; amount: number; downgrades: number }[];
  };
  dropped: { count: number; amount: number };
  finalAmount: number;
  events: CabinEvent[];
  eventsTotal: number;
}

export interface PaymentList extends PaginatedResponse<Payment> {
  totals: PaymentTotals;
  /** Sólo por fechas: no cambia con paciente, método ni tipo. */
  appointmentSales?: AppointmentSales;
  /** Las fechas que aplicó el servidor (null = sin límite). */
  range: { dateFrom: string | null; dateTo: string | null };
}

/** Corrección de un pago de una orden: el monto y el método correctos, y por qué se corrige. */
export interface CorrectPaymentDto {
  reason: string;
  amountPaid: number;
  paymentMethod: PaymentMethod;
  notes?: string;
}

export const paymentsService = {
  async createPayment(data: CreatePaymentDto): Promise<Payment> {
    const response = await api.post<Payment>('/payments', data);
    return response.data;
  },

  async getPayments(filters?: PaymentsFilters): Promise<PaymentList> {
    const response = await api.get<PaymentList>('/payments', { params: filters });
    return response.data;
  },

  /**
   * Obtiene un pago por ID
   */
  async getPaymentById(id: string): Promise<Payment> {
    const response = await api.get<Payment>(`/payments/${id}`);
    return response.data;
  },

  /**
   * Actualiza un pago (solo notas y receiptUrl)
   */
  async updatePayment(id: string, data: { notes?: string; receiptUrl?: string }): Promise<Payment> {
    const response = await api.put<Payment>(`/payments/${id}`, data);
    return response.data;
  },

  /** Anula un pago (sólo administración). El motivo es obligatorio. */
  async voidPayment(id: string, reason: string): Promise<void> {
    await api.post(`/payments/${id}/void`, { reason });
  },

  /**
   * Corrige un pago de una orden (sólo administración): en una sola operación
   * anula el pago equivocado y registra el correcto con la fecha y los
   * comprobantes del original.
   */
  async correctPayment(id: string, dto: CorrectPaymentDto): Promise<{ payment: Payment; voidedPaymentId: string }> {
    const response = await api.post<{ payment: Payment; voidedPaymentId: string }>(`/payments/${id}/correct`, dto);
    return response.data;
  },

  /**
   * Sube un comprobante de pago
   */
  async uploadReceipt(paymentId: string, files: File[]): Promise<Payment> {
    const formData = new FormData();
    files.forEach(file => formData.append('receipts', file));

    const response = await api.post<Payment>(`/payments/${paymentId}/upload-receipt`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },
};
