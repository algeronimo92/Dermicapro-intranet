import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  PURCHASE_DOCUMENT_TYPES,
  attachInvoiceToPurchase,
  buildPurchaseListWhere,
  isClientRequestConflict,
  parseClientRequestId,
  parsePurchaseDate,
  parsePurchaseItems,
  purchaseDbError,
  registerPurchase,
} from '../services/inventory/purchases.service';
import { replayMismatch, sameLines } from '../utils/requestReplay';

const userSummary = { select: { id: true, firstName: true, lastName: true } } as const;

const invoiceSummary = {
  select: { id: true, documentType: true, series: true, number: true, issuerRuc: true, issuerName: true, issueDate: true, currency: true, total: true },
} as const;

function handleError(req: Request, res: Response, error: unknown, fallback: string) {
  const known = purchaseDbError(error);
  if (known) error = known;
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

// La factura de cada compra sólo se incluye si la persona puede ver Facturas
// (si no, leer registered_invoices fallaría por privilegios).
const canSeeInvoices = (req: Request) => Boolean(req.moduleAccess?.invoices.view);

export const listPurchases = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const withInvoice = canSeeInvoices(req);
    const where = buildPurchaseListWhere((req.query ?? {}) as Record<string, unknown>, withInvoice);

    const [rows, total, withoutInvoice, units] = await Promise.all([
      prisma.purchase.findMany({
        where,
        include: {
          createdBy: userSummary,
          items: { select: { quantity: true, product: { select: { name: true } } } },
          ...(withInvoice && { invoice: invoiceSummary }),
        },
        orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.purchase.count({ where }),
      // Totales de todo el filtro (no sólo de la página): qué entró en el periodo.
      prisma.purchase.count({ where: { AND: [where, { invoiceId: null }] } }),
      prisma.purchaseItem.aggregate({ where: { purchase: where }, _sum: { quantity: true } }),
    ]);

    const data = rows.map(({ items, clientRequestId: _clientRequestId, ...purchase }) => ({
      ...purchase,
      hasInvoice: purchase.invoiceId !== null,
      productCount: items.length,
      unitCount: items.reduce((sum, item) => sum + item.quantity, 0),
      productNames: items.slice(0, 3).map(item => item.product.name),
    }));

    res.json({
      data,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      totals: { purchases: total, units: units?._sum?.quantity ?? 0, withoutInvoice: withoutInvoice ?? 0 },
    });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las compras');
  }
};

/** El detalle de una compra tal como lo muestra la pantalla (GET y al adjuntar la factura). */
async function loadPurchaseDetail(req: Request, id: string) {
  const purchase = await prisma.purchase.findUnique({
    where: { id },
    include: {
      createdBy: userSummary,
      items: {
        select: {
          id: true,
          quantity: true,
          product: { select: { id: true, name: true, brand: true, presentation: true, photoUrl: true, stock: true } },
        },
        orderBy: { product: { name: 'asc' } },
      },
      ...(canSeeInvoices(req) && { invoice: invoiceSummary }),
    },
  });
  if (!purchase) throw new AppError('Compra no encontrada', 404);
  // El identificador del formulario es interno: no hace falta mandarlo.
  const { clientRequestId: _clientRequestId, ...rest } = purchase;
  return { ...rest, hasInvoice: purchase.invoiceId !== null };
}

export const getPurchase = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ data: await loadPurchaseDetail(req, req.params.id) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener la compra');
  }
};

/** La compra que ya registró este mismo formulario (reintento tras un corte), o null. */
const findReplayed = (userId: string, clientRequestId: string) =>
  prisma.purchase.findFirst({
    where: { createdById: userId, clientRequestId },
    include: { items: { select: { productId: true, quantity: true } } },
  });

/**
 * Responde al reintento: la compra ya registrada si trae lo mismo (productos,
 * cantidades y factura), o 409 si cambió algo (ver utils/requestReplay.ts).
 */
function answerReplay(
  res: Response,
  existing: NonNullable<Awaited<ReturnType<typeof findReplayed>>>,
  incoming: { items: { productId: string; quantity: number }[]; invoiceId: string | null },
) {
  const sameStock = sameLines(
    existing.items.map(i => ({ productId: i.productId, value: String(i.quantity) })),
    incoming.items.map(i => ({ productId: i.productId, value: String(i.quantity) })),
  );
  if (!sameStock) {
    res.status(409).json(replayMismatch('compra', existing.id));
    return;
  }
  // Mismos productos y cantidades: es la misma compra aunque la factura
  // difiera (se eligió después del corte, o alguien la adjuntó ya). Tratarlo
  // como «otra compra» empujaba a registrarla de nuevo y duplicar el stock.
  const { items: _items, clientRequestId: _clientRequestId, ...purchase } = existing;
  const invoicePending = incoming.invoiceId !== null && existing.invoiceId !== incoming.invoiceId;
  res.status(200).json({
    data: purchase,
    message: invoicePending
      ? 'Esta compra ya estaba registrada, sin la factura que elegiste: adjúntala desde su detalle.'
      : 'Esta compra ya estaba registrada',
    replayed: true,
  });
}

export const createPurchase = async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  let clientRequestId: string | null = null;
  let incoming: Parameters<typeof answerReplay>[2] | null = null;
  try {
    const body = req.body ?? {};
    clientRequestId = parseClientRequestId(body.clientRequestId);
    const items = parsePurchaseItems(body.items);
    const purchaseDate = parsePurchaseDate(body.purchaseDate);
    const invoiceId = typeof body.invoiceId === 'string' && body.invoiceId.trim() ? body.invoiceId.trim() : null;
    if (invoiceId && !canSeeInvoices(req)) throw new AppError('No tienes acceso a Facturas para ligar una factura', 403);
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      throw new AppError('La nota debe ser texto', 400);
    }
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 300) : null;
    incoming = { items, invoiceId };

    // Si la respuesta anterior se perdió (corte de señal) y la pantalla
    // reintenta, se devuelve la compra ya registrada sin volver a sumar stock.
    if (clientRequestId) {
      const existing = await findReplayed(userId, clientRequestId);
      if (existing) {
        answerReplay(res, existing, incoming);
        return;
      }
    }

    const purchase = await prisma.$transaction(
      tx => registerPurchase(tx, {
        purchaseDate,
        invoiceId,
        note,
        items,
        ...(clientRequestId && { clientRequestId }),
        // Las correspondencias se filtran al guardar (registerPurchase): una
        // mal formada se descarta, nunca impide registrar la compra.
        ...(invoiceId && Array.isArray(body.aliases) && { aliases: body.aliases }),
      }, userId),
      { timeout: 30_000 },
    );

    res.status(201).json({ data: purchase, message: 'Compra registrada' });
  } catch (error) {
    // Dos envíos simultáneos del mismo formulario: el segundo choca con el
    // unique de la clave, con el de la factura o con el aviso «ya está
    // ligada». Si la compra de esta clave ya existe, el reintento es un éxito.
    if (clientRequestId && incoming && (isClientRequestConflict(error) || purchaseDbError(error) || error instanceof AppError)) {
      try {
        const existing = await findReplayed(userId, clientRequestId);
        if (existing) {
          answerReplay(res, existing, incoming);
          return;
        }
      } catch (lookupError) {
        logUnexpectedError(req, lookupError);
      }
    }
    handleError(req, res, error, 'Error al registrar la compra');
  }
};

/** Liga la factura que llegó después a una compra registrada sin factura. */
export const attachPurchaseInvoice = async (req: Request, res: Response): Promise<void> => {
  try {
    const invoiceId = typeof req.body?.invoiceId === 'string' ? req.body.invoiceId.trim() : '';
    if (!invoiceId) throw new AppError('Elige la factura que quieres adjuntar', 400);
    if (!canSeeInvoices(req)) throw new AppError('No tienes acceso a Facturas para ligar una factura', 403);

    await prisma.$transaction(tx => attachInvoiceToPurchase(tx, req.params.id, invoiceId));
    res.json({ data: await loadPurchaseDetail(req, req.params.id), message: 'Factura adjuntada a la compra' });
  } catch (error) {
    handleError(req, res, error, 'Error al adjuntar la factura');
  }
};

/**
 * Cómo escribió cada proveedor (RUC) sus productos en facturas anteriores y
 * qué producto eligió la persona: la pantalla lo propone primero.
 */
export const listInvoiceAliases = async (req: Request, res: Response): Promise<void> => {
  try {
    const issuerRuc = typeof req.query.issuerRuc === 'string' ? req.query.issuerRuc.trim() : '';
    if (!/^\d{11}$/.test(issuerRuc)) throw new AppError('Indica un RUC de 11 dígitos', 400);
    const data = await prisma.productInvoiceAlias.findMany({
      where: { issuerRuc, product: { isActive: true } },
      select: { descriptionKey: true, productId: true },
      orderBy: { updatedAt: 'desc' },
      take: 2000,
    });
    res.json({ data });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los productos del proveedor');
  }
};

/**
 * Facturas y boletas de Productos que todavía no están ligadas a ninguna
 * compra. Las notas de crédito/débito no respaldan mercadería que entra.
 */
export const listAvailableInvoices = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!canSeeInvoices(req)) {
      res.json({ data: [] });
      return;
    }
    const data = await prisma.registeredInvoice.findMany({
      where: { category: 'products', purchase: null, documentType: { in: [...PURCHASE_DOCUMENT_TYPES] } },
      select: invoiceSummary.select,
      orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    });
    res.json({ data });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las facturas');
  }
};
