import { AppError } from '../../middlewares/errorHandler';

/**
 * Cliente mínimo de la API de Gemini (Google AI): listar modelos y pedir una
 * respuesta en JSON a partir de uno o varios archivos. Se llama por HTTPS
 * directo, sin el SDK: son dos llamadas y así no entra una dependencia pesada
 * al servidor.
 *
 * La clave viaja en la cabecera x-goog-api-key, nunca en la URL (las URL
 * quedan en registros).
 */

const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
// Sólo fuera de producción se puede apuntar a otro servidor (un simulador
// local para probar sin clave real). En producción la clave de la clínica
// nunca sale hacia otra dirección que no sea la de Google.
const BASE_URL = process.env.NODE_ENV !== 'production' && process.env.GEMINI_API_BASE_URL
  ? process.env.GEMINI_API_BASE_URL
  : GOOGLE_BASE_URL;
const LIST_TIMEOUT_MS = 15_000;
// El nginx de producción corta /api a los 60 s por defecto: con 50 s el
// mensaje siempre lo da este servidor (y el navegador espera 70 s), en vez de
// un error genérico del proxy mientras la lectura sigue corriendo aquí.
export const GENERATE_TIMEOUT_MS = 50_000;
const MAX_MODEL_PAGES = 5;
// Un reintento sólo vale la pena si queda tiempo para que Gemini conteste.
const MIN_TIME_FOR_RETRY_MS = 10_000;
const MAX_GOOGLE_MESSAGE = 300;

/** Pausa antes del reintento; las pruebas la acortan. */
export const geminiTiming = { retryDelayMs: 800 };

/** Modelo que se propone al configurar; el admin elige entre los de su cuenta. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/** Sólo identificadores de modelo: va en la ruta de la URL. */
export const GEMINI_MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,80}$/;

export interface GeminiModel {
  id: string;
  label: string;
}

export type GeminiFailureReason =
  | 'invalid_key' // la clave no existe o fue revocada
  | 'permission' // la clave existe pero no puede usar la API o el modelo (403)
  | 'precondition' // región, facturación u otra condición de la cuenta (400 FAILED_PRECONDITION)
  | 'model' // el modelo no existe o se retiró
  | 'unsupported' // Google rechazó el archivo o la petición (400 INVALID_ARGUMENT)
  | 'too_large' // los archivos pesan más de lo que Google acepta en una petición
  | 'quota'
  | 'timeout'
  | 'blocked' // Gemini se negó a responder (filtros de seguridad, archivo ilegible)
  | 'truncated' // la respuesta llegó cortada
  | 'bad_response' // la respuesta no es el JSON pedido
  | 'unavailable'; // Google caído o sin conexión

/** Fallos que no se arreglan reintentando: los resuelve el admin en Configuración. */
const CONFIGURATION_REASONS: ReadonlySet<GeminiFailureReason> = new Set(['invalid_key', 'permission', 'precondition', 'model']);
export const isConfigurationFailure = (reason: GeminiFailureReason): boolean => CONFIGURATION_REASONS.has(reason);

export interface GeminiErrorDetails {
  /** Status HTTP con el que respondió Google (si respondió). */
  httpStatus?: number;
  /** `error.status` de Google, ej. INVALID_ARGUMENT, PERMISSION_DENIED. */
  googleStatus?: string;
  /** `error.message` de Google, recortado y sin la clave. Sólo para registros. */
  googleMessage?: string;
}

/**
 * Error de Gemini con un mensaje en español para el admin y, aparte, lo que
 * dijo Google: sin eso el primer fallo real en producción no se podría
 * diagnosticar desde los registros.
 */
export class GeminiError extends AppError {
  readonly httpStatus?: number;
  readonly googleStatus?: string;
  readonly googleMessage?: string;

  constructor(message: string, statusCode: number, public readonly reason: GeminiFailureReason, details: GeminiErrorDetails = {}) {
    super(message, statusCode);
    this.httpStatus = details.httpStatus;
    this.googleStatus = details.googleStatus;
    this.googleMessage = details.googleMessage;
  }
}

interface GoogleErrorBody {
  error?: { code?: number; message?: string; status?: string; details?: { reason?: string }[] };
}

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

const timeoutError = () => new GeminiError(
  'La lectura tardó demasiado. Prueba con fotos más nítidas o un PDF más liviano, o llena los datos a mano.',
  504,
  'timeout',
);

/** El mensaje de Google va a los registros: nunca con la clave adentro y nunca muy largo. */
function cleanGoogleMessage(message: unknown, apiKey: string): string | undefined {
  if (typeof message !== 'string' || !message.trim()) return undefined;
  const withoutKey = apiKey ? message.split(apiKey).join('[clave]') : message;
  return withoutKey.replace(/\s+/g, ' ').trim().slice(0, MAX_GOOGLE_MESSAGE);
}

function classify(httpStatus: number, body: GoogleErrorBody, apiKey: string): GeminiError {
  const googleStatus = body.error?.status;
  const details: GeminiErrorDetails = { httpStatus, googleStatus, googleMessage: cleanGoogleMessage(body.error?.message, apiKey) };
  const reasons = body.error?.details?.map(d => d.reason) ?? [];
  const message = details.googleMessage ?? '';

  // Google responde una clave inexistente como 400 INVALID_ARGUMENT con este
  // motivo: hay que mirarlo antes que el 400 genérico.
  if (reasons.includes('API_KEY_INVALID') || httpStatus === 401) {
    return new GeminiError('La clave de Gemini no es válida o fue revocada: escribe una nueva.', 400, 'invalid_key', details);
  }
  if (httpStatus === 403) {
    return new GeminiError(
      'La clave de Gemini no tiene permiso para usar la API o este modelo. Revisa en Google AI Studio que la API esté habilitada para el proyecto de la clave.',
      400, 'permission', details,
    );
  }
  if (httpStatus === 429) {
    return new GeminiError('Se alcanzó el límite de uso de la cuenta de Gemini. Intenta más tarde o llena los datos a mano.', 429, 'quota', details);
  }
  if (httpStatus === 404) {
    return new GeminiError('El modelo de Gemini configurado ya no está disponible: elige otro de la lista.', 400, 'model', details);
  }
  if (httpStatus === 413 || (httpStatus === 400 && /(too large|exceeds|size limit|payload size|request size)/i.test(message))) {
    return new GeminiError('Los archivos pesan demasiado para leerlos juntos. Toma las fotos más cerca o sube el PDF.', 400, 'too_large', details);
  }
  if (httpStatus === 400 && googleStatus === 'FAILED_PRECONDITION') {
    return new GeminiError(
      'La cuenta de Gemini no puede atender la lectura (región o facturación del proyecto de Google). Revisa la cuenta en Google AI Studio.',
      400, 'precondition', details,
    );
  }
  if (httpStatus === 400) {
    return new GeminiError(
      'Gemini no admitió este archivo o la configuración de la lectura. Llena los datos a mano; si pasa con todos los comprobantes, avisa al administrador.',
      400, 'unsupported', details,
    );
  }
  return new GeminiError(
    'Gemini no está respondiendo en este momento. Intenta de nuevo en unos minutos o llena los datos a mano.',
    502, 'unavailable', details,
  );
}

/** Una sola llamada; `deadline` es el instante (ms) en que se deja de esperar. */
async function attempt<T>(apiKey: string, path: string, init: RequestInit, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutError();
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: { 'x-goog-api-key': apiKey, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(remaining),
    });
  } catch (error) {
    if (isTimeout(error)) throw timeoutError();
    throw new GeminiError('No se pudo conectar con Gemini. Intenta de nuevo en un momento o llena los datos a mano.', 502, 'unavailable');
  }
  if (response.ok) {
    try {
      return (await response.json()) as T;
    } catch (error) {
      // El cuerpo se lee bajo la misma señal: también puede vencer aquí.
      if (isTimeout(error)) throw timeoutError();
      throw new GeminiError('Gemini devolvió una respuesta que no se pudo interpretar. Llena los datos a mano.', 502, 'bad_response', { httpStatus: response.status });
    }
  }
  const body = (await response.json().catch(() => ({}))) as GoogleErrorBody;
  throw classify(response.status, body, apiKey);
}

/**
 * Hace la llamada con un reintento automático sólo ante 500/503 de Google
 * (fallo pasajero de su lado), dentro del mismo plazo total. Ante tiempo
 * agotado, 4xx o cuota no se reintenta: repetir no lo arregla y cuesta.
 */
async function request<T>(apiKey: string, path: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  try {
    return await attempt<T>(apiKey, path, init, deadline);
  } catch (error) {
    const retryable = error instanceof GeminiError && (error.httpStatus === 500 || error.httpStatus === 503);
    if (!retryable || deadline - Date.now() - geminiTiming.retryDelayMs < MIN_TIME_FOR_RETRY_MS) throw error;
    await new Promise(resolve => setTimeout(resolve, geminiTiming.retryDelayMs));
    return attempt<T>(apiKey, path, init, deadline);
  }
}

interface ModelsPage {
  models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[]; supportedActions?: string[] }[];
  nextPageToken?: string;
}

/** Modelos de la cuenta que sirven para leer documentos (texto + archivos). También valida la clave. */
export async function listGeminiModels(apiKey: string): Promise<GeminiModel[]> {
  const models: GeminiModel[] = [];
  let pageToken = '';
  for (let page = 0; page < MAX_MODEL_PAGES; page++) {
    const query = new URLSearchParams({ pageSize: '200', ...(pageToken && { pageToken }) });
    const data = await request<ModelsPage>(apiKey, `/models?${query}`, { method: 'GET' }, LIST_TIMEOUT_MS);
    for (const model of data.models ?? []) {
      const id = (model.name ?? '').replace(/^models\//, '');
      const methods = model.supportedGenerationMethods ?? model.supportedActions;
      if (!GEMINI_MODEL_RE.test(id) || !id.startsWith('gemini-')) continue;
      if (methods && !methods.includes('generateContent')) continue;
      // Variantes que no leen documentos: voz, imagen, embeddings, tiempo real.
      if (/(embedding|tts|image|audio|live|robotics|computer-use)/.test(id)) continue;
      models.push({ id, label: model.displayName || id });
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return models.sort((a, b) => a.label.localeCompare(b.label));
}

interface GenerateResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
}

export interface GeminiJsonResult {
  data: unknown;
  usage: { inputTokens: number; outputTokens: number };
}

export interface GeminiFile {
  mimeType: string;
  content: Buffer;
}

/**
 * Pide al modelo que lea uno o varios archivos (imágenes o PDF, en el orden
 * dado) y responda con el JSON del esquema. Todos van en la misma petición: son
 * las páginas de un mismo documento y el modelo tiene que verlas juntas. El
 * esquema usa el subconjunto de OpenAPI de Gemini (tipos en mayúsculas).
 */
export async function generateJsonFromFiles(params: {
  apiKey: string;
  model: string;
  prompt: string;
  files: GeminiFile[];
  schema: Record<string, unknown>;
}): Promise<GeminiJsonResult> {
  if (!GEMINI_MODEL_RE.test(params.model)) throw new GeminiError('El modelo de Gemini configurado no es válido.', 400, 'model');
  if (params.files.length === 0) throw new AppError('Adjunta la foto o el PDF del comprobante', 400);

  const response = await request<GenerateResponse>(params.apiKey, `/models/${params.model}:generateContent`, {
    method: 'POST',
    body: JSON.stringify({
      contents: [{
        role: 'user',
        parts: [
          ...params.files.map(file => ({ inlineData: { mimeType: file.mimeType, data: file.content.toString('base64') } })),
          { text: params.prompt },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: params.schema },
    }),
  }, GENERATE_TIMEOUT_MS);

  const candidate = response.candidates?.[0];
  const finishReason = candidate?.finishReason;
  if (response.promptFeedback?.blockReason) {
    throw new GeminiError('Gemini no pudo leer este archivo. Llena los datos a mano.', 502, 'blocked', { googleStatus: response.promptFeedback.blockReason });
  }
  // Se revisa antes de interpretar el JSON: una respuesta cortada puede ser un
  // JSON a medias, y decir «intenta de nuevo» no ayuda (volvería a cortarse).
  if (finishReason === 'MAX_TOKENS') {
    throw new GeminiError(
      'La respuesta de Gemini llegó incompleta (el comprobante es muy largo). Llena los datos a mano o lee menos páginas a la vez.',
      502, 'truncated', { googleStatus: finishReason },
    );
  }
  if (finishReason && finishReason !== 'STOP') {
    throw new GeminiError('Gemini no pudo leer este archivo. Llena los datos a mano.', 502, 'blocked', { googleStatus: finishReason });
  }
  const text = candidate?.content?.parts?.map(part => part.text ?? '').join('') ?? '';
  if (!text.trim()) {
    throw new GeminiError('Gemini no devolvió datos para este archivo. Llena los datos a mano.', 502, 'blocked');
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new GeminiError('Gemini devolvió una respuesta que no se pudo interpretar. Llena los datos a mano.', 502, 'bad_response');
  }
  return {
    data,
    usage: {
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}
