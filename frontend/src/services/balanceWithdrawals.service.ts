import api from './api';
import { PaymentMethod } from '../types';

/**
 * Retiro de saldo a favor: dinero que la clínica le entrega al paciente contra
 * su saldo. Lo registran administración y personal médico; sólo administración
 * lo anula (y entonces el dinero vuelve al saldo).
 */

/** Cómo se entrega el dinero. Nunca «con saldo», y no se devuelve a tarjeta desde aquí. */
export const WITHDRAWAL_METHODS = [
  PaymentMethod.cash,
  PaymentMethod.yape,
  PaymentMethod.plin,
  PaymentMethod.transfer,
] as const;

export type WithdrawalMethod = typeof WITHDRAWAL_METHODS[number];

export interface WithdrawalDto {
  amount: number;
  method: WithdrawalMethod;
  /** A quién se entregó y referencia de la operación: es la única constancia. */
  note: string;
  clientRequestId: string;
}

export interface WithdrawalResult {
  id: string;
  patientId: string;
  amount: number;
  method: PaymentMethod;
  note: string;
  createdAt: string;
  /** Saldo a favor del paciente tras la operación. */
  accountBalance: number;
  voided: boolean;
  replayed: boolean;
}

/** Un retiro en la lista de toda la clínica (pantalla Pagos, sólo administración). */
export interface WithdrawalListItem {
  id: string;
  amount: number;
  method: PaymentMethod;
  note: string;
  /** Saldo a favor que le quedó al paciente tras el retiro. */
  balanceAfter: number;
  createdAt: string;
  patient: { id: string; firstName: string; lastName: string; dni: string | null };
  createdBy: { id: string; firstName: string; lastName: string };
  voided: boolean;
  voidedAt: string | null;
  voidReason: string | null;
  voidedBy: { id: string; firstName: string; lastName: string } | null;
}

export interface WithdrawalListFilters {
  page?: number;
  limit?: number;
  method?: WithdrawalMethod;
  search?: string;
  includeVoided?: boolean;
  /** Periodo hecho que termina hoy, o dos días (YYYY-MM-DD) ambos incluidos: cuándo se entregó el dinero. */
  period?: 'today' | 'week' | 'month' | '3months';
  dateFrom?: string;
  dateTo?: string;
}

export interface WithdrawalList {
  data: WithdrawalListItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** De todo lo que cumple el filtro, no sólo de la página. */
  totals: { activeCount: number; activeAmount: number; voidedCount: number };
}

export const balanceWithdrawalsService = {
  async list(filters: WithdrawalListFilters = {}): Promise<WithdrawalList> {
    const response = await api.get<WithdrawalList>('/balance-withdrawals', { params: filters });
    return response.data;
  },

  async create(patientId: string, data: WithdrawalDto): Promise<WithdrawalResult> {
    const response = await api.post<WithdrawalResult>(`/patients/${patientId}/balance-withdrawals`, data);
    return response.data;
  },

  async void(withdrawalId: string, reason: string): Promise<WithdrawalResult> {
    const response = await api.post<WithdrawalResult>(`/balance-withdrawals/${withdrawalId}/void`, { reason });
    return response.data;
  },
};
