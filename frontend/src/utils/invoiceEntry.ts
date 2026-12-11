import type { ExtractedInvoice, ExtractedInvoiceFields } from '../services/invoices.service';

/**
 * Reglas del formulario de comprobante que no dependen de la pantalla:
 * combinar una lectura con IA con lo que la persona ya escribió, los textos
 * de resumen y los mensajes de error de leer y de guardar.
 */

export type FieldValues = Record<string, string>;

/** Campos del formulario que la lectura con IA puede llenar. */
export const READ_FIELD_NAMES = [
  'documentType', 'series', 'number', 'issuerRuc', 'issuerName', 'issueDate', 'issueTime',
  'taxableSubtotal', 'discount', 'tax', 'total', 'currency', 'paymentCondition',
] as const satisfies readonly (keyof ExtractedInvoiceFields)[];

const AMOUNT_FIELDS = new Set(['taxableSubtotal', 'discount', 'tax', 'total']);

/** Forma en que se guarda y se compara cada campo (lo mismo que hace el servidor). */
export function normalizeFieldValue(name: string, value: string | null | undefined): string {
  const text = (value ?? '').trim();
  if (name === 'series') return text.replace(/\s+/g, '').toUpperCase();
  if (name === 'number' || name === 'issuerRuc') return text.replace(/\s+/g, '');
  if (name === 'issueDate') return text.slice(0, 10);
  if (name === 'issueTime') return text.slice(0, 5);
  return text;
}

/** «120.5» y «120.50» son el mismo importe; «f001» y «F001», la misma serie. */
export function sameFieldValue(name: string, a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizeFieldValue(name, a);
  const right = normalizeFieldValue(name, b);
  if (left === right) return true;
  if (AMOUNT_FIELDS.has(name) && left !== '' && right !== '') {
    const x = Number(left);
    const y = Number(right);
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.005;
  }
  return false;
}

/** Campos que la persona cambió a mano desde que se llenaron por última vez. */
export function editedFields(current: FieldValues, baseline: FieldValues): string[] {
  return Object.keys(current).filter(name => !sameFieldValue(name, current[name], baseline[name]));
}

export interface ReadChange {
  name: string;
  /** Lo que hay ahora en el formulario. */
  mine: string;
  /** Lo que trajo la lectura. */
  read: string;
  /** La persona lo había cambiado a mano y lo leído es distinto: preguntar antes de reemplazarlo. */
  conflict: boolean;
}

export interface ReadPlan {
  changes: ReadChange[];
  /** Campos donde lo leído ya coincide con lo que hay. */
  unchanged: string[];
}

/**
 * Qué haría la lectura con el formulario. Lo leído llena los campos; donde la
 * IA no trajo dato se conserva lo que había (también Moneda y Condición de
 * pago). Un valor de una lista que no está entre sus opciones se ignora.
 */
export function planReadMerge(
  current: FieldValues,
  baseline: FieldValues,
  read: ExtractedInvoiceFields,
  options: Record<string, readonly string[]> = {},
): ReadPlan {
  const changes: ReadChange[] = [];
  const unchanged: string[] = [];
  for (const name of READ_FIELD_NAMES) {
    const value = normalizeFieldValue(name, read[name]);
    if (!value) continue;
    if (options[name] && !options[name].includes(value)) continue;
    const mine = current[name] ?? '';
    if (sameFieldValue(name, mine, value)) {
      unchanged.push(name);
      continue;
    }
    const edited = !sameFieldValue(name, mine, baseline[name]);
    changes.push({ name, mine, read: value, conflict: edited && mine.trim() !== '' });
  }
  return { changes, unchanged };
}

export const readConflicts = (plan: ReadPlan) => plan.changes.filter(change => change.conflict);

/**
 * Aplica el plan. Con `keepMine`, los campos en conflicto conservan lo que
 * escribió la persona (y siguen contando como cambiados a mano en la próxima
 * lectura). Devuelve también qué campos quedaron con lo leído, para marcarlos.
 */
export function applyReadMerge(plan: ReadPlan, current: FieldValues, baseline: FieldValues, keepMine: boolean) {
  const values = { ...current };
  const nextBaseline = { ...baseline };
  const readMarked: string[] = [];
  for (const name of plan.unchanged) {
    nextBaseline[name] = values[name];
    readMarked.push(name);
  }
  for (const change of plan.changes) {
    if (change.conflict && keepMine) continue;
    values[change.name] = change.read;
    nextBaseline[change.name] = change.read;
    readMarked.push(change.name);
  }
  return { values, baseline: nextBaseline, readMarked };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** «Se leyeron 2 archivos · 14 líneas · 1 línea no se pudo leer». */
export function readSummary(result: Pick<ExtractedInvoice, 'readFiles' | 'items' | 'itemsDiscarded'>, sentFiles: number): string {
  const files = result.readFiles || sentFiles;
  const parts = [
    files === 1 ? 'Se leyó 1 archivo' : `Se leyeron ${files} archivos`,
    result.items.length ? plural(result.items.length, 'línea', 'líneas') : 'ninguna línea de producto',
  ];
  if (result.itemsDiscarded > 0) {
    parts.push(result.itemsDiscarded === 1 ? '1 línea no se pudo leer' : `${result.itemsDiscarded} líneas no se pudieron leer`);
  }
  return parts.join(' · ');
}

/** «F001-45871»; vacío si la factura no tiene serie ni número (las antiguas). */
export function formatDocumentNumber(series?: string | null, number?: string | null): string {
  if (series && number) return `${series}-${number}`;
  return series || number || '';
}

/** Serie y número van juntos o ninguno (el servidor exige lo mismo). */
export function seriesNumberError(series: string, number: string): string | null {
  const s = normalizeFieldValue('series', series);
  const n = normalizeFieldValue('number', number);
  if (!s && !n) return null;
  if (!s || !n) return 'Escribe la serie y el número juntos (ej. F001 y 45871), o deja los dos vacíos.';
  if (!/^[A-Z0-9]{1,4}$/.test(s)) return 'La serie tiene hasta 4 letras o números (ej. F001, B001, E001).';
  if (!/^\d{1,10}$/.test(n)) return 'El número del comprobante lleva solo dígitos (hasta 10).';
  return null;
}

interface ErrorBody {
  error?: unknown;
  message?: unknown;
  existingId?: unknown;
}

interface HttpLikeError {
  isAxiosError?: boolean;
  code?: string;
  response?: { status: number; data?: unknown; headers?: Record<string, unknown> };
}

// Sin importar axios: las pruebas corren sin red y este archivo no la necesita.
const asHttpError = (error: unknown): HttpLikeError | null =>
  typeof error === 'object' && error !== null && (error as HttpLikeError).isAxiosError ? (error as HttpLikeError) : null;

const bodyOf = (error: HttpLikeError): ErrorBody =>
  typeof error.response?.data === 'object' && error.response.data !== null ? (error.response.data as ErrorBody) : {};

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '');

const TIMEOUT_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT']);

function retryAfterText(error: HttpLikeError): string {
  const raw = error.response?.headers?.['retry-after'];
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? 'Puedes volver a intentar en un minuto.' : `Puedes volver a intentar en ${minutes} minutos.`;
}

function joinSentences(...parts: string[]): string {
  const unique = parts.filter((part, index) => part && parts.indexOf(part) === index);
  return unique.map(part => (/[.!?…]$/.test(part) ? part : `${part}.`)).join(' ');
}

/** Mensaje de un fallo al leer con IA: el del servidor siempre que lo haya. */
export function readErrorMessage(error: unknown, fallback = 'No se pudo leer el comprobante. Llena los datos a mano.'): string {
  const http = asHttpError(error);
  if (!http) return fallback;
  if (!http.response) {
    if (http.code && TIMEOUT_CODES.has(http.code)) {
      return 'La lectura tardó demasiado y se canceló. Llena los datos a mano o vuelve a intentar con menos fotos.';
    }
    return 'No se pudo conectar con el servidor. Revisa tu conexión y vuelve a intentar.';
  }
  const body = bodyOf(http);
  if (http.response.status === 429) {
    return joinSentences(
      text(body.error) || 'Llegaste al límite de lecturas con IA por ahora',
      text(body.message),
      retryAfterText(http),
    );
  }
  if (http.response.status === 413) {
    return 'Los archivos pesan demasiado para leerlos juntos. Quita alguna foto o tómalas más cerca.';
  }
  return text(body.error) || fallback;
}

export interface SaveErrorInfo {
  message: string;
  /** Falló el almacenamiento de adjuntos (503 sin MinIO, 502 caído): se puede guardar sin la foto. */
  storage: boolean;
  /** El comprobante ya estaba registrado (409 del índice de serie y número). */
  existingId?: string;
}

export function saveErrorInfo(error: unknown, fallback = 'No se pudo guardar el comprobante'): SaveErrorInfo {
  const http = asHttpError(error);
  if (!http) return { message: fallback, storage: false };
  if (!http.response) {
    return { message: 'No se pudo conectar con el servidor. Tus datos siguen aquí: vuelve a intentar.', storage: false };
  }
  const body = bodyOf(http);
  const { status } = http.response;
  if (status === 429) {
    return { message: joinSentences(text(body.error) || 'Llegaste al límite por ahora', text(body.message), retryAfterText(http)), storage: false };
  }
  if (status === 502 || status === 503) {
    return { message: 'No se pudo guardar la foto del comprobante. Tus datos siguen aquí.', storage: true };
  }
  const existingId = status === 409 ? text(body.existingId) || undefined : undefined;
  return { message: text(body.error) || fallback, storage: false, existingId };
}

/** Clave de un archivo adjunto, para saber si cambió la lista después de leer. */
export const fileKey = (file: Pick<File, 'name' | 'size' | 'lastModified'>) => `${file.name}:${file.size}:${file.lastModified}`;
