import api from './api';

/**
 * Lo que se hace con un tratamiento después de venderlo: concluirlo antes de
 * terminar (con devolución a saldo a favor) y deshacer esa conclusión.
 *
 * Los montos los calcula el servidor: la pantalla muestra la vista previa y al
 * confirmar manda el monto que vio.
 */

export type ConcludeReason = 'patient_declined' | 'adverse_reaction' | 'relocation' | 'other';

/** Motivos de la lista. «Otro» exige una nota. */
export const CONCLUDE_REASONS: { value: ConcludeReason; label: string }[] = [
  { value: 'patient_declined', label: 'El paciente no desea continuar' },
  { value: 'adverse_reaction', label: 'Reacción al tratamiento' },
  { value: 'relocation', label: 'Mudanza o viaje' },
  { value: 'other', label: 'Otro' },
];

/** Por qué no hay nada que pasar a saldo. */
export type NoCreditReason =
  | 'no_payment_order'
  | 'order_cancelled'
  | 'nothing_paid'
  | 'sessions_cover_price'
  | 'other_packages_first'
  | 'debt_remains';

export interface ConclusionSummary {
  serviceInstanceId: string;
  patientId: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  attendedSessions: number;
  unitPrice: number;
  /** 'backfill': el precio por sesión es el del catálogo, no el del día de la venta. */
  unitPriceSource: 'sale' | 'backfill';
  consumedValue: number;
  finalPriceBefore: number;
  finalPriceAfter: number;
  paymentOrder: {
    id: string;
    totalBefore: number;
    totalAfter: number;
    statusBefore: string;
    statusAfter: string;
    paidNet: number;
    debtBefore: number;
    debtAfter: number;
    otherPackages: number;
  } | null;
  creditAmount: number;
  noCreditReason: NoCreditReason | null;
  balanceBefore: number;
  balanceAfter: number;
  removedSessions: {
    sessionNumber: number | null;
    appointmentId: string;
    scheduledDate: string;
    appointmentStatus: string;
    cancelsAppointment: boolean;
  }[];
  hasCommission: boolean;
  blockers: string[];
}

export interface ReversalSummary {
  serviceInstanceId: string;
  patientId: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  attendedSessions: number;
  concludedAt: string;
  concludeReason: string | null;
  finalPriceBefore: number;
  finalPriceAfter: number;
  /** Lo que se descuenta del saldo a favor. */
  creditAmount: number;
  balanceBefore: number;
  balanceAfter: number;
  paymentOrder: {
    id: string;
    totalBefore: number;
    totalAfter: number;
    statusBefore: string;
    statusAfter: string;
    debtAfter: number;
  } | null;
  blockers: string[];
}

export interface AdjustmentResult {
  adjustmentId: string | null;
  serviceInstanceId: string;
  kind: 'early_conclusion' | 'conclusion_reversal';
  /** Con signo: lo que sumó (concluir) o restó (deshacer) al saldo a favor. */
  balanceDelta: number;
  balanceAfter: number;
  finalPriceBefore: number;
  finalPriceAfter: number;
  replayed: boolean;
}

export interface ConcludeDto {
  reason: ConcludeReason;
  note?: string;
  clientRequestId: string;
  /** El monto a saldo que mostró la vista previa: si ya no coincide, no se guarda. */
  expectedCreditAmount: number;
}

export const serviceInstancesService = {
  async previewConclusion(serviceInstanceId: string): Promise<ConclusionSummary> {
    const response = await api.post<ConclusionSummary>(`/service-instances/${serviceInstanceId}/conclude/preview`);
    return response.data;
  },

  async conclude(serviceInstanceId: string, data: ConcludeDto): Promise<AdjustmentResult> {
    const response = await api.post<AdjustmentResult>(`/service-instances/${serviceInstanceId}/conclude`, data);
    return response.data;
  },

  async previewConclusionReversal(serviceInstanceId: string): Promise<ReversalSummary> {
    const response = await api.post<ReversalSummary>(`/service-instances/${serviceInstanceId}/conclude/revert/preview`);
    return response.data;
  },

  async revertConclusion(serviceInstanceId: string, data: { reason: string; clientRequestId: string }): Promise<AdjustmentResult> {
    const response = await api.post<AdjustmentResult>(`/service-instances/${serviceInstanceId}/conclude/revert`, data);
    return response.data;
  },
};
