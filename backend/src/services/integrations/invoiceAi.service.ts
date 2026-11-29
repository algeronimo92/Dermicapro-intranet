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

export interface InvoiceAiStatus {
  provider: typeof PROVIDER;
  /** Hay una clave guardada. */
  configured: boolean;
  enabled: boolean;
  model: string;
  /** Últimos 4 caracteres, para reconocer cuál es. La clave nunca vuelve al navegador. */
  keyHint: string | null;
  updatedAt: Date | null;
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
    if (error instanceof SecretCipherError) {
      // Pasa si cambió SETTINGS_ENCRYPTION_KEY o JWT_SECRET.
      throw new AppError('No se pudo leer la clave de Gemini guardada: vuelve a escribirla en Configuración → Integraciones.', 503);
    }
    throw error;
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
  let keyHint: string | null = null;
  if (row) {
    try {
      keyHint = decryptKey(row.apiKeyEnc).slice(-4);
    } catch {
      keyHint = null; // la clave guardada ya no se puede descifrar: hay que reescribirla
    }
  }
  return {
    provider: PROVIDER,
    configured: !!row,
    enabled: row?.enabled ?? false,
    model: row?.model ?? DEFAULT_GEMINI_MODEL,
    keyHint,
    updatedAt: row?.updatedAt ?? null,
  };
}

/** Guarda la integración. Sin `apiKey` conserva la clave ya guardada (cambiar modelo o pausar). */
export async function saveInvoiceAi(input: { apiKey?: string; model: string; enabled: boolean }, userId: string): Promise<InvoiceAiStatus> {
  const existing = await getRow();
  if (!input.apiKey && !existing) throw new AppError('Escribe la clave de API de Gemini', 400);
  const apiKeyEnc = input.apiKey ? encryptSecret(SECRET_FIELD, input.apiKey) : existing!.apiKeyEnc;
  await asOwner(() => prisma.integrationSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, provider: PROVIDER, apiKeyEnc, model: input.model, enabled: input.enabled, updatedById: userId },
    update: { apiKeyEnc, model: input.model, enabled: input.enabled, updatedById: userId },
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

/** ¿Se puede leer facturas con IA ahora mismo? (hay clave y está activa) */
export async function invoiceAiAvailable(): Promise<boolean> {
  const row = await getRow();
  return !!row?.enabled;
}

/** Clave y modelo para leer una factura; null si la integración no está activa. */
export async function getInvoiceAiConfig(): Promise<{ apiKey: string; model: string } | null> {
  const row = await getRow();
  if (!row?.enabled) return null;
  return { apiKey: decryptKey(row.apiKeyEnc), model: row.model };
}
