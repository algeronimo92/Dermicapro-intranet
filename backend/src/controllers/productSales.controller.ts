import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../config/database';
import { ROLES } from '../constants/roles';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  SELLER_ROLES,
  StockShortageError,
  advanceCommissions,
  buildCommissionListWhere,
  buildSaleListWhere,
  formatSaleNumber,
  getCommissionPerUnit,
  isClientRequestConflict,
  parseIds,
  parseSaleInput,
  parseVoidReason,
  productSaleDbError,
  rejectCommission,
  sellProducts,
  voidProductSale,
} from '../services/productSales/productSales.service';

const userSummary = { select: { id: true, firstName: true, lastName: true } } as const;
const patientSummary = { select: { id: true, firstName: true, lastName: true, dni: true } } as const;

const toNumber = (value: Prisma.Decimal | null | undefined) => (value ? Number(value.toString()) : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

function handleError(req: Request, res: Response, error: unknown, fallback: string) {
  const known = productSaleDbError(error);
  if (known) error = known;
  if (error instanceof StockShortageError) {
    res.status(409).json({ error: error.message, shortages: error.shortages });
    return;
  }
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

const isAdmin = (req: Request) => req.user?.roleName === ROLES.ADMIN;

// ============================================
// Para vender
// ============================================

/** Productos que se pueden vender: de venta, activos y con precio (también los agotados, marcados). */
export const listSellableProducts = async (req: Request, res: Response): Promise<void> => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const products = await prisma.product.findMany({
      where: {
        kind: 'retail',
        isActive: true,
        salePrice: { gt: 0 },
        ...(search && {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { brand: { contains: search, mode: 'insensitive' } },
            { barcode: search },
          ],
        }),
      },
      select: {
        id: true, name: true, brand: true, presentation: true, category: true,
        salePrice: true, stock: true, photoUrl: true, barcode: true,
      },
      orderBy: { name: 'asc' },
      take: 300,
    });
    const commissionPerUnit = await getCommissionPerUnit(prisma);
    res.json({
      data: products.map(p => ({ ...p, salePrice: toNumber(p.salePrice) })),
      commissionPerUnit,
    });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los productos');
  }
};

/** Personal de cabina activo: a quién puede atribuir el admin una venta. */
export const listSellers = async (req: Request, res: Response): Promise<void> => {
  try {
    const users = await prisma.user.findMany({
      where: { isActive: true, role: { name: { in: [...SELLER_ROLES] } } },
      select: { id: true, firstName: true, lastName: true, role: { select: { name: true, displayName: true } } },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    res.json({ data: users });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener el personal');
  }
};

// ============================================
// Ventas
// ============================================

export const listSales = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = buildSaleListWhere((req.query ?? {}) as Record<string, unknown>);
    const active: Prisma.ProductSaleWhereInput = { AND: [where, { voidedAt: null }] };

    const [rows, total, totals, units, byMethod] = await Promise.all([
      prisma.productSale.findMany({
        where,
        include: {
          patient: patientSummary,
          seller: userSummary,
          items: { select: { quantity: true, product: { select: { name: true } } } },
          payments: { select: { method: true, amount: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.productSale.count({ where }),
      // Totales de todo el filtro (no sólo la página), sin las anuladas.
      prisma.productSale.aggregate({ where: active, _sum: { total: true }, _count: true }),
      prisma.productSaleItem.aggregate({ where: { sale: active }, _sum: { quantity: true } }),
      prisma.productSalePayment.groupBy({ by: ['method'], where: { sale: active }, _sum: { amount: true } }),
    ]);

    const data = rows.map(({ items, payments, clientRequestId: _clientRequestId, ...sale }) => ({
      ...sale,
      number: formatSaleNumber(sale.saleNumber),
      total: toNumber(sale.total),
      voided: sale.voidedAt !== null,
      unitCount: items.reduce((sum, item) => sum + item.quantity, 0),
      productNames: items.map(item => item.product.name),
      methods: [...new Set(payments.map(p => p.method))],
    }));

    res.json({
      data,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      totals: {
        sales: totals._count ?? 0,
        amount: round2(toNumber(totals._sum?.total)),
        units: units._sum?.quantity ?? 0,
        byMethod: byMethod.map(m => ({ method: m.method, amount: round2(toNumber(m._sum.amount)) })),
      },
    });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las ventas');
  }
};

async function loadSaleDetail(req: Request, id: string) {
  const sale = await prisma.productSale.findUnique({
    where: { id },
    include: {
      patient: patientSummary,
      seller: userSummary,
      createdBy: userSummary,
      voidedBy: userSummary,
      items: {
        select: {
          id: true, quantity: true, unitPrice: true, lineTotal: true,
          product: { select: { id: true, name: true, brand: true, presentation: true, photoUrl: true } },
          commission: { select: { id: true, amount: true, amountPerUnit: true, status: true } },
        },
        orderBy: { product: { name: 'asc' } },
      },
      payments: { select: { id: true, method: true, amount: true } },
    },
  });
  if (!sale) throw new AppError('Venta no encontrada', 404);
  // La comisión sólo la ven administración y quien la gana.
  const showCommission = isAdmin(req) || sale.sellerId === req.user!.id;
  const { clientRequestId: _clientRequestId, ...rest } = sale;
  return {
    ...rest,
    number: formatSaleNumber(sale.saleNumber),
    total: toNumber(sale.total),
    voided: sale.voidedAt !== null,
    items: sale.items.map(({ commission, ...item }) => ({
      ...item,
      unitPrice: toNumber(item.unitPrice),
      lineTotal: toNumber(item.lineTotal),
      ...(showCommission && {
        commission: commission
          ? { ...commission, amount: toNumber(commission.amount), amountPerUnit: toNumber(commission.amountPerUnit) }
          : null,
      }),
    })),
    payments: sale.payments.map(p => ({ ...p, amount: toNumber(p.amount) })),
  };
}

export const getSale = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ data: await loadSaleDetail(req, req.params.id) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener la venta');
  }
};

const findReplayed = (userId: string, clientRequestId: string) =>
  prisma.productSale.findFirst({
    where: { createdById: userId, clientRequestId },
    include: { items: { select: { productId: true, quantity: true } }, payments: { select: { method: true, amount: true } } },
  });

/** Misma venta = mismos productos, cantidades y pagos (sin importar el orden). */
function sameSale(
  existing: NonNullable<Awaited<ReturnType<typeof findReplayed>>>,
  incoming: ReturnType<typeof parseSaleInput>,
): boolean {
  const key = (pairs: string[]) => pairs.sort().join('|');
  const items = key(existing.items.map(i => `${i.productId}:${i.quantity}`)) === key(incoming.items.map(i => `${i.productId}:${i.quantity}`));
  const payments = key(existing.payments.map(p => `${p.method}:${Math.round(toNumber(p.amount) * 100)}`))
    === key(incoming.payments.map(p => `${p.method}:${p.cents}`));
  return items && payments;
}

export const createSale = async (req: Request, res: Response): Promise<void> => {
  const user = { id: req.user!.id, roleName: req.user!.roleName };
  let input: ReturnType<typeof parseSaleInput> | null = null;

  const answerReplay = async (): Promise<boolean> => {
    if (!input?.clientRequestId) return false;
    const existing = await findReplayed(user.id, input.clientRequestId);
    if (!existing) return false;
    if (!sameSale(existing, input)) {
      res.status(409).json({
        error: 'Esta venta ya se había registrado con otros productos, cantidades o pagos. Lo que cambiaste después no se guardó: revisa la venta registrada.',
        existingId: existing.id,
        replayMismatch: true,
      });
    } else {
      res.status(200).json({ data: await loadSaleDetail(req, existing.id), message: 'Esta venta ya estaba registrada', replayed: true });
    }
    return true;
  };

  try {
    input = parseSaleInput((req.body ?? {}) as Record<string, unknown>);
    // Si la respuesta anterior se perdió y la pantalla reintenta, no se vende dos veces.
    if (await answerReplay()) return;

    const sale = await prisma.$transaction(tx => sellProducts(tx, input!, user), { timeout: 30_000 });
    res.status(201).json({ data: await loadSaleDetail(req, sale.id), message: 'Venta registrada' });
  } catch (error) {
    // Dos envíos simultáneos con la misma clave: el segundo choca con el unique.
    if (isClientRequestConflict(error)) {
      try {
        if (await answerReplay()) return;
      } catch (replayError) {
        error = replayError;
      }
    }
    handleError(req, res, error, 'Error al registrar la venta');
  }
};

export const voidSale = async (req: Request, res: Response): Promise<void> => {
  try {
    const reason = parseVoidReason((req.body ?? {}).reason);
    await prisma.$transaction(tx => voidProductSale(tx, req.params.id, reason, req.user!.id), { timeout: 30_000 });
    res.json({ data: await loadSaleDetail(req, req.params.id), message: 'Venta anulada: el stock volvió al inventario' });
  } catch (error) {
    handleError(req, res, error, 'Error al anular la venta');
  }
};

// ============================================
// Comisiones por productos
// ============================================

export const listCommissions = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const where = buildCommissionListWhere((req.query ?? {}) as Record<string, unknown>, { id: req.user!.id, roleName: req.user!.roleName });

    const [rows, total, byStatus] = await Promise.all([
      prisma.productSaleCommission.findMany({
        where,
        include: {
          seller: userSummary,
          approvedBy: userSummary,
          paidBy: userSummary,
          saleItem: {
            select: {
              quantity: true,
              product: { select: { id: true, name: true } },
              sale: { select: { id: true, saleNumber: true, createdAt: true, voidedAt: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.productSaleCommission.count({ where }),
      prisma.productSaleCommission.groupBy({ by: ['status'], where, _sum: { amount: true }, _count: true }),
    ]);

    res.json({
      data: rows.map(({ saleItem, ...c }) => ({
        ...c,
        amount: toNumber(c.amount),
        amountPerUnit: toNumber(c.amountPerUnit),
        product: saleItem.product,
        sale: { ...saleItem.sale, number: formatSaleNumber(saleItem.sale.saleNumber) },
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      totals: Object.fromEntries(byStatus.map(s => [s.status, { count: s._count, amount: round2(toNumber(s._sum.amount)) }])),
    });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las comisiones');
  }
};

const advance = (to: 'approved' | 'paid') => async (req: Request, res: Response): Promise<void> => {
  try {
    const ids = parseIds((req.body ?? {}).ids);
    const count = await prisma.$transaction(tx => advanceCommissions(tx, ids, to, req.user!.id));
    res.json({ data: { count }, message: to === 'approved' ? 'Comisiones aprobadas' : 'Comisiones marcadas como pagadas' });
  } catch (error) {
    handleError(req, res, error, 'Error al actualizar las comisiones');
  }
};

export const approveCommissions = advance('approved');
export const payCommissions = advance('paid');

export const rejectProductCommission = async (req: Request, res: Response): Promise<void> => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (!reason) throw new AppError('Indica por qué se rechaza la comisión', 400);
    await prisma.$transaction(tx => rejectCommission(tx, req.params.id, reason));
    res.json({ message: 'Comisión rechazada' });
  } catch (error) {
    handleError(req, res, error, 'Error al rechazar la comisión');
  }
};
