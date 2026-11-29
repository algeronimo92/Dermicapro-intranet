/**
 * Borrador de la compra en curso, guardado en este navegador y por persona.
 *
 * Una compra larga (la carga inicial llega a 200 líneas) se perdía al recargar
 * la pestaña, al cerrarse la sesión por inactividad o al tocar Atrás en el
 * celular. El borrador se guarda en cada cambio y la pantalla ofrece
 * retomarlo. Va con clave por usuario porque los equipos se comparten.
 *
 * El almacenamiento del navegador puede no existir o fallar (modo privado,
 * datos bloqueados, cuota llena): todo acceso va en try/catch y, si falla, la
 * pantalla funciona igual, sólo que sin borrador. Lo leído se valida campo por
 * campo: un borrador viejo o dañado se descarta en vez de romper la pantalla.
 */
import type { InvoiceSummary } from '../../services/inventory.service';
import type { ReadItem } from './purchaseLines';

const VERSION = 1;
const PREFIX = 'dermicapro.purchaseDraft';

export interface PurchaseDraftLine {
  productId: string;
  quantity: string;
  /** Descripción de la factura de la que salió (para verla junto al producto). */
  fromInvoice?: string;
}

export interface PurchaseDraft {
  savedAt: string;
  /** El mismo identificador de registro: si la compra se guardó y la respuesta se perdió, el reintento la recupera. */
  clientRequestId: string;
  purchaseDate: string;
  note: string;
  invoice: InvoiceSummary | null;
  lines: PurchaseDraftLine[];
  readItems: ReadItem[];
  /** Cuántas líneas trajo la lectura de la factura (para «N de M agregadas»). */
  readTotal: number;
  /** Cuántas de esas líneas ya pasaron a la compra. */
  readAdded: number;
  /** Lo que la persona eligió para cada línea leída: se manda al registrar para recordarlo. */
  aliases: { description: string; productId: string }[];
}

export const purchaseDraftKey = (userId: string) => `${PREFIX}.v${VERSION}.${userId}`;

const isString = (v: unknown): v is string => typeof v === 'string';

/** Hoy en la zona del navegador, 'YYYY-MM-DD' (como todayKey del servicio). */
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseInvoice(v: unknown): InvoiceSummary | null {
  if (!isObject(v)) return null;
  const { id, documentType, issuerRuc, issuerName, issueDate, currency, total } = v;
  if (![id, documentType, issuerRuc, issuerName, issueDate, currency].every(isString)) return null;
  return {
    id: id as string,
    documentType: documentType as string,
    issuerRuc: issuerRuc as string,
    issuerName: issuerName as string,
    issueDate: issueDate as string,
    currency: currency as string,
    total: String(total ?? '0'),
  };
}

function parseLine(v: unknown): PurchaseDraftLine | null {
  if (!isObject(v) || !isString(v.productId) || !v.productId) return null;
  const quantity = isString(v.quantity) ? v.quantity.replace(/\D/g, '').slice(0, 6) : '';
  return { productId: v.productId, quantity, ...(isString(v.fromInvoice) && { fromInvoice: v.fromInvoice }) };
}

const SOURCES = new Set(['alias', 'match', 'chosen', 'none']);

function parseReadItem(v: unknown): ReadItem | null {
  if (!isObject(v) || !isString(v.key) || !isString(v.description)) return null;
  if (typeof v.quantity !== 'number' || !Number.isFinite(v.quantity)) return null;
  const source = isString(v.source) && SOURCES.has(v.source) ? (v.source as ReadItem['source']) : 'none';
  const productId = isString(v.productId) ? v.productId : '';
  return {
    key: v.key,
    description: v.description,
    quantity: v.quantity,
    unit: isString(v.unit) ? v.unit : null,
    code: isString(v.code) ? v.code : null,
    unitsPerPackage: typeof v.unitsPerPackage === 'number' && Number.isInteger(v.unitsPerPackage) ? v.unitsPerPackage : null,
    productId,
    source: productId ? source : 'none',
    presentationWarning: v.presentationWarning === true,
    quantityText: isString(v.quantityText) ? v.quantityText.replace(/\D/g, '').slice(0, 6) : '',
    packChoice: v.packChoice === 'package' || v.packChoice === 'unit' ? v.packChoice : null,
  };
}

/** Valida lo guardado; null si no es un borrador utilizable. */
export function parsePurchaseDraft(raw: unknown): PurchaseDraft | null {
  if (!isObject(raw) || raw.version !== VERSION) return null;
  if (!isString(raw.clientRequestId) || raw.clientRequestId.length < 8 || raw.clientRequestId.length > 64) return null;
  // Una fecha a medio escribir (o borrada) no debe tirar todo el avance: se
  // retoma con la de hoy y la persona la corrige.
  const purchaseDate = isString(raw.purchaseDate) && /^\d{4}-\d{2}-\d{2}$/.test(raw.purchaseDate) ? raw.purchaseDate : localToday();
  const savedAt = isString(raw.savedAt) && !Number.isNaN(new Date(raw.savedAt).getTime()) ? raw.savedAt : new Date().toISOString();
  const list = <T,>(v: unknown, parse: (x: unknown) => T | null): T[] =>
    Array.isArray(v) ? v.map(parse).filter((x): x is T => x !== null) : [];
  const aliases = list(raw.aliases, a => (isObject(a) && isString(a.description) && isString(a.productId)
    ? { description: a.description, productId: a.productId } : null));
  const readItems = list(raw.readItems, parseReadItem);
  const readTotal = typeof raw.readTotal === 'number' && Number.isInteger(raw.readTotal) && raw.readTotal >= readItems.length
    ? raw.readTotal : readItems.length;
  return {
    savedAt,
    clientRequestId: raw.clientRequestId,
    purchaseDate,
    note: isString(raw.note) ? raw.note.slice(0, 300) : '',
    invoice: parseInvoice(raw.invoice),
    lines: list(raw.lines, parseLine),
    readItems,
    readTotal,
    readAdded: typeof raw.readAdded === 'number' && Number.isInteger(raw.readAdded) && raw.readAdded >= 0 && raw.readAdded <= readTotal - readItems.length
      ? raw.readAdded : 0,
    aliases,
  };
}

/** ¿Hay algo que valga la pena retomar? Una fecha sola no cuenta. */
export const draftHasContent = (draft: Pick<PurchaseDraft, 'lines' | 'readItems' | 'invoice' | 'note'>) =>
  draft.lines.length > 0 || draft.readItems.length > 0 || draft.invoice !== null || draft.note.trim() !== '';

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadPurchaseDraft(userId: string): PurchaseDraft | null {
  try {
    const raw = storage()?.getItem(purchaseDraftKey(userId));
    if (!raw) return null;
    const draft = parsePurchaseDraft(JSON.parse(raw));
    return draft && draftHasContent(draft) ? draft : null;
  } catch {
    return null;
  }
}

/** Guarda el borrador (o lo borra si ya no tiene nada). Devuelve si se pudo guardar. */
export function savePurchaseDraft(userId: string, draft: Omit<PurchaseDraft, 'savedAt'>): boolean {
  try {
    const store = storage();
    if (!store) return false;
    if (!draftHasContent(draft)) {
      store.removeItem(purchaseDraftKey(userId));
      return true;
    }
    store.setItem(purchaseDraftKey(userId), JSON.stringify({ version: VERSION, savedAt: new Date().toISOString(), ...draft }));
    return true;
  } catch {
    return false;
  }
}

export function clearPurchaseDraft(userId: string): void {
  try {
    storage()?.removeItem(purchaseDraftKey(userId));
  } catch {
    // Sin almacenamiento no hay borrador que borrar.
  }
}
