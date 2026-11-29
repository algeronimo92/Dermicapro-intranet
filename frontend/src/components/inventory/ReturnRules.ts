/** Reglas de pantalla de las devoluciones al proveedor (sin React, para probarlas). */
import type { SupplierReturnReason, SupplierReturnStatus } from '../../services/inventory.service';

/** Color del estado (lo que respondió el proveedor). */
export const RETURN_STATUS_CLASS: Record<SupplierReturnStatus, string> = {
  pending: 'badge badge-warning',
  replaced: 'badge badge-success',
  credit_note: 'badge badge-info',
  rejected: 'badge badge-error',
};

export interface ReturnLineDraft {
  product: { id: string; name: string; brand: string | null; presentation: string | null; stock: number };
  quantity: string;
  /** Vacío = el motivo general. */
  reason: SupplierReturnReason | '';
}

export function returnLineError(line: ReturnLineDraft): string | null {
  const qty = Number(line.quantity);
  if (!(qty >= 1)) return 'Indica la cantidad';
  if (qty > line.product.stock) return `Solo hay ${line.product.stock} en stock`;
  return null;
}

export interface ReturnReviewLine {
  productId: string;
  name: string;
  detail: string;
  stock: number;
  quantity: number;
  after: number;
  reason: SupplierReturnReason;
  /** Se devuelve todo lo que hay: conviene confirmarlo. */
  emptiesStock: boolean;
}

/** Lo que se va a registrar: «producto: stock → quedará», con el motivo de cada uno. */
export function reviewReturnLines(lines: readonly ReturnLineDraft[], generalReason: SupplierReturnReason): ReturnReviewLine[] {
  return lines.map(line => {
    const quantity = Number(line.quantity) || 0;
    const after = line.product.stock - quantity;
    return {
      productId: line.product.id,
      name: line.product.name,
      detail: [line.product.brand, line.product.presentation].filter(Boolean).join(' · '),
      stock: line.product.stock,
      quantity,
      after,
      reason: line.reason || generalReason,
      emptiesStock: after === 0,
    };
  });
}

/** Proveedores ya usados en devoluciones, el más frecuente primero (sin repetir mayúsculas/espacios). */
export function supplierSuggestions(names: readonly (string | null | undefined)[]): string[] {
  const byKey = new Map<string, { name: string; uses: number }>();
  for (const raw of names) {
    const name = raw?.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    const key = name.toLocaleLowerCase('es');
    const entry = byKey.get(key);
    if (entry) entry.uses += 1;
    else byKey.set(key, { name, uses: 1 });
  }
  return [...byKey.values()].sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name, 'es')).map(e => e.name);
}

const dateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Atajo «últimos N días» (hoy incluido) como fechas YYYY-MM-DD. */
export function lastDaysRange(days: number, today: Date = new Date()): { from: string; to: string } {
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1));
  return { from: dateKey(from), to: dateKey(today) };
}

/** ¿El error es que la respuesta no llegó (corte de señal), no un rechazo del servidor? */
export function isLostResponse(err: unknown): boolean {
  const e = err as { isAxiosError?: boolean; response?: unknown; code?: string } | null;
  return Boolean(e && e.isAxiosError && !e.response && e.code !== 'ERR_CANCELED');
}
