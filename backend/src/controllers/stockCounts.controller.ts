import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { clinicDayStartUtc, shiftDateKey } from '../utils/dateUtils';
import {
  DuplicateCountItemError,
  findUnusualLines,
  getDailyCountStatus,
  getOthersInProgress,
  getPreviousCount,
  parseClientRequestId,
  parseCountItems,
  parseDraftItems,
  registerStockCount,
  StockCountConflictError,
  StockCountIncompleteError,
} from '../services/inventory/stockCounts.service';
import { replayMismatch, sameLines } from '../utils/requestReplay';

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
  if (error instanceof DuplicateCountItemError) {
    // `duplicate` le dice a la pantalla que recargue la lista de productos.
    res.status(400).json({ error: error.message, duplicate: true });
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

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Día 'YYYY-MM-DD' (de la clínica) de un filtro, o null si no viene. */
function parseDayFilter(value: unknown, label: string): string | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !DAY_KEY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw new AppError(`${label} no es válida`, 400);
  }
  return value;
}

/** Filtros de la lista de conteos: fechas en día de la clínica y persona que lo registró. */
export function buildCountFilters(query: Record<string, unknown>): Prisma.StockCountWhereInput {
  const from = parseDayFilter(query.from, 'La fecha inicial');
  const to = parseDayFilter(query.to, 'La fecha final');
  if (from && to && from > to) throw new AppError('La fecha inicial no puede ser posterior a la final', 400);
  const where: Prisma.StockCountWhereInput = {};
  if (from || to) {
    where.createdAt = {
      ...(from ? { gte: clinicDayStartUtc(from) } : {}),
      ...(to ? { lt: clinicDayStartUtc(shiftDateKey(to, 1)) } : {}),
    };
  }
  if (query.createdById !== undefined && query.createdById !== '') {
    if (typeof query.createdById !== 'string' || query.createdById.length > 64) throw new AppError('La persona no es válida', 400);
    where.createdById = query.createdById;
  }
  return where;
}

type SummaryLine = { productId: string; expectedStock: number; countedStock: number; lossQuantity: number | null };

/** Resumen de un conteo a partir de sus líneas. */
function summarize(items: SummaryLine[], unusual: Set<string> | undefined) {
  let surplus = 0;
  let shortage = 0;
  let lossUnits = 0;
  for (const item of items) {
    const diff = item.countedStock - item.expectedStock;
    if (diff > 0) surplus += diff;
    if (diff < 0) shortage -= diff;
    lossUnits += item.lossQuantity ?? 0;
  }
  return {
    productCount: items.length,
    differenceCount: items.filter(i => i.countedStock !== i.expectedStock).length,
    surplus,
    shortage,
    lossUnits,
    unusualCount: unusual?.size ?? 0,
  };
}

const summaryLine = { select: { productId: true, expectedStock: true, countedStock: true, lossQuantity: true } } as const;

export const listStockCounts = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = buildCountFilters(req.query as Record<string, unknown>);

    const [rows, total] = await Promise.all([
      prisma.stockCount.findMany({
        where,
        include: { createdBy: userSummary, items: summaryLine },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.stockCount.count({ where }),
    ]);

    const unusual = await findUnusualLines(rows);
    const data = rows.map(({ items, clientRequestId: _clientRequestId, ...stockCount }) =>
      ({ ...stockCount, ...summarize(items, unusual.get(stockCount.id)) }));
    res.json({ data, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los conteos');
  }
};

/** Un conteo con sus líneas, cada una con su baja con motivo y si fue inusual. */
async function loadCountDetail(id: string) {
  const stockCount = await prisma.stockCount.findUnique({
    where: { id },
    include: {
      createdBy: userSummary,
      items: {
        select: {
          id: true,
          productId: true,
          expectedStock: true,
          countedStock: true,
          lossQuantity: true,
          lossReason: true,
          lossNote: true,
          product: { select: { id: true, name: true, brand: true, presentation: true } },
        },
        orderBy: { product: { name: 'asc' } },
      },
    },
  });
  if (!stockCount) return null;
  const unusual = (await findUnusualLines([stockCount])).get(stockCount.id);
  const { clientRequestId: _clientRequestId, ...rest } = stockCount;
  return {
    ...rest,
    items: stockCount.items.map(({ productId, ...item }) => ({ ...item, unusual: unusual?.has(productId) ?? false })),
    ...summarize(stockCount.items, unusual),
  };
}

export const getStockCount = async (req: Request, res: Response): Promise<void> => {
  try {
    const stockCount = await loadCountDetail(req.params.id);
    if (!stockCount) throw new AppError('Conteo no encontrado', 404);
    res.json({ data: stockCount });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el conteo');
  }
};

/** El conteo que la misma persona ya registró con ese identificador de envío. */
const findReplay = (userId: string, clientRequestId: string) =>
  prisma.stockCount.findUnique({
    where: { createdById_clientRequestId: { createdById: userId, clientRequestId } },
    select: {
      id: true, note: true, createdAt: true, createdById: true,
      items: { select: { productId: true, countedStock: true, lossQuantity: true, lossReason: true } },
    },
  });

/**
 * Responde al reintento: el conteo ya registrado si trae lo mismo (lo contado
 * y las bajas), o 409 si cambió algo (utils/requestReplay.ts).
 */
function answerReplay(
  res: Response,
  existing: NonNullable<Awaited<ReturnType<typeof findReplay>>>,
  incoming: { productId: string; countedStock: number; lossQuantity?: number | null; lossReason?: string | null }[],
) {
  const key = (i: { countedStock: number; lossQuantity?: number | null; lossReason?: string | null }) =>
    `${i.countedStock}:${i.lossQuantity ?? ''}:${i.lossReason ?? ''}`;
  const same = sameLines(
    existing.items.map(i => ({ productId: i.productId, value: key(i) })),
    incoming.map(i => ({ productId: i.productId, value: key(i) })),
  );
  if (!same) {
    res.status(409).json(replayMismatch('conteo', existing.id));
    return;
  }
  const { items: _items, ...data } = existing;
  res.status(200).json({ data, message: 'Este conteo ya estaba registrado', replayed: true });
}

export const createStockCount = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body ?? {};
    const userId = req.user!.id;
    const clientRequestId = parseClientRequestId(body.clientRequestId);

    const items = parseCountItems(body.items);

    // Reintento de un envío que sí se guardó (la respuesta se perdió). Va antes
    // de registrar: el conteo guardado ya movió el stock, y comparar contra él
    // devolvería un 409 «el stock cambió» que no es cierto.
    if (clientRequestId) {
      const existing = await findReplay(userId, clientRequestId);
      if (existing) {
        answerReplay(res, existing, items);
        return;
      }
    }

    const note = parseNote(body.note);

    try {
      const stockCount = await prisma.$transaction(
        tx => registerStockCount(tx, { note, items, clientRequestId }, userId),
        { timeout: 60_000 },
      );
      res.status(201).json({ data: stockCount, message: 'Conteo registrado' });
    } catch (error) {
      // Dos envíos iguales a la vez (el celular se cansó de esperar y se volvió
      // a pulsar mientras el primero seguía guardando). El segundo espera el
      // bloqueo de los productos y, al seguir, ve el stock que el primero ya
      // ajustó: falla con «el stock cambió» (409) o con la clave única (P2002).
      // Ante cualquier fallo se busca si ese envío ya quedó registrado y, si es
      // así, se responde con él.
      if (clientRequestId) {
        // Si la búsqueda también falla, se informa el error original.
        const existing = await findReplay(userId, clientRequestId).catch(() => null);
        if (existing) {
          answerReplay(res, existing, items);
          return;
        }
      }
      throw error;
    }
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

/**
 * Si el conteo de hoy ya se hizo, si la persona tiene uno en curso y quién más
 * está contando hoy (para no contar todo el inventario dos veces sin saberlo).
 */
export const stockCountStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const canCount = Boolean(req.moduleAccess?.inventory.count);
    const [status, draft, othersInProgress] = await Promise.all([
      getDailyCountStatus(),
      canCount
        ? prisma.stockCountDraft.findUnique({ where: { userId: req.user!.id }, select: { items: true, updatedAt: true } })
        : null,
      // Sólo a quien puede contar: es quien podría duplicar el trabajo.
      canCount ? getOthersInProgress(req.user!.id) : [],
    ]);
    res.json({
      data: {
        ...status,
        draft: draft ? { updatedAt: draft.updatedAt, countedCount: Object.keys(draft.items as object).length } : null,
        othersInProgress,
      },
    });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el estado del conteo');
  }
};
