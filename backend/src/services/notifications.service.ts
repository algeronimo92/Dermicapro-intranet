import prisma from '../config/database';
import { ROLES, RoleName } from '../constants/roles';
import { getModuleAccess } from './moduleAccess.service';
import { getDailyCountStatus } from './inventory/stockCounts.service';

/**
 * Notificaciones del sistema (campana del menú).
 *
 * El aviso de stock bajo lo reciben sólo admin e inventario, y siempre que
 * puedan ver Inventario (los datos que muestra).
 */
export const LOW_STOCK_ROLES: readonly RoleName[] = [ROLES.ADMIN, ROLES.INVENTORY];
export const MAX_LOW_STOCK_ITEMS = 20;

export interface LowStockItem {
  id: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  stock: number;
  minStock: number;
  targetStock: number | null;
}

export interface UserNotifications {
  /** null: la persona no recibe este tipo. */
  lowStock: { count: number; items: LowStockItem[] } | null;
  /** Conteo de inventario del día. null: la persona no registra conteos. */
  dailyCount: { doneToday: boolean; lastAt: Date | null; lastBy: string | null } | null;
}

/**
 * Notificaciones de la persona. Corre como dueño de la base (ruta /api/auth),
 * por eso antes comprueba que su rol pueda ver Inventario.
 */
export async function getUserNotifications(userId: string, roleName: string | undefined): Promise<UserNotifications> {
  if (!LOW_STOCK_ROLES.includes(roleName as RoleName)) return { lowStock: null, dailyCount: null };

  const access = await getModuleAccess(userId, roleName);
  if (!access.inventory.view) return { lowStock: null, dailyCount: null };

  const where = { isActive: true, stock: { lte: prisma.product.fields.minStock } };
  const [count, items, daily] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      select: { id: true, name: true, brand: true, presentation: true, stock: true, minStock: true, targetStock: true },
      // Primero los agotados y los que más bajo están.
      orderBy: [{ stock: 'asc' }, { name: 'asc' }],
      take: MAX_LOW_STOCK_ITEMS,
    }),
    // El aviso del conteo del día es para quien lo registra.
    access.inventory.count ? getDailyCountStatus() : null,
  ]);
  return {
    lowStock: { count, items },
    dailyCount: daily && {
      doneToday: daily.doneToday,
      lastAt: daily.last?.createdAt ?? null,
      lastBy: daily.last ? `${daily.last.createdBy.firstName} ${daily.last.createdBy.lastName}` : null,
    },
  };
}
