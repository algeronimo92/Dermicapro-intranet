import api from './api';
import { BalanceMovement, CreditTransaction, PaymentMethod } from '../types';

export interface AddCreditDto {
  amount: number;
  paymentMethod: PaymentMethod;
  notes?: string;
}

export interface CreditHistoryResponse {
  accountBalance: number;
  credits: CreditTransaction[];
  /** Todo lo que movió el saldo, del más reciente al más antiguo, con su sentido. */
  movements: BalanceMovement[];
}

export const creditsService = {
  async addCredit(patientId: string, data: AddCreditDto): Promise<{ paymentId: string; accountBalance: number }> {
    const res = await api.post<{ payment: { id: string }; accountBalance: number }>(
      `/patients/${patientId}/add-credit`,
      data
    );
    return { paymentId: res.data.payment.id, accountBalance: Number(res.data.accountBalance) };
  },

  async getCreditHistory(patientId: string): Promise<CreditHistoryResponse> {
    const res = await api.get<CreditHistoryResponse>(`/patients/${patientId}/credit-history`);
    return {
      accountBalance: Number(res.data.accountBalance),
      credits: res.data.credits,
      movements: (res.data.movements ?? []).map((movement) => ({ ...movement, amount: Number(movement.amount) })),
    };
  },
};
