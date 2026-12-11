import type { PaymentPeriod } from '../services/payments.service';
import { dateKeyText } from './leadTexts';

/** Qué periodo se está viendo: uno hecho, todo el historial o dos fechas elegidas. */
export type PeriodChoice = PaymentPeriod | 'all' | 'custom';

export const PERIOD_OPTIONS: { value: PeriodChoice; label: string }[] = [
  { value: 'today', label: 'Hoy' },
  { value: 'week', label: '7 días' },
  { value: 'month', label: 'Último mes' },
  { value: '3months', label: '3 meses' },
  { value: 'all', label: 'Todo' },
  { value: 'custom', label: 'Personalizado' },
];

export const PAYMENT_TYPE_LABELS: Record<string, string> = {
  payment_order_payment: 'Orden de pago',
  reservation: 'Reserva',
  service_payment: 'Servicio',
  account_credit: 'Abono a saldo',
  penalty: 'Penalidad',
  other: 'Otro',
};

const GOLDEN_OFFER_NOTE = 'Separación de golden offer';

/** El concepto de un pago: su tipo, salvo la separación de una golden offer (se guarda como abono a saldo). */
export const paymentConcept = (payment: { paymentType: string; notes?: string | null }): string =>
  (payment.paymentType === 'account_credit' && payment.notes?.startsWith(GOLDEN_OFFER_NOTE)
    ? GOLDEN_OFFER_NOTE
    : PAYMENT_TYPE_LABELS[payment.paymentType] ?? payment.paymentType);

/** Las fechas que aplicó el servidor, en palabras. */
export function rangeText(range: { dateFrom: string | null; dateTo: string | null }): string {
  const { dateFrom, dateTo } = range;
  if (dateFrom && dateTo) return dateFrom === dateTo ? `Solo el ${dateKeyText(dateFrom)}` : `Del ${dateKeyText(dateFrom)} al ${dateKeyText(dateTo)}`;
  if (dateFrom) return `Desde el ${dateKeyText(dateFrom)}`;
  if (dateTo) return `Hasta el ${dateKeyText(dateTo)}`;
  return 'Todo el historial';
}

/** Parte de un total, de 0 a 100, para el ancho de una barra. */
export const shareOf = (amount: number, total: number): number =>
  (total > 0 ? Math.max(0, Math.min(100, (amount / total) * 100)) : 0);

/** Con signo delante: «+ S/ 700.00», «− S/ 700.00». El cero va sin signo: «S/ 0.00». */
export const signedSoles = (amount: number, format: (value: number) => string): string =>
  (amount === 0 ? format(0) : `${amount < 0 ? '−' : '+'} ${format(Math.abs(amount))}`);

interface CabinEventText {
  kind: 'extra' | 'upgrade' | 'downgrade' | 'same';
  how: 'sale' | 'replaced' | 'package_change';
  goldenOffer: boolean;
}

/** Qué pasó en cabina, en dos o tres palabras. */
export function cabinEventLabel(event: CabinEventText): string {
  if (event.kind === 'extra') return event.goldenOffer ? 'Golden offer adicional' : 'Venta adicional';
  const what = event.how === 'package_change' ? 'Cambio de paquete' : event.goldenOffer ? 'Cambio por golden offer' : 'Cambio de tratamiento';
  if (event.kind === 'upgrade') return `${what} a más`;
  if (event.kind === 'downgrade') return `${what} a menos`;
  return `${what} del mismo valor`;
}
