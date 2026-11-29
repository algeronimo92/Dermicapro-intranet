import { Request, Response } from 'express';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { listGeminiModels } from '../services/integrations/gemini.client';
import {
  clearInvoiceAi,
  parseApiKey,
  parseModel,
  readInvoiceAiStatus,
  saveInvoiceAi,
  storedApiKey,
} from '../services/integrations/invoiceAi.service';

// Configuración -> Integraciones. Sólo admin (lo exige la ruta).

function handleError(req: Request, res: Response, error: unknown, fallback: string) {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

const logChange = (req: Request, event: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ event, request_id: req.id, user_id: req.user?.id, ...extra }));

export const getInvoiceAiSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ data: await readInvoiceAiStatus() });
  } catch (error) {
    handleError(req, res, error, 'Error al leer la integración');
  }
};

/**
 * Modelos disponibles para la clave dada (o, si no se envía, para la guardada).
 * Sirve también de prueba: si la clave no vale, Gemini la rechaza aquí.
 */
export const listInvoiceAiModels = async (req: Request, res: Response): Promise<void> => {
  try {
    const typed = req.body?.apiKey;
    const apiKey = typed === undefined || typed === null || typed === '' ? await storedApiKey() : parseApiKey(typed);
    if (!apiKey) throw new AppError('Escribe la clave de API de Gemini', 400);
    res.json({ data: await listGeminiModels(apiKey) });
  } catch (error) {
    handleError(req, res, error, 'Error al consultar los modelos de Gemini');
  }
};

/** Guarda la clave (se valida contra Gemini antes), el modelo y si está activa. */
export const putInvoiceAiSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body ?? {};
    const model = parseModel(body.model);
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new AppError('enabled debe ser verdadero o falso', 400);
    const enabled = body.enabled ?? true;
    const apiKey = body.apiKey === undefined || body.apiKey === null || body.apiKey === '' ? undefined : parseApiKey(body.apiKey);

    // Una clave nueva no se guarda sin comprobar que Gemini la acepta y que el modelo existe para ella.
    if (apiKey) {
      const models = await listGeminiModels(apiKey);
      if (!models.some(m => m.id === model)) throw new AppError('Ese modelo no está disponible para esta clave: elige otro de la lista', 400);
    }

    const status = await saveInvoiceAi({ apiKey, model, enabled }, req.user!.id);
    logChange(req, 'invoice_ai_settings_saved', { model, enabled, key_replaced: !!apiKey });
    res.json({ data: status, message: 'Integración guardada' });
  } catch (error) {
    handleError(req, res, error, 'Error al guardar la integración');
  }
};

export const deleteInvoiceAiSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    await clearInvoiceAi();
    logChange(req, 'invoice_ai_settings_cleared');
    res.json({ data: await readInvoiceAiStatus(), message: 'Integración quitada' });
  } catch (error) {
    handleError(req, res, error, 'Error al quitar la integración');
  }
};
