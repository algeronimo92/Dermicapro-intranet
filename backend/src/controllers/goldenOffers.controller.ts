import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { ROLES } from '../constants/roles';
import {
  createGoldenOffer,
  deleteGoldenOffer,
  listGoldenOffers,
  parseGoldenOfferInput,
  updateGoldenOffer,
} from '../services/goldenOffer.service';

const fail = (req: Request, res: Response, error: unknown, fallback: string): void => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
};

/** Las golden offers que se pueden vender. Administración puede pedir también las inactivas. */
export const getGoldenOffers = async (req: Request, res: Response): Promise<void> => {
  try {
    const includeInactive = req.query.includeInactive === 'true' && req.user!.roleName === ROLES.ADMIN;
    res.json(await listGoldenOffers(prisma, { includeInactive }));
  } catch (error) {
    fail(req, res, error, 'Error al obtener las golden offers');
  }
};

export const postGoldenOffer = async (req: Request, res: Response): Promise<void> => {
  try {
    const input = parseGoldenOfferInput(req.body);
    res.status(201).json(await prisma.$transaction((tx) => createGoldenOffer(tx, input)));
  } catch (error) {
    fail(req, res, error, 'Error al crear la golden offer');
  }
};

export const putGoldenOffer = async (req: Request, res: Response): Promise<void> => {
  try {
    const input = parseGoldenOfferInput(req.body);
    res.json(await prisma.$transaction((tx) => updateGoldenOffer(tx, req.params.id, input)));
  } catch (error) {
    fail(req, res, error, 'Error al actualizar la golden offer');
  }
};

export const removeGoldenOffer = async (req: Request, res: Response): Promise<void> => {
  try {
    await prisma.$transaction((tx) => deleteGoldenOffer(tx, req.params.id));
    res.json({ message: 'Golden offer eliminada' });
  } catch (error) {
    fail(req, res, error, 'Error al eliminar la golden offer');
  }
};
