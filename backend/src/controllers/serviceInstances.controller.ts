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
import {
  changeServicePackage,
  getChangeOptions,
  parseChangeInput,
  parseChangeTarget,
  previewPackageChange,
} from '../services/packageChange.service';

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

/**
 * GET /service-instances/:id/change-package/options?appointmentId= — a qué
 * paquetes del mismo servicio se puede cambiar desde esa cita, y qué lo impide.
 */
export const changePackageOptions = handle('Error al consultar los paquetes disponibles', async (req) => {
  const { appointmentId } = req.query;
  if (typeof appointmentId !== 'string' || appointmentId === '') {
    throw new AppError('Falta la cita desde la que se cambia el paquete', 400);
  }
  return { body: await getChangeOptions(req.params.id, appointmentId) };
});

/** POST /service-instances/:id/change-package/preview — qué pasaría al cambiar. No guarda nada. */
export const previewChangePackage = handle('Error al calcular el cambio de paquete', async (req) => ({
  body: await previewPackageChange(req.params.id, parseChangeTarget(req.body)),
}));

/**
 * POST /service-instances/:id/change-package — cambia el paquete antes de la
 * primera sesión. Un reintento con el mismo `clientRequestId` responde 200 con `replayed`.
 */
export const changePackage = handle('Error al cambiar el paquete', async (req) => {
  const result = await changeServicePackage(req.user!.id, req.params.id, parseChangeInput(req.body));
  return { status: result.replayed ? 200 : 201, body: result };
});
