import api from './api';

/**
 * Lo que se hace con un tratamiento después de venderlo: concluirlo antes de
 * terminar (con devolución a saldo a favor) y deshacer esa conclusión.
 *
 * Los montos los calcula el servidor: la pantalla muestra la vista previa y al
 * confirmar manda el monto que vio.
 */

export type ConcludeReason = 'patient_declined' | 'adverse_reaction' | 'relocation' | 'other' | 'gift_declined';

/** Motivos de la lista. «Otro» exige una nota. */
export const CONCLUDE_REASONS: { value: ConcludeReason; label: string }[] = [
  { value: 'patient_declined', label: 'El paciente no desea continuar' },
  { value: 'adverse_reaction', label: 'Reacción al tratamiento' },
  { value: 'relocation', label: 'Mudanza o viaje' },
  { value: 'other', label: 'Otro' },
];

/** El único motivo con que se cierra el regalo de una golden offer (no se cobra). */
export const GIFT_DECLINED_REASON: { value: ConcludeReason; label: string } =
  { value: 'gift_declined', label: 'El cliente desistió del regalo' };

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
  /** Es el regalo de una golden offer: cerrarlo es «el cliente desistió del regalo». */
  isGift?: boolean;
  /** Regalos ya hechos de su golden offer que pasan a cobrarse a precio de lista. */
  giftCharges?: { serviceInstanceId: string; serviceName: string; attendedSessions: number; amount: number }[];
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
  kind: 'early_conclusion' | 'conclusion_reversal' | 'package_change';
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

/** Un paquete del catálogo, lo justo para elegirlo. */
export interface PackageOption {
  id: string;
  label: string | null;
  sessions: number;
  price: number;
}

export interface ChangeOptions {
  serviceInstanceId: string;
  serviceName: string;
  current: PackageOption;
  /** Los demás paquetes activos del mismo servicio. */
  options: PackageOption[];
  /** Lo que impide cambiar ahora mismo (vacío = se puede). */
  blockers: string[];
}

export interface ChangeSummary {
  serviceInstanceId: string;
  patientId: string;
  serviceName: string;
  from: PackageOption;
  to: PackageOption;
  /** El paquete anterior tenía un precio pactado a mano: no se arrastra al nuevo. */
  negotiatedPriceDropped: boolean;
  paymentOrder: {
    id: string;
    totalBefore: number;
    totalAfter: number;
    statusBefore: string;
    statusAfter: string;
    paidNet: number;
    debtBefore: number;
    debtAfter: number;
  } | null;
  creditAmount: number;
  balanceBefore: number;
  balanceAfter: number;
  keptSessions: { appointmentId: string; scheduledDate: string; sessionNumberBefore: number | null; sessionNumberAfter: number }[];
  removedSessions: ConclusionSummary['removedSessions'];
  blockers: string[];
}

export interface ChangePackageDto {
  /** La cita desde la que se pide: su sesión se conserva pase lo que pase. */
  appointmentId: string;
  newServicePackageId: string;
  reason?: string;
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

  async getChangeOptions(serviceInstanceId: string, appointmentId: string): Promise<ChangeOptions> {
    const response = await api.get<ChangeOptions>(`/service-instances/${serviceInstanceId}/change-package/options`, {
      params: { appointmentId },
    });
    return response.data;
  },

  async previewPackageChange(serviceInstanceId: string, appointmentId: string, newServicePackageId: string): Promise<ChangeSummary> {
    const response = await api.post<ChangeSummary>(`/service-instances/${serviceInstanceId}/change-package/preview`, {
      appointmentId, newServicePackageId,
    });
    return response.data;
  },

  async changePackage(serviceInstanceId: string, data: ChangePackageDto): Promise<AdjustmentResult> {
    const response = await api.post<AdjustmentResult>(`/service-instances/${serviceInstanceId}/change-package`, data);
    return response.data;
  },
};
