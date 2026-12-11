/**
 * Borrador de la venta en curso, guardado en este navegador y por persona
 * (los equipos se comparten), como el de Registrar compra.
 *
 * Sirve si se recarga la pestaña, se cierra la sesión por inactividad o se
 * toca Atrás en el celular a mitad de una venta. El almacenamiento puede no
 * existir o fallar (modo privado, cuota llena): todo va en try/catch y la
 * pantalla funciona igual, sin borrador. Lo leído se valida campo por campo.
 */
import type { SalePatient } from '../../services/productSales.service';
import { MAX_CUSTOMER_NAME, MAX_SALE_NOTE, MAX_SALE_PAYMENTS, SALE_PAYMENT_METHODS, type SalePaymentMethod } from '../../utils/productSaleRules';
import { sanitizeAmountText } from '../../utils/productSaleMath';

const VERSION = 1;
const PREFIX = 'dermicapro.productSaleDraft';

export type CustomerMode = 'none' | 'patient' | 'name';

export interface SaleDraftLine {
  productId: string;
  quantity: number;
}

export interface SaleDraftPayment {
  method: SalePaymentMethod;
  amount: string;
}

export interface SaleDraft {
  savedAt: string;
  /** El mismo identificador: si la venta se guardó y la respuesta se perdió, el reintento la recupera. */
  clientRequestId: string;
  lines: SaleDraftLine[];
  payments: SaleDraftPayment[];
  customerMode: CustomerMode;
  patient: SalePatient | null;
  customerName: string;
  note: string;
  sellerId: string;
}

export const saleDraftKey = (userId: string) => `${PREFIX}.v${VERSION}.${userId}`;

const isString = (v: unknown): v is string => typeof v === 'string';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const METHODS = new Set<string>(SALE_PAYMENT_METHODS);

function parseLine(v: unknown): SaleDraftLine | null {
  if (!isObject(v) || !isString(v.productId) || !v.productId) return null;
  const quantity = typeof v.quantity === 'number' && Number.isInteger(v.quantity) && v.quantity > 0 ? v.quantity : 1;
  return { productId: v.productId, quantity };
}

function parsePayment(v: unknown): SaleDraftPayment | null {
  if (!isObject(v) || !isString(v.method) || !METHODS.has(v.method)) return null;
  return { method: v.method as SalePaymentMethod, amount: isString(v.amount) ? sanitizeAmountText(v.amount) : '' };
}

function parsePatient(v: unknown): SalePatient | null {
  if (!isObject(v)) return null;
  const { id, firstName, lastName, dni } = v;
  if (![id, firstName, lastName].every(isString) || !id) return null;
  return { id: id as string, firstName: firstName as string, lastName: lastName as string, dni: isString(dni) ? dni : '' };
}

/** Valida lo guardado; null si no es un borrador utilizable. */
export function parseSaleDraft(raw: unknown): SaleDraft | null {
  if (!isObject(raw) || raw.version !== VERSION) return null;
  if (!isString(raw.clientRequestId) || !/^[A-Za-z0-9_-]{8,64}$/.test(raw.clientRequestId)) return null;
  const list = <T,>(v: unknown, parse: (x: unknown) => T | null): T[] =>
    Array.isArray(v) ? v.map(parse).filter((x): x is T => x !== null) : [];
  const parsedLines = list(raw.lines, parseLine);
  const lines = parsedLines.filter((l, i) => parsedLines.findIndex(o => o.productId === l.productId) === i);
  const patient = parsePatient(raw.patient);
  const mode = raw.customerMode === 'patient' || raw.customerMode === 'name' ? raw.customerMode : 'none';
  return {
    savedAt: isString(raw.savedAt) && !Number.isNaN(new Date(raw.savedAt).getTime()) ? raw.savedAt : new Date().toISOString(),
    clientRequestId: raw.clientRequestId,
    lines,
    payments: list(raw.payments, parsePayment).slice(0, MAX_SALE_PAYMENTS),
    customerMode: mode === 'patient' && !patient ? 'none' : mode,
    patient,
    customerName: isString(raw.customerName) ? raw.customerName.slice(0, MAX_CUSTOMER_NAME) : '',
    note: isString(raw.note) ? raw.note.slice(0, MAX_SALE_NOTE) : '',
    sellerId: isString(raw.sellerId) ? raw.sellerId : '',
  };
}

/** ¿Hay algo que valga la pena retomar? Los pagos solos (sin productos) no cuentan. */
export const saleDraftHasContent = (draft: Pick<SaleDraft, 'lines'>) => draft.lines.length > 0;

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadSaleDraft(userId: string): SaleDraft | null {
  try {
    const raw = storage()?.getItem(saleDraftKey(userId));
    if (!raw) return null;
    const draft = parseSaleDraft(JSON.parse(raw));
    return draft && saleDraftHasContent(draft) ? draft : null;
  } catch {
    return null;
  }
}

/** Guarda el borrador (o lo borra si ya no tiene productos). Devuelve si se pudo. */
export function saveSaleDraft(userId: string, draft: Omit<SaleDraft, 'savedAt'>): boolean {
  try {
    const store = storage();
    if (!store) return false;
    if (!saleDraftHasContent(draft)) {
      store.removeItem(saleDraftKey(userId));
      return true;
    }
    store.setItem(saleDraftKey(userId), JSON.stringify({ version: VERSION, savedAt: new Date().toISOString(), ...draft }));
    return true;
  } catch {
    return false;
  }
}

export function clearSaleDraft(userId: string): void {
  try {
    storage()?.removeItem(saleDraftKey(userId));
  } catch {
    // Sin almacenamiento no hay borrador que borrar.
  }
}
