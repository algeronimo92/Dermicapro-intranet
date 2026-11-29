import { AppError } from '../../middlewares/errorHandler';

/**
 * Cliente mínimo de la API de Gemini (Google AI): listar modelos y pedir una
 * respuesta en JSON a partir de un archivo. Se llama por HTTPS directo, sin el
 * SDK: son dos llamadas y así no entra una dependencia pesada al servidor.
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
const GENERATE_TIMEOUT_MS = 90_000;
const MAX_MODEL_PAGES = 5;

/** Modelo que se propone al configurar; el admin elige entre los de su cuenta. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/** Sólo identificadores de modelo: va en la ruta de la URL. */
export const GEMINI_MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,80}$/;

export interface GeminiModel {
  id: string;
  label: string;
}

export class GeminiError extends AppError {
  constructor(message: string, statusCode: number, public readonly reason: 'invalid_key' | 'quota' | 'model' | 'blocked' | 'unavailable') {
    super(message, statusCode);
  }
}

interface GoogleErrorBody {
  error?: { code?: number; message?: string; status?: string; details?: { reason?: string }[] };
}

async function request<T>(apiKey: string, path: string, init: RequestInit, timeoutMs: number): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: { 'x-goog-api-key': apiKey, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new GeminiError('No se pudo conectar con Gemini. Intenta de nuevo en un momento.', 502, 'unavailable');
  }
  if (response.ok) return (await response.json()) as T;

  const body = (await response.json().catch(() => ({}))) as GoogleErrorBody;
  const reasons = body.error?.details?.map(d => d.reason) ?? [];
  if (reasons.includes('API_KEY_INVALID') || response.status === 401 || response.status === 403) {
    throw new GeminiError('La clave de Gemini no es válida o no tiene permiso para usar la API.', 400, 'invalid_key');
  }
  if (response.status === 429) {
    throw new GeminiError('Se alcanzó el límite de uso de la cuenta de Gemini. Intenta más tarde o revisa el plan de la cuenta.', 429, 'quota');
  }
  if (response.status === 404) {
    throw new GeminiError('El modelo de Gemini configurado ya no está disponible: elige otro en Configuración → Integraciones.', 502, 'model');
  }
  throw new GeminiError('Gemini no pudo atender la solicitud. Intenta de nuevo en un momento.', 502, 'unavailable');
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

/**
 * Pide al modelo que lea un archivo (imagen o PDF) y responda con el JSON del
 * esquema dado. El esquema usa el subconjunto de OpenAPI de Gemini (tipos en
 * mayúsculas).
 */
export async function generateJsonFromFile(params: {
  apiKey: string;
  model: string;
  prompt: string;
  file: { mimeType: string; content: Buffer };
  schema: Record<string, unknown>;
}): Promise<GeminiJsonResult> {
  if (!GEMINI_MODEL_RE.test(params.model)) throw new GeminiError('El modelo de Gemini configurado no es válido.', 502, 'model');

  const response = await request<GenerateResponse>(params.apiKey, `/models/${params.model}:generateContent`, {
    method: 'POST',
    body: JSON.stringify({
      contents: [{
        role: 'user',
        parts: [
          { inlineData: { mimeType: params.file.mimeType, data: params.file.content.toString('base64') } },
          { text: params.prompt },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: params.schema },
    }),
  }, GENERATE_TIMEOUT_MS);

  const candidate = response.candidates?.[0];
  const text = candidate?.content?.parts?.map(part => part.text ?? '').join('') ?? '';
  if (!text.trim()) {
    throw new GeminiError(
      response.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')
        ? 'Gemini no pudo leer este archivo. Llena los datos a mano.'
        : 'Gemini no devolvió datos para este archivo. Llena los datos a mano.',
      502,
      'blocked',
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new GeminiError('Gemini devolvió una respuesta que no se pudo interpretar. Intenta de nuevo o llena los datos a mano.', 502, 'unavailable');
  }
  return {
    data,
    usage: {
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}
