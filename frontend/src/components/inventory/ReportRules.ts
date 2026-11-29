import type {
  CountDay,
  GlobalMovement,
  RotationReport,
  RotationRow,
  StockLossReason,
} from '../../services/inventory.service';
import { LOSS_REASON_LABELS, RETURN_REASON_LABELS } from '../../services/inventory.service';

/**
 * Reglas de las listas de Resumen. El servidor ya marca cada producto
 * (`idle`, `frequentStockout`...), pero esos campos son un añadido al
 * contrato: si no llegan, se calcula lo mismo con los datos básicos.
 */

/** Campos que el servidor agrega a cada fila (opcionales: la pantalla vive sin ellos). */
export interface RotationRowExtra extends RotationRow {
  stockAtStart?: number;
  firstMovementAt?: string | null;
  lossByReason?: Partial<Record<StockLossReason, number>>;
  idle?: boolean;
  frequentStockout?: boolean;
}

export interface RotationReportExtra extends RotationReport {
  rows: RotationRowExtra[];
  /** Conteos del periodo: sin conteos no se sabe qué salió. */
  countsInPeriod?: number;
  lastCountAt?: string | null;
}

export const FREQUENT_STOCKOUT_EVENTS = 2;
export const FREQUENT_STOCKOUT_DAYS = 3;
export const COUNT_DAYS_MAX = 93;

export const productLabel = (p: { name: string; presentation: string | null }) =>
  [p.name, p.presentation].filter(Boolean).join(' · ');

const byName = (a: RotationRow, b: RotationRow) => a.name.localeCompare(b.name, 'es');

/** Más salida: lo que los conteos encontraron de menos, de mayor a menor. */
export function topUsage(rows: RotationRow[]): RotationRow[] {
  return rows.filter(r => r.usedUnits > 0).sort((a, b) => b.usedUnits - a.usedUnits || byName(a, b));
}

/**
 * Parados: con stock y sin salidas en el periodo. Sólo tiene sentido si hubo
 * conteos (las salidas se conocen por ellos): sin conteos devuelve [] y la
 * pantalla lo explica en vez de mostrar una lista falsa.
 */
export function idleRows(report: RotationReportExtra): RotationRowExtra[] {
  if (report.countsInPeriod === 0) return [];
  return report.rows
    .filter(r => (r.idle !== undefined ? r.idle : r.stock > 0 && r.usedUnits === 0 && r.lossUnits === 0))
    .sort((a, b) => b.stock - a.stock || byName(a, b));
}

export const isFrequentStockout = (r: RotationRowExtra) =>
  r.frequentStockout ?? (r.stockoutEvents >= FREQUENT_STOCKOUT_EVENTS || r.stockoutDays >= FREQUENT_STOCKOUT_DAYS);

/** Se agotan seguido: más días en 0 primero. */
export function frequentStockoutRows(rows: RotationRowExtra[]): RotationRowExtra[] {
  return rows.filter(isFrequentStockout)
    .sort((a, b) => b.stockoutDays - a.stockoutDays || b.stockoutEvents - a.stockoutEvents || byName(a, b));
}

/** Bajas con motivo: más unidades primero. */
export function lossRows(rows: RotationRowExtra[]): RotationRowExtra[] {
  return rows.filter(r => r.lossUnits > 0).sort((a, b) => b.lossUnits - a.lossUnits || byName(a, b));
}

/** «3 vencido · 1 roto o dañado». */
export function lossBreakdown(row: RotationRowExtra): string | null {
  const parts = Object.entries(row.lossByReason ?? {})
    .filter(([, n]) => (n ?? 0) > 0)
    .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0))
    .map(([reason, n]) => `${n} ${LOSS_REASON_LABELS[reason as StockLossReason].toLowerCase()}`);
  return parts.length ? parts.join(' · ') : null;
}

/** El producto llegó durante el periodo: "parado desde su primera compra", no desde el inicio. */
export const arrivedDuringPeriod = (row: RotationRowExtra, from: string) =>
  row.stockAtStart === 0 && Boolean(row.firstMovementAt) && clinicDayOf(String(row.firstMovementAt)) >= from;

/** Día de la clínica (UTC-5, sin horario de verano) de un instante ISO. */
export const clinicDayOf = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(0, 10);

// ---------- Fechas ('YYYY-MM-DD', sin hora) ----------

/** 'YYYY-MM-DD' más n días (n puede ser negativo). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Días entre dos fechas, contando ambas. */
export const daysInRange = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;

/** El calendario de conteos muestra a lo más 93 días: los últimos del periodo. */
export function countCalendarRange(from: string, to: string): { from: string; to: string; trimmed: boolean } {
  if (daysInRange(from, to) <= COUNT_DAYS_MAX) return { from, to, trimmed: false };
  return { from: addDays(to, -(COUNT_DAYS_MAX - 1)), to, trimmed: true };
}

/** Celdas del calendario: semanas de lunes a domingo, con huecos antes del primer día. */
export function calendarCells(days: CountDay[]): (CountDay | null)[] {
  if (days.length === 0) return [];
  const weekday = new Date(`${days[0].date}T12:00:00Z`).getUTCDay(); // 0 = domingo
  const blanks = (weekday + 6) % 7;
  return [...Array<null>(blanks).fill(null), ...days];
}

export function countDaysSummary(days: CountDay[], today: string): { withCount: number; withoutCount: number } {
  // Hoy todavía puede contarse: no se cuenta como día sin conteo.
  const past = days.filter(d => d.date < today || d.counts.length > 0);
  const withCount = past.filter(d => d.counts.length > 0).length;
  return { withCount, withoutCount: past.length - withCount };
}

// ---------- Movimientos ----------

/** A dónde lleva un movimiento (compra, devolución o conteo) y qué decir de él. */
export function movementLink(m: GlobalMovement): { to: string; label: string } | null {
  if (m.purchaseItem) return { to: `/inventory/purchases/${m.purchaseItem.purchaseId}`, label: 'Ver compra' };
  if (m.supplierReturnItem) {
    const reason = m.supplierReturnItem.reason ?? m.supplierReturnItem.supplierReturn.reason;
    return { to: `/inventory/returns/${m.supplierReturnItem.returnId}`, label: `Devolución: ${RETURN_REASON_LABELS[reason].toLowerCase()}` };
  }
  if (m.stockCountItem) {
    const { countId, lossQuantity, lossReason } = m.stockCountItem;
    const loss = lossQuantity && lossReason ? ` · ${lossQuantity} de baja (${LOSS_REASON_LABELS[lossReason].toLowerCase()})` : '';
    return { to: `/inventory/counts/${countId}`, label: `Ver conteo${loss}` };
  }
  return null;
}

/** Mensaje de error de una descarga: la API responde JSON aunque se pidió un archivo. */
export async function downloadErrorMessage(err: unknown, fallback: string): Promise<string> {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text()) as { error?: unknown };
      if (typeof parsed.error === 'string') return parsed.error;
    } catch {
      return fallback;
    }
  }
  if (data && typeof (data as { error?: unknown }).error === 'string') return (data as { error: string }).error;
  return fallback;
}
