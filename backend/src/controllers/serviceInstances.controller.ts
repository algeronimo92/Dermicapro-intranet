import { Request, Response } from 'express';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  concludeServiceInstance,
  parseConcludeInput,
  parseRevertInput,
  previewConclusion,
  previewConclusionReversal,
  revertConclusion,
} from '../services/packageAdjustment.service';

/**
 * Operaciones sobre un paquete vendido después de la venta: concluirlo antes
 * de terminar (con devolución a saldo) y deshacer esa conclusión.
 */

type Handler = (req: Request, res: Response) => Promise<void>;

/** Responde con el error de negocio tal cual; lo inesperado, con `fallback`. */
const handle = (fallback: string, run: (req: Request) => Promise<{ status?: number; body: unknown }>): Handler =>
  async (req, res) => {
    try {
      const { status = 200, body } = await run(req);
      res.status(status).json(body);
    } catch (error) {
      logUnexpectedError(req, error);
      if (error instanceof AppError) {
        res.status(error.statusCode).json({ error: error.message });
      } else {
        res.status(500).json({ error: fallback });
      }
    }
  };

/** POST /service-instances/:id/conclude/preview — qué pasaría al concluir. No guarda nada. */
export const previewConclude = handle('Error al calcular la conclusión del tratamiento', async (req) => ({
  body: await previewConclusion(req.params.id),
}));

/**
 * POST /service-instances/:id/conclude — concluye el tratamiento.
 * Un reintento con el mismo `clientRequestId` responde 200 con `replayed`.
 */
export const conclude = handle('Error al concluir tratamiento', async (req) => {
  const input = parseConcludeInput(req.body);
  const result = await concludeServiceInstance(req.user!.id, req.params.id, input);
  return { status: result.replayed ? 200 : 201, body: result };
});

/** POST /service-instances/:id/conclude/revert/preview — qué pasaría al deshacer. */
export const previewRevertConclude = handle('Error al calcular cómo deshacer la conclusión', async (req) => ({
  body: await previewConclusionReversal(req.params.id),
}));

/** POST /service-instances/:id/conclude/revert — deshace la conclusión (sólo administración). */
export const revertConclude = handle('Error al deshacer la conclusión', async (req) => {
  const input = parseRevertInput(req.body);
  const result = await revertConclusion(req.user!.id, req.params.id, input);
  return { status: result.replayed ? 200 : 201, body: result };
});
