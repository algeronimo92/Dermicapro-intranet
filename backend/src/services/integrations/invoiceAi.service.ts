import prisma from '../../config/database';
import { dbRoleContext } from '../../config/dbRoleContext';
import { AppError } from '../../middlewares/errorHandler';
import { decryptSecret, encryptSecret, SecretCipherError } from '../../utils/secretCipher';
import { DEFAULT_GEMINI_MODEL, GEMINI_MODEL_RE } from './gemini.client';

/**
 * Integración "Lectura de facturas con IA": la clave de Gemini con la que el
 * sistema lee la foto o el PDF de la factura de una compra de inventario y
 * llena sus datos. La configura el admin en Configuración -> Integraciones.
 *
 * La tabla no tiene GRANTs para los roles app_*: quien registra facturas usa
 * la lectura sin poder ver la clave. Por eso las lecturas de la tabla corren
 * siempre como dueño de la base, aunque la petición sea de otro rol.
 */

const KEY = 'invoice_ai';
const PROVIDER = 'gemini';
const SECRET_FIELD = 'integration_settings.invoice_ai.api_key';
const MIN_KEY_LENGTH = 20;
const MAX_KEY_LENGTH = 200;
const MAX_ERROR_MESSAGE = 500;

export const KEY_UNREADABLE_MESSAGE = 'No se pudo leer la clave de Gemini guardada (cambió la clave de cifrado del servidor): vuelve a escribirla.';

export interface InvoiceAiStatus {
  provider: typeof PROVIDER;
  /** Hay una clave guardada. */
  configured: boolean;
  enabled: boolean;
  model: string;
  /** Últimos 4 caracteres, para reconocer cuál es. La clave nunca vuelve al navegador. */
  keyHint: string | null;
  updatedAt: Date | null;
  /** Último fallo al leer una factura (o la clave guardada que ya no se puede descifrar). */
  lastErrorAt: Date | null;
  lastErrorMessage: string | null;
  /** Última lectura en la que Gemini respondió bien. */
  lastSuccessAt: Date | null;
}

/** La clave guardada ya no se puede descifrar (cambió SETTINGS_ENCRYPTION_KEY o JWT_SECRET). */
export class StoredKeyUnreadableError extends AppError {
  constructor() {
    super(KEY_UNREADABLE_MESSAGE, 503);
  }
}

// Las consultas de Prisma son perezosas: salen recién al esperarlas. Por eso se
// esperan DENTRO del contexto; devolver la promesa sin esperar la ejecutaría
// fuera, con el rol de quien hizo la petición (y PostgreSQL la rechazaría).
const asOwner = <T>(query: () => PromiseLike<T>): Promise<T> =>
  dbRoleContext.run({ dbRole: null }, async () => await query());
const getRow = () => asOwner(() => prisma.integrationSetting.findUnique({ where: { key: KEY } }));

function decryptKey(stored: string): string {
  try {
    return decryptSecret(SECRET_FIELD, stored);
  } catch (error) {
    if (error instanceof SecretCipherError) throw new StoredKeyUnreadableError();
    throw error;
  }
}

function keyReadable(stored: string): string | null {
  try {
    return decryptKey(stored);
  } catch {
    return null;
  }
}

export function parseApiKey(value: unknown): string {
  if (typeof value !== 'string') throw new AppError('Escribe la clave de API de Gemini', 400);
  const apiKey = value.trim();
  if (apiKey.length < MIN_KEY_LENGTH || apiKey.length > MAX_KEY_LENGTH || /\s/.test(apiKey)) {
    throw new AppError('La clave de API de Gemini no tiene un formato válido', 400);
  }
  return apiKey;
}

export function parseModel(value: unknown): string {
  if (typeof value !== 'string' || !GEMINI_MODEL_RE.test(value) || !value.startsWith('gemini-')) {
    throw new AppError('Elige un modelo de Gemini válido', 400);
  }
  return value;
}

export async function readInvoiceAiStatus(): Promise<InvoiceAiStatus> {
  const row = await getRow();
  const key = row ? keyReadable(row.apiKeyEnc) : null;
  // Una clave que no se puede descifrar no es un fallo guardado sino un estado
  // actual: se muestra como el último fallo para que el admin sepa qué hacer.
  const unreadable = !!row && key === null;
  return {
    provider: PROVIDER,
    configured: !!row,
    enabled: row?.enabled ?? false,
    model: row?.model ?? DEFAULT_GEMINI_MODEL,
    keyHint: key ? key.slice(-4) : null,
    updatedAt: row?.updatedAt ?? null,
    lastErrorAt: unreadable ? (row.lastErrorAt ?? new Date()) : (row?.lastErrorAt ?? null),
    lastErrorMessage: unreadable ? KEY_UNREADABLE_MESSAGE : (row?.lastErrorMessage ?? null),
    lastSuccessAt: row?.lastSuccessAt ?? null,
  };
}

/** Guarda la integración. Sin `apiKey` conserva la clave ya guardada (cambiar modelo o pausar). */
export async function saveInvoiceAi(input: { apiKey?: string; model: string; enabled: boolean }, userId: string): Promise<InvoiceAiStatus> {
  const existing = await getRow();
  if (!input.apiKey && !existing) throw new AppError('Escribe la clave de API de Gemini', 400);
  if (!input.apiKey && existing) decryptKey(existing.apiKeyEnc); // 503 si hay que reescribirla
  const apiKeyEnc = input.apiKey ? encryptSecret(SECRET_FIELD, input.apiKey) : existing!.apiKeyEnc;
  // Guardar es la respuesta del admin a un fallo: el aviso anterior deja de aplicar.
  const fields = { apiKeyEnc, model: input.model, enabled: input.enabled, updatedById: userId, lastErrorAt: null, lastErrorMessage: null };
  await asOwner(() => prisma.integrationSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, provider: PROVIDER, ...fields },
    update: fields,
  }));
  return readInvoiceAiStatus();
}

export async function clearInvoiceAi(): Promise<void> {
  await asOwner(() => prisma.integrationSetting.deleteMany({ where: { key: KEY } }));
}

/** La clave guardada, para probarla o listar modelos desde Configuración. */
export async function storedApiKey(): Promise<string | null> {
  const row = await getRow();
  return row ? decryptKey(row.apiKeyEnc) : null;
}

/** Modelo guardado; null si no hay integración. */
export async function storedModel(): Promise<string | null> {
  return (await getRow())?.model ?? null;
}

/**
 * ¿Se puede leer facturas con IA ahora mismo? Hay clave, está activa y se
 * puede descifrar: si no, el botón sólo fallaría a todos con el mismo error.
 */
export async function invoiceAiAvailable(): Promise<boolean> {
  const row = await getRow();
  return !!row?.enabled && keyReadable(row.apiKeyEnc) !== null;
}

/**
 * Clave y modelo para leer una factura; null si la integración no está activa
 * (o, con `ignoreEnabled`, si no hay clave: la prueba del admin funciona aunque
 * esté en pausa). StoredKeyUnreadableError si la clave ya no se puede descifrar.
 */
export async function getInvoiceAiConfig(options: { ignoreEnabled?: boolean } = {}): Promise<{ apiKey: string; model: string } | null> {
  const row = await getRow();
  if (!row || (!row.enabled && !options.ignoreEnabled)) return null;
  return { apiKey: decryptKey(row.apiKeyEnc), model: row.model };
}

/*
 * Rastro de la última lectura para Configuración -> Integraciones. Se escribe
 * con SQL directo para no tocar updated_at (que es «última modificación de la
 * configuración», no de cada lectura) y nunca debe romper la respuesta.
 */

export async function recordInvoiceAiSuccess(): Promise<void> {
  try {
    await asOwner(() => prisma.$executeRaw`
      UPDATE integration_settings
         SET last_success_at = now(), last_error_at = NULL, last_error_message = NULL
       WHERE key = ${KEY}`);
  } catch (error) {
    console.warn(JSON.stringify({ event: 'invoice_ai_status_write_failed', error: error instanceof Error ? error.message : String(error) }));
  }
}

export async function recordInvoiceAiFailure(message: string): Promise<void> {
  try {
    await asOwner(() => prisma.$executeRaw`
      UPDATE integration_settings
         SET last_error_at = now(), last_error_message = ${message.slice(0, MAX_ERROR_MESSAGE)}
       WHERE key = ${KEY}`);
  } catch (error) {
    console.warn(JSON.stringify({ event: 'invoice_ai_status_write_failed', error: error instanceof Error ? error.message : String(error) }));
  }
}
