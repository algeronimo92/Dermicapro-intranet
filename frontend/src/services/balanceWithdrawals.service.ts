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

export const balanceWithdrawalsService = {
  async create(patientId: string, data: WithdrawalDto): Promise<WithdrawalResult> {
    const response = await api.post<WithdrawalResult>(`/patients/${patientId}/balance-withdrawals`, data);
    return response.data;
  },

  async void(withdrawalId: string, reason: string): Promise<WithdrawalResult> {
    const response = await api.post<WithdrawalResult>(`/balance-withdrawals/${withdrawalId}/void`, { reason });
    return response.data;
  },
};
