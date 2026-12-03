import type { LeadRecency, LeadTreatment } from '../services/leads.service';

/** «Hoy», «12 días», «3 meses», «1 año y 2 meses» (mismas palabras que el Excel y el PDF). */
export function timeAgoText(days: number | null): string {
  if (days === null) return '';
  if (days === 0) return 'Hoy';
  if (days < 31) return days === 1 ? '1 día' : `${days} días`;
  const months = Math.max(1, Math.round(days / 30.44));
  if (months < 12) return months === 1 ? '1 mes' : `${months} meses`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const y = years === 1 ? '1 año' : `${years} años`;
  return rest === 0 ? y : `${y} y ${rest === 1 ? '1 mes' : `${rest} meses`}`;
}

/** «hace 3 meses», «hoy». */
export const agoPhrase = (days: number | null): string =>
  (days === null ? '' : days === 0 ? 'hoy' : `hace ${timeAgoText(days)}`);

export const RECENCY_LABELS: Record<LeadRecency, string> = {
  '0-30': 'Últimos 30 días',
  '31-90': '1 a 3 meses',
  '91-180': '3 a 6 meses',
  '181-365': '6 meses a 1 año',
  '365+': 'Más de 1 año',
  never: 'Nunca asistió',
};

export const RECENCY_ORDER: LeadRecency[] = ['0-30', '31-90', '91-180', '181-365', '365+', 'never'];

export const treatmentLabel = (t: Pick<LeadTreatment, 'serviceName' | 'packageLabel'>): string =>
  (t.packageLabel ? `${t.serviceName} ${t.packageLabel}` : t.serviceName);
