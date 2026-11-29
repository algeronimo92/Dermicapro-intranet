import prisma from '../config/database';
import { ROLES, RoleName } from '../constants/roles';
import { clinicDayStartUtc, shiftDateKey } from '../utils/dateUtils';
import { getModuleAccess } from './moduleAccess.service';
import { findUnusualLines, getDailyCountStatus, getOthersInProgress, UNUSUAL_MIN_UNITS } from './inventory/stockCounts.service';
import { clinicDay } from './inventory/stockFlow.service';

/**
 * Notificaciones del sistema (campana del menú). Cada aviso se decide por
 * separado:
 * - Stock bajo: sólo admin e inventario, y siempre que puedan ver Inventario.
 * - Conteo del día: quien pueda registrar conteos, sea cual sea su rol (el
 *   admin puede delegar el conteo a una asistente desde Empleados → Privilegios).
 * - Bajas fuera de lo normal: sólo admin, la segunda mirada sobre lo que otro contó.
 */
export const LOW_STOCK_ROLES: readonly RoleName[] = [ROLES.ADMIN, ROLES.INVENTORY];
export const MAX_LOW_STOCK_ITEMS = 20;
/** Días (de la clínica, contando hoy) en que se busca un conteo con bajas inusuales. */
export const UNUSUAL_DROP_DAYS = 3;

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
  dailyCount: {
    doneToday: boolean;
    lastAt: Date | null;
    lastBy: string | null;
    /** Otras personas con un conteo en curso hoy (sólo el nombre). */
    inProgressBy: string[];
  } | null;
  /** Conteos de los últimos días con alguna baja fuera de lo normal. null: no es admin o no hay. */
  unusualDrops: { count: number; latest: { countId: string; createdAt: Date } } | null;
}

const NONE: UserNotifications = { lowStock: null, dailyCount: null, unusualDrops: null };

async function lowStockNotice() {
  const where = { isActive: true, stock: { lte: prisma.product.fields.minStock } };
  const [count, items] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      select: { id: true, name: true, brand: true, presentation: true, stock: true, minStock: true, targetStock: true },
      // Primero los agotados y los que más bajo están.
      orderBy: [{ stock: 'asc' }, { name: 'asc' }],
      take: MAX_LOW_STOCK_ITEMS,
    }),
  ]);
  return { count, items };
}

async function dailyCountNotice(userId: string): Promise<NonNullable<UserNotifications['dailyCount']>> {
  const [daily, others] = await Promise.all([getDailyCountStatus(), getOthersInProgress(userId)]);
  return {
    doneToday: daily.doneToday,
    lastAt: daily.last?.createdAt ?? null,
    lastBy: daily.last ? `${daily.last.createdBy.firstName} ${daily.last.createdBy.lastName}` : null,
    inProgressBy: daily.doneToday ? [] : others.map(o => o.name),
  };
}

/**
 * Conteos recientes con alguna baja inusual (misma regla que la lista y el
 * detalle). La campana consulta cada pocos minutos: la base filtra primero las
 * líneas que podrían serlo (faltante de al menos 3 sin contar la baja con
 * motivo), y el promedio sólo se busca para las que quedan en duda.
 */
export async function unusualDropsNotice(now = new Date()): Promise<UserNotifications['unusualDrops']> {
  const since = clinicDayStartUtc(shiftDateKey(clinicDay(now), -(UNUSUAL_DROP_DAYS - 1)));
  const counts = await prisma.stockCount.findMany({
    where: { createdAt: { gte: since } },
    select: {
      id: true,
      createdAt: true,
      items: {
        // Sólo las líneas con faltante: las que cuadran no pueden ser una baja.
        where: { countedStock: { lt: prisma.stockCountItem.fields.expectedStock } },
        select: { productId: true, expectedStock: true, countedStock: true, lossQuantity: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
  const candidates = counts.map(c => ({
    ...c,
    items: c.items.filter(i => i.expectedStock - i.countedStock - (i.lossQuantity ?? 0) >= UNUSUAL_MIN_UNITS),
  })).filter(c => c.items.length > 0);
  if (!candidates.length) return null;
  const unusual = await findUnusualLines(candidates);
  const flagged = candidates.filter(c => (unusual.get(c.id)?.size ?? 0) > 0);
  if (!flagged.length) return null;
  return { count: flagged.length, latest: { countId: flagged[0].id, createdAt: flagged[0].createdAt } };
}

/**
 * Notificaciones de la persona. Corre como dueño de la base (ruta /api/auth),
 * por eso antes comprueba qué puede ver en Inventario.
 */
export async function getUserNotifications(userId: string, roleName: string | undefined): Promise<UserNotifications> {
  const access = await getModuleAccess(userId, roleName);
  if (!access.inventory.view) return NONE;

  const getsLowStock = LOW_STOCK_ROLES.includes(roleName as RoleName);
  const isAdmin = roleName === ROLES.ADMIN;
  const [lowStock, dailyCount, unusualDrops] = await Promise.all([
    getsLowStock ? lowStockNotice() : null,
    // El aviso del conteo del día es para quien lo registra.
    access.inventory.count ? dailyCountNotice(userId) : null,
    isAdmin ? unusualDropsNotice() : null,
  ]);
  return { lowStock, dailyCount, unusualDrops };
}
