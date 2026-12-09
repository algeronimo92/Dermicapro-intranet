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
  account_credit: 'Recarga de saldo',
  penalty: 'Penalidad',
  other: 'Otro',
};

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
