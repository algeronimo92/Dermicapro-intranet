/**
 * Reglas puras de la pantalla de conteo y de los avisos de conteo (Conteos,
 * campana). Sin React ni llamadas a la API, para poder probarlas solas.
 * Sólo `import type`: el cliente HTTP usa import.meta y no carga en las pruebas.
 */
import type { StockLossReason } from '../../services/inventory.service';

/** La casilla «Contado» acepta hasta 6 dígitos, igual que el servidor (≤ 999 999). */
export const MAX_COUNT_DIGITS = 6;
export const MAX_LOSS_NOTE = 200;

/** Lo que se escribe en «Contado»: sólo dígitos y como mucho 6. */
export const sanitizeCount = (value: string): string => value.replace(/\D/g, '').slice(0, MAX_COUNT_DIGITS);

// ----- Guardado automático: qué hacer si falla -----

export type DraftSaveFailure =
  /** Sin respuesta o el servidor falló: se reintenta solo. */
  | { kind: 'offline' }
  /** Demasiadas peticiones: se reintenta cuando el servidor dice. */
  | { kind: 'rate'; retryInMs: number }
  /** El servidor rechazó el avance: reintentar no lo arregla. */
  | { kind: 'rejected'; message: string };

interface HttpErrorLike {
  isAxiosError?: boolean;
  response?: { status?: number; data?: { error?: unknown }; headers?: Record<string, unknown> };
}

const header = (headers: Record<string, unknown> | undefined, name: string): string | undefined => {
  if (!headers) return undefined;
  const value = headers[name] ?? headers[name.toLowerCase()];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
};

/**
 * Antes todo fallo mostraba «Sin conexión» y se reintentaba sin fin, también
 * cuando el servidor había rechazado el avance (una casilla con más dígitos de
 * los permitidos): la persona creía que era la señal y seguía contando sin que
 * nada se guardara.
 */
export function classifyDraftSaveError(err: unknown, fallbackRetryMs: number): DraftSaveFailure {
  const e = (err ?? {}) as HttpErrorLike;
  const status = e.response?.status;
  if (!status || status >= 500) return { kind: 'offline' };
  // La sesión se renueva sola (o lleva al login); mientras, se reintenta.
  if (status === 401) return { kind: 'offline' };
  if (status === 429) {
    const after = Number(header(e.response?.headers, 'Retry-After') ?? header(e.response?.headers, 'RateLimit-Reset'));
    return { kind: 'rate', retryInMs: Number.isFinite(after) && after > 0 ? Math.min(after, 15 * 60) * 1000 : fallbackRetryMs };
  }
  const message = typeof e.response?.data?.error === 'string' ? e.response.data.error : 'El servidor no aceptó el avance.';
  return { kind: 'rejected', message };
}

/** ¿El error de un envío no trae respuesta del servidor? Entonces no se sabe si se guardó. */
export const isLostResponse = (err: unknown): boolean => {
  const e = (err ?? {}) as HttpErrorLike;
  return Boolean(e.isAxiosError) && !e.response;
};

// ----- Baja con motivo (opcional, en «Revisar y guardar») -----

export interface LossDraft {
  quantity: string;
  reason: StockLossReason | '';
  note: string;
}

export const emptyLoss = (shortage: number): LossDraft => ({ quantity: shortage === 1 ? '1' : '', reason: '', note: '' });

/** Mismas reglas que el servidor (y que los CHECK de la base). null si está bien. */
export function validateLoss(loss: LossDraft, shortage: number): string | null {
  const quantity = Number(loss.quantity);
  if (loss.quantity === '' || !Number.isInteger(quantity) || quantity < 1) return 'Indica cuántas unidades fueron baja.';
  if (quantity > shortage) return `No pueden ser más que el faltante (${shortage}).`;
  if (!loss.reason) return 'Elige el motivo.';
  if (loss.note.trim().length > MAX_LOSS_NOTE) return `La nota admite hasta ${MAX_LOSS_NOTE} caracteres.`;
  if (loss.reason === 'other' && !loss.note.trim()) return 'Con «Otro», escribe qué pasó.';
  return null;
}

/** La baja anotada, ajustada a un faltante que cambió (o descartada si ya no hay faltante). */
export function fitLossToShortage(loss: LossDraft, shortage: number): LossDraft | null {
  if (shortage <= 0) return null;
  const quantity = Number(loss.quantity);
  if (loss.quantity !== '' && Number.isInteger(quantity) && quantity > shortage) return { ...loss, quantity: String(shortage) };
  return loss;
}

/**
 * Baja que conviene mirar dos veces antes de guardar: al menos 3 unidades y la
 * mitad o más de lo que había. Es la parte de la regla del servidor
 * (isUnusualDrop) que no necesita el ritmo de consumo; un error de tipeo hacia
 * abajo no se puede corregir después.
 */
export function looksUnusual(expected: number, counted: number, lossQuantity = 0): boolean {
  const drop = expected - counted - lossQuantity;
  return drop >= 3 && drop * 2 >= expected;
}

// ----- Estado del conteo y textos -----

/** Qué hacer desde la franja fija de avance (en celular el pie queda al final de la lista). */
export type ProgressAction = { kind: 'review' | 'pending'; label: string } | { kind: 'save'; label: string } | null;

export function progressAction(state: { toFix: number; pending: number; counted: number; canSave: boolean }): ProgressAction {
  if (state.toFix > 0) return { kind: 'review', label: state.toFix === 1 ? 'Ver el que hay que corregir' : `Ver los ${state.toFix} por corregir` };
  if (state.canSave) return { kind: 'save', label: 'Revisar y guardar' };
  if (state.counted > 0 && state.pending > 0) return { kind: 'pending', label: state.pending === 1 ? 'Ver el que falta' : `Ver los ${state.pending} que faltan` };
  return null;
}

/** Por qué «Revisar y guardar» está apagado, como texto visible (el title no se ve en el celular). */
export function saveBlockedReason(state: { total: number; pending: number; toFix: number }): string | null {
  if (state.total === 0) return 'No hay productos activos que contar.';
  if (state.toFix > 0) return state.toFix === 1 ? 'Hay 1 producto por corregir.' : `Hay ${state.toFix} productos por corregir.`;
  if (state.pending > 0) return state.pending === 1 ? 'Falta contar 1 producto.' : `Faltan contar ${state.pending} productos.`;
  return null;
}

const localDayNumber = (date: Date) => Math.floor((date.getTime() - date.getTimezoneOffset() * 60_000) / 86_400_000);

/** «hoy», «ayer» o «hace N días», por días de calendario (no por horas). */
export function daysAgoText(value: string | Date, now: Date = new Date()): string {
  const days = localDayNumber(now) - localDayNumber(new Date(value));
  if (days <= 0) return 'hoy';
  if (days === 1) return 'ayer';
  return `hace ${days} días`;
}

/** «Último conteo: hace 3 días, por Ana Ruiz» (cuando el de hoy está pendiente). */
export function lastCountText(lastAt: string | Date | null, lastBy: string | null, now: Date = new Date()): string {
  if (!lastAt) return 'Todavía no hay conteos registrados.';
  return `Último conteo: ${daysAgoText(lastAt, now)}${lastBy ? `, por ${lastBy}` : ''}.`;
}

/** Filas contadas cuyo stock del sistema ya no es el que se veía al contarlas. */
export function staleEntries(
  entries: Record<string, { expected: number }>,
  freshStock: Map<string, number>,
): string[] {
  return Object.entries(entries)
    .filter(([id, entry]) => freshStock.has(id) && freshStock.get(id) !== entry.expected)
    .map(([id]) => id);
}

/** Tipo de rechazo al guardar el conteo, según lo que manda el servidor. */
export type CountSaveProblem = 'conflicts' | 'list-changed' | 'unknown-outcome' | 'other';

export function countSaveProblem(err: unknown): CountSaveProblem {
  if (isLostResponse(err)) return 'unknown-outcome';
  const data = ((err ?? {}) as HttpErrorLike).response?.data as Record<string, unknown> | undefined;
  if (Array.isArray(data?.conflicts) && data.conflicts.length > 0) return 'conflicts';
  if (data?.duplicate || Array.isArray(data?.missing)) return 'list-changed';
  const status = ((err ?? {}) as HttpErrorLike).response?.status;
  return status && status >= 500 ? 'unknown-outcome' : 'other';
}
