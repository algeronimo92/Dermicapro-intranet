import type { LeadRecency, LeadTreatment, SpendTier, SpendTierThresholds } from '../services/leads.service';
import { formatSoles } from './money';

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

export const TIER_LABELS: Record<SpendTier, string> = {
  vip: 'VIP',
  high: 'Alto',
  medium: 'Medio',
  low: 'Bajo',
  none: 'Sin compras',
};

export const TIER_ORDER: SpendTier[] = ['vip', 'high', 'medium', 'low', 'none'];

/** Mismas reglas que el backend (`tierOf`): desde el monto, incluido. */
export function tierOf(total: number, tiers: SpendTierThresholds): SpendTier {
  if (total <= 0) return 'none';
  if (total >= tiers.vip) return 'vip';
  if (total >= tiers.high) return 'high';
  if (total >= tiers.medium) return 'medium';
  return 'low';
}

/** «Desde S/ 3,000.00», «S/ 1,000.00 a S/ 2,999.99», «Menos de S/ 300.00», «S/ 0.00». */
export function tierRangeText(tier: SpendTier, tiers: SpendTierThresholds): string {
  const upTo = (limit: number) => formatSoles(Math.max(0, limit - 0.01));
  switch (tier) {
    case 'vip': return `Desde ${formatSoles(tiers.vip)}`;
    case 'high': return `${formatSoles(tiers.high)} a ${upTo(tiers.vip)}`;
    case 'medium': return `${formatSoles(tiers.medium)} a ${upTo(tiers.high)}`;
    case 'low': return `Menos de ${formatSoles(tiers.medium)}`;
    default: return 'No gastó nada';
  }
}

/** Cuántos pacientes caen en cada categoría con unos montos (para probar montos antes de guardarlos). */
export function countByTier(spends: readonly number[], patients: number, tiers: SpendTierThresholds): Record<SpendTier, number> {
  const counts: Record<SpendTier, number> = { vip: 0, high: 0, medium: 0, low: 0, none: 0 };
  for (const total of spends) counts[tierOf(total, tiers)] += 1;
  counts.none += Math.max(0, patients - spends.filter((v) => v > 0).length);
  return counts;
}
