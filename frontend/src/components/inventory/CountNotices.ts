/**
 * Qué dice la campana a partir de las notificaciones de la persona. Puro (sólo
 * `import type`) para poder probarlo sin el cliente HTTP.
 */
import type { UserNotifications } from '../../services/notifications.service';
import { lastCountText } from './CountRules';

export interface BellSummary {
  /** La campana se dibuja si llega cualquier bloque (stock bajo, conteo del día o bajas inusuales). */
  visible: boolean;
  hasAlerts: boolean;
  /** Número del globo, o '!' si el aviso no es de productos. */
  badge: string | null;
  label: string;
  /** Aviso del conteo de hoy, si está pendiente. */
  countTask: { title: string; detail: string } | null;
  /** Aviso de bajas fuera de lo normal (admin). */
  unusual: { title: string; countId: string } | null;
}

export function summarizeNotifications(data: UserNotifications | null, now: Date = new Date()): BellSummary {
  const lowStock = data?.lowStock ?? null;
  const daily = data?.dailyCount ?? null;
  const drops = data?.unusualDrops ?? null;
  const visible = Boolean(lowStock || daily || drops);

  const count = lowStock?.count ?? 0;
  const inProgress = daily?.inProgressBy ?? [];
  const countTask = daily && !daily.doneToday
    ? {
      title: inProgress.length > 0 ? `Conteo de hoy en curso (${inProgress.join(', ')})` : 'Falta el conteo de inventario de hoy',
      detail: lastCountText(daily.lastAt, daily.lastBy, now),
    }
    : null;
  const unusual = drops && drops.count > 0
    ? {
      title: drops.count === 1
        ? 'Un conteo reciente tiene bajas fuera de lo normal'
        : `${drops.count} conteos recientes tienen bajas fuera de lo normal`,
      countId: drops.latest.countId,
    }
    : null;

  const hasAlerts = count > 0 || Boolean(countTask) || Boolean(unusual);
  const parts = [
    count > 0 && `${count} producto${count === 1 ? '' : 's'} en alerta de stock`,
    countTask && (inProgress.length > 0 ? 'conteo de hoy en curso' : 'falta el conteo de hoy'),
    unusual && 'bajas fuera de lo normal en un conteo',
  ].filter(Boolean);
  return {
    visible,
    hasAlerts,
    badge: !hasAlerts ? null : count > 99 ? '99+' : count > 0 ? String(count) : '!',
    label: parts.length ? `Notificaciones: ${parts.join(' y ')}` : 'Notificaciones: sin avisos',
    countTask,
    unusual,
  };
}
