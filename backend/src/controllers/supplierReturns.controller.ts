import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { parsePurchaseDate } from '../services/inventory/purchases.service';
import {
  findReturnByClientRequest,
  isUniqueViolation,
  parseClientRequestId,
  parseFollowupInput,
  parseReturnItems,
  parseReturnListFilters,
  parseReturnReason,
  registerSupplierReturn,
  returnListWhere,
  returnStatus,
} from '../services/inventory/supplierReturns.service';
import { replayMismatch, sameLines } from '../utils/requestReplay';

const userSummary = { select: { id: true, firstName: true, lastName: true } } as const;

// Lo que respondió el proveedor, la anotación más reciente primero (manda).
const followupsInclude = {
  select: { id: true, outcome: true, followupDate: true, note: true, createdAt: true, createdBy: userSummary },
  orderBy: { createdAt: 'desc' },
} as const;

function handleError(req: Request, res: Response, error: unknown, fallback: string) {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new AppError(`${field} debe ser texto`, 400);
  return value.trim().slice(0, max) || null;
}

const withStatus = <T extends { followups: { outcome: Parameters<typeof returnStatus>[0][number]['outcome'] }[] }>(r: T) =>
  ({ ...r, status: returnStatus(r.followups) });

export const listSupplierReturns = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = returnListWhere(parseReturnListFilters(req.query as Record<string, unknown>));

    const [rows, total] = await Promise.all([
      prisma.supplierReturn.findMany({
        where,
        include: {
          createdBy: userSummary,
          items: {
            select: { id: true, quantity: true, reason: true, product: { select: { id: true, name: true, brand: true, presentation: true } } },
            orderBy: { product: { name: 'asc' } },
          },
          followups: followupsInclude,
        },
        orderBy: [{ returnDate: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.supplierReturn.count({ where }),
    ]);

    res.json({ data: rows.map(withStatus), total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las devoluciones');
  }
};

/** Una devolución: qué producto salió, cuánto, por qué y qué respondió el proveedor. */
export const getSupplierReturn = async (req: Request, res: Response): Promise<void> => {
  try {
    const supplierReturn = await prisma.supplierReturn.findUnique({
      where: { id: req.params.id },
      include: {
        createdBy: userSummary,
        items: {
          select: {
            id: true,
            quantity: true,
            reason: true,
            product: { select: { id: true, name: true, brand: true, presentation: true, photoUrl: true, stock: true } },
          },
          orderBy: { product: { name: 'asc' } },
        },
        followups: followupsInclude,
      },
    });
    if (!supplierReturn) throw new AppError('Devolución no encontrada', 404);
    res.json({ data: withStatus(supplierReturn) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener la devolución');
  }
};

/**
 * Responde al reintento: la devolución ya registrada si trae lo mismo
 * (productos, cantidades y motivos), o 409 si cambió algo (utils/requestReplay.ts).
 */
function answerReplay(
  res: Response,
  existing: NonNullable<Awaited<ReturnType<typeof findReturnByClientRequest>>>,
  incoming: { reason: string; items: { productId: string; quantity: number; reason?: string }[] },
) {
  const same = sameLines(
    existing.items.map(i => ({ productId: i.productId, value: `${i.quantity}:${i.reason ?? existing.reason}` })),
    incoming.items.map(i => ({ productId: i.productId, value: `${i.quantity}:${i.reason ?? incoming.reason}` })),
  );
  if (!same) {
    res.status(409).json(replayMismatch('devolución', existing.id));
    return;
  }
  const { items: _items, clientRequestId: _clientRequestId, ...data } = existing;
  res.status(200).json({ data, message: 'Esta devolución ya estaba registrada', replayed: true });
}

export const createSupplierReturn = async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  let clientRequestId: string | null = null;
  let incoming: Parameters<typeof answerReplay>[2] | null = null;
  try {
    const body = req.body ?? {};
    clientRequestId = parseClientRequestId(body.clientRequestId);
    const items = parseReturnItems(body.items);
    const reason = parseReturnReason(body.reason);
    incoming = { reason, items };
    const returnDate = parsePurchaseDate(body.returnDate, 'devolución');
    const supplierName = optionalText(body.supplierName, 'El proveedor', 150);
    const note = optionalText(body.note, 'La nota', 300);

    // Reintento tras perder la respuesta: devolver la que ya se registró,
    // sin volver a restar el stock.
    if (clientRequestId) {
      const existing = await findReturnByClientRequest(prisma, userId, clientRequestId);
      if (existing) {
        answerReplay(res, existing, incoming);
        return;
      }
    }

    const supplierReturn = await prisma.$transaction(
      tx => registerSupplierReturn(tx, { returnDate, reason, supplierName, note, items, clientRequestId }, userId),
      { timeout: 30_000 },
    );

    res.status(201).json({ data: supplierReturn, message: 'Devolución registrada' });
  } catch (error) {
    // Dos envíos a la vez con el mismo identificador: el segundo choca con el
    // índice único (la transacción ya se deshizo) y responde con el primero.
    if (clientRequestId && incoming && isUniqueViolation(error)) {
      try {
        const existing = await findReturnByClientRequest(prisma, userId, clientRequestId);
        if (existing) {
          answerReplay(res, existing, incoming);
          return;
        }
      } catch (lookupError) {
        handleError(req, res, lookupError, 'Error al registrar la devolución');
        return;
      }
    }
    handleError(req, res, error, 'Error al registrar la devolución');
  }
};

/**
 * Anota qué respondió el proveedor (repuso, nota de crédito, no la reconoció).
 * La devolución no se edita: cada respuesta es un registro nuevo y la última
 * manda. No toca el stock.
 */
export const addSupplierReturnFollowup = async (req: Request, res: Response): Promise<void> => {
  try {
    const input = parseFollowupInput(req.body);
    const supplierReturn = await prisma.supplierReturn.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!supplierReturn) throw new AppError('Devolución no encontrada', 404);

    const followup = await prisma.supplierReturnFollowup.create({
      data: { returnId: supplierReturn.id, ...input, createdById: req.user!.id },
      select: followupsInclude.select,
    });
    res.status(201).json({ data: followup, message: 'Respuesta del proveedor anotada' });
  } catch (error) {
    handleError(req, res, error, 'Error al anotar la respuesta del proveedor');
  }
};
