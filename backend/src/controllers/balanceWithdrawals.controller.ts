import { Request, Response } from 'express';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  createBalanceWithdrawal,
  parseWithdrawalInput,
  voidBalanceWithdrawal,
} from '../services/balanceWithdrawal.service';

/** Retiros de saldo a favor: dinero entregado al paciente contra su saldo. */

const fail = (req: Request, res: Response, error: unknown, fallback: string): void => {
  logUnexpectedError(req, error);
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
  } else {
    res.status(500).json({ error: fallback });
  }
};

/**
 * POST /patients/:id/balance-withdrawals — registra la entrega de dinero.
 * Un reintento con el mismo `clientRequestId` responde 200 con `replayed`.
 */
export const createWithdrawal = async (req: Request, res: Response): Promise<void> => {
  try {
    const input = parseWithdrawalInput(req.body);
    const result = await createBalanceWithdrawal(req.user!.id, req.params.id, input);
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    fail(req, res, error, 'Error al registrar el retiro de saldo');
  }
};

/** POST /balance-withdrawals/:id/void — anula el retiro y reintegra el saldo (sólo administración). */
export const voidWithdrawal = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await voidBalanceWithdrawal(req.user!.id, req.params.id, req.body?.reason));
  } catch (error) {
    fail(req, res, error, 'Error al anular el retiro de saldo');
  }
};
