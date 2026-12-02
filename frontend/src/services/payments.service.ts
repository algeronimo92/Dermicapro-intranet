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
  page?: number;
  limit?: number;
  includeVoided?: boolean;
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

  async getPayments(filters?: PaymentsFilters): Promise<PaginatedResponse<Payment>> {
    const response = await api.get<PaginatedResponse<Payment>>('/payments', { params: filters });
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
