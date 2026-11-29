import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  getDailyCountStatus,
  getPreviousCount,
  parseCountItems,
  parseDraftItems,
  registerStockCount,
  StockCountConflictError,
  StockCountIncompleteError,
} from '../services/inventory/stockCounts.service';

const userSummary = { select: { id: true, firstName: true, lastName: true } } as const;

function handleError(req: Request, res: Response, error: unknown, fallback: string) {
  if (error instanceof StockCountConflictError) {
    res.status(409).json({ error: error.message, conflicts: error.conflicts });
    return;
  }
  if (error instanceof StockCountIncompleteError) {
    res.status(400).json({ error: error.message, missing: error.missing.slice(0, 50) });
    return;
  }
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

function parseNote(value: unknown): string | null {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new AppError('La nota debe ser texto', 400);
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 300) : null;
}

/** Resumen de un conteo a partir de sus líneas. */
function summarize(items: { expectedStock: number; countedStock: number }[]) {
  let surplus = 0;
  let shortage = 0;
  for (const item of items) {
    const diff = item.countedStock - item.expectedStock;
    if (diff > 0) surplus += diff;
    if (diff < 0) shortage -= diff;
  }
  return {
    productCount: items.length,
    differenceCount: items.filter(i => i.countedStock !== i.expectedStock).length,
    surplus,
    shortage,
  };
}

export const listStockCounts = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const [rows, total] = await Promise.all([
      prisma.stockCount.findMany({
        include: { createdBy: userSummary, items: { select: { expectedStock: true, countedStock: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.stockCount.count(),
    ]);

    const data = rows.map(({ items, ...stockCount }) => ({ ...stockCount, ...summarize(items) }));
    res.json({ data, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los conteos');
  }
};

export const getStockCount = async (req: Request, res: Response): Promise<void> => {
  try {
    const stockCount = await prisma.stockCount.findUnique({
      where: { id: req.params.id },
      include: {
        createdBy: userSummary,
        items: {
          select: {
            id: true,
            expectedStock: true,
            countedStock: true,
            product: { select: { id: true, name: true, brand: true, presentation: true } },
          },
          orderBy: { product: { name: 'asc' } },
        },
      },
    });
    if (!stockCount) throw new AppError('Conteo no encontrado', 404);
    res.json({ data: { ...stockCount, ...summarize(stockCount.items) } });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el conteo');
  }
};

export const createStockCount = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body ?? {};
    const items = parseCountItems(body.items);
    const note = parseNote(body.note);

    const stockCount = await prisma.$transaction(
      tx => registerStockCount(tx, { note, items }, req.user!.id),
      { timeout: 60_000 },
    );

    res.status(201).json({ data: stockCount, message: 'Conteo registrado' });
  } catch (error) {
    handleError(req, res, error, 'Error al registrar el conteo');
  }
};

// ============================================
// Conteo en curso (borrador de la persona) y referencias
// ============================================

/** El avance guardado de la persona, o null si no tiene un conteo en curso. */
export const getStockCountDraft = async (req: Request, res: Response): Promise<void> => {
  try {
    const draft = await prisma.stockCountDraft.findUnique({
      where: { userId: req.user!.id },
      select: { items: true, note: true, createdAt: true, updatedAt: true },
    });
    res.json({ data: draft });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el conteo en curso');
  }
};

/** Guarda el avance (reemplaza el anterior). No toca el stock. */
export const saveStockCountDraft = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body ?? {};
    const items = parseDraftItems(body.items);
    const note = parseNote(body.note);
    const draft = await prisma.stockCountDraft.upsert({
      where: { userId: req.user!.id },
      create: { userId: req.user!.id, items, note },
      update: { items, note },
      select: { createdAt: true, updatedAt: true },
    });
    res.json({ data: draft });
  } catch (error) {
    handleError(req, res, error, 'Error al guardar el avance del conteo');
  }
};

export const discardStockCountDraft = async (req: Request, res: Response): Promise<void> => {
  try {
    await prisma.stockCountDraft.deleteMany({ where: { userId: req.user!.id } });
    res.json({ message: 'Conteo en curso descartado' });
  } catch (error) {
    handleError(req, res, error, 'Error al descartar el conteo en curso');
  }
};

/** Lo que se contó de cada producto la última vez (referencia al llenar el nuevo). */
export const previousStockCount = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ data: await getPreviousCount() });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el conteo anterior');
  }
};

/** Si el conteo de hoy ya se hizo, y si la persona tiene uno en curso. */
export const stockCountStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const canCount = Boolean(req.moduleAccess?.inventory.count);
    const [status, draft] = await Promise.all([
      getDailyCountStatus(),
      canCount
        ? prisma.stockCountDraft.findUnique({ where: { userId: req.user!.id }, select: { items: true, updatedAt: true } })
        : null,
    ]);
    res.json({
      data: {
        ...status,
        draft: draft ? { updatedAt: draft.updatedAt, countedCount: Object.keys(draft.items as object).length } : null,
      },
    });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el estado del conteo');
  }
};
