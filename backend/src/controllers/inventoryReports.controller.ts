import { Request, Response } from 'express';
import { Prisma, ProductCategory } from '@prisma/client';
import ExcelJS from 'exceljs';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import {
  CATEGORY_LABELS,
  KIND_LABELS,
  LOSS_REASON_LABELS,
  MOVEMENT_ORDER,
  MOVEMENT_PAGE_MAX,
  REASON_LABELS,
  RETURN_REASON_LABELS,
  clinicDateTimeText,
  displayDay,
  excelClinicDate,
  getCountDays,
  getInventoryPeople,
  getRotationReport,
  listAllMovements,
  movementInclude,
  movementWhere,
  parseCountDaysRange,
  parseKind,
  parseMovementQuery,
  parseReportRange,
  type MovementAccess,
  type RotationReport,
} from '../services/inventory/reports.service';

// Reportes de sólo lectura: nada aquí cambia stock. Lo que cada persona ve de
// compras, devoluciones y conteos depende de su acceso a esas pestañas.

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const EXPORT_BATCH = 500;

function handleError(req: Request, res: Response, error: unknown, fallback: string) {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  logUnexpectedError(req, error);
  res.status(500).json({ error: fallback });
}

function accessOf(req: Request): MovementAccess {
  const inventory = req.moduleAccess?.inventory;
  return {
    purchases: Boolean(inventory?.purchases),
    returns: Boolean(inventory?.returns),
    counts: Boolean(inventory?.counts),
  };
}

const fullName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();
const productText = (p: { name: string; brand: string | null; presentation: string | null }) =>
  [p.name, p.presentation].filter(Boolean).join(' · ');

/** Fila de título en negrita (las descargas dicen qué son y de cuándo). */
function addTitle(sheet: ExcelJS.Worksheet, lines: string[]) {
  lines.forEach((line, i) => {
    const row = sheet.addRow([line]);
    if (i === 0) row.font = { bold: true, size: 13 };
    else row.font = { italic: true, color: { argb: 'FF555555' } };
  });
  sheet.addRow([]);
}

interface Column { header: string; width: number; numFmt?: string }

function addHeader(sheet: ExcelJS.Worksheet, columns: Column[]) {
  columns.forEach((c, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = c.width;
  });
  const row = sheet.addRow(columns.map(c => c.header));
  row.font = { bold: true };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
  return row.number;
}

function addDataRow(sheet: ExcelJS.Worksheet, columns: Column[], values: unknown[]) {
  const row = sheet.addRow(values);
  columns.forEach((c, i) => { if (c.numFmt) row.getCell(i + 1).numFmt = c.numFmt; });
  return row;
}

async function sendWorkbook(res: Response, workbook: ExcelJS.Workbook, filename: string) {
  // Se arma completo antes de mandar cabeceras: si algo falla, llega un error
  // en vez de un archivo roto.
  const buffer = await workbook.xlsx.writeBuffer();
  res.attachment(filename);
  res.type(XLSX_TYPE);
  res.send(Buffer.from(buffer as ArrayBuffer));
}

// ============================================
// JSON
// ============================================

export const listPeople = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ data: await getInventoryPeople() });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener las personas');
  }
};

export const rotation = async (req: Request, res: Response): Promise<void> => {
  try {
    const range = parseReportRange(req.query.from, req.query.to);
    const kind = parseKind(req.query.kind);
    res.json({ data: await getRotationReport(range, { kind, withLoss: accessOf(req).counts }) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener la rotación de productos');
  }
};

export const countDays = async (req: Request, res: Response): Promise<void> => {
  try {
    const range = parseCountDaysRange(req.query.from, req.query.to);
    res.json({ data: await getCountDays(range) });
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los días con conteo');
  }
};

export const movements = async (req: Request, res: Response): Promise<void> => {
  try {
    const query = parseMovementQuery(req.query);
    const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
    const limit = Math.min(MOVEMENT_PAGE_MAX, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
    res.json(await listAllMovements(query, accessOf(req), page, limit));
  } catch (error) {
    handleError(req, res, error, 'Error al obtener los movimientos');
  }
};

// ============================================
// Excel
// ============================================

const PRODUCT_COLUMNS: Column[] = [
  { header: 'Producto', width: 36 },
  { header: 'Marca', width: 20 },
  { header: 'Presentación', width: 16 },
  { header: 'Tipo', width: 18 },
  { header: 'Categoría', width: 22 },
  { header: 'Código de barras', width: 18 },
  { header: 'Stock', width: 10, numFmt: '0' },
  { header: 'Stock mínimo', width: 14, numFmt: '0' },
  { header: 'Stock objetivo', width: 14, numFmt: '0' },
  { header: 'En alerta', width: 11 },
  { header: 'Estado', width: 11 },
];

export function productsWhere(query: Request['query']): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = {};
  if (query.includeInactive !== 'true') where.isActive = true;
  const kind = parseKind(query.kind);
  if (kind) where.kind = kind;
  const { category } = query;
  if (category !== undefined && category !== '') {
    if (typeof category !== 'string' || !(Object.values(ProductCategory) as string[]).includes(category)) {
      throw new AppError('La categoría no es válida', 400);
    }
    where.category = category as ProductCategory;
  }
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  if (search) {
    // Igual que la lista de Productos, para que el archivo tenga lo que se ve.
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { brand: { contains: search, mode: 'insensitive' } },
      { presentation: { contains: search, mode: 'insensitive' } },
      { barcode: search },
    ];
  }
  return where;
}

export async function buildProductsWorkbook(where: Prisma.ProductWhereInput, now = new Date()) {
  const products = await prisma.product.findMany({
    where,
    select: {
      name: true, brand: true, presentation: true, kind: true, category: true, barcode: true,
      stock: true, minStock: true, targetStock: true, isActive: true,
    },
    orderBy: [{ brand: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  });
  const at = clinicDateTimeText(now);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Stock');
  addTitle(sheet, [
    'Stock de inventario',
    `Stock a la fecha y hora de la descarga: ${at.display} (no es un cierre histórico).`,
  ]);
  const headerRow = addHeader(sheet, PRODUCT_COLUMNS);
  for (const p of products) {
    addDataRow(sheet, PRODUCT_COLUMNS, [
      p.name, p.brand ?? '', p.presentation ?? '', KIND_LABELS[p.kind], CATEGORY_LABELS[p.category], p.barcode ?? '',
      p.stock, p.minStock, p.targetStock ?? '', p.stock <= p.minStock ? 'Sí' : 'No', p.isActive ? 'Activo' : 'Inactivo',
    ]);
  }
  sheet.views = [{ state: 'frozen', ySplit: headerRow }];
  return { workbook, filename: `inventario-${at.day}-${at.time.replace(':', '')}.xlsx` };
}

export const exportProducts = async (req: Request, res: Response): Promise<void> => {
  try {
    const { workbook, filename } = await buildProductsWorkbook(productsWhere(req.query));
    await sendWorkbook(res, workbook, filename);
  } catch (error) {
    handleError(req, res, error, 'Error al descargar el inventario');
  }
};

const COUNT_COLUMNS: Column[] = [
  { header: 'Producto', width: 36 },
  { header: 'Marca', width: 20 },
  { header: 'Presentación', width: 16 },
  { header: 'Sistema', width: 10, numFmt: '0' },
  { header: 'Contado', width: 10, numFmt: '0' },
  { header: 'Diferencia', width: 11, numFmt: '+0;-0;0' },
  { header: 'Baja con motivo', width: 16, numFmt: '0' },
  { header: 'Motivo de la baja', width: 26 },
  { header: 'Nota de la baja', width: 30 },
];

export async function buildCountWorkbook(countId: string) {
  const count = await prisma.stockCount.findUnique({
    where: { id: countId },
    select: {
      createdAt: true,
      note: true,
      createdBy: { select: { firstName: true, lastName: true } },
      items: {
        select: {
          expectedStock: true, countedStock: true, lossQuantity: true, lossReason: true, lossNote: true,
          product: { select: { name: true, brand: true, presentation: true } },
        },
      },
    },
  });
  if (!count) throw new AppError('Conteo no encontrado', 404);

  const at = clinicDateTimeText(count.createdAt);
  const items = [...count.items].sort((a, b) =>
    (a.product.brand ?? '').localeCompare(b.product.brand ?? '', 'es') || a.product.name.localeCompare(b.product.name, 'es'));
  const shortage = items.reduce((sum, i) => sum + Math.max(0, i.expectedStock - i.countedStock), 0);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Conteo');
  addTitle(sheet, [
    `Conteo de inventario del ${at.display}`,
    `Registrado por ${fullName(count.createdBy)} · ${items.length} productos · faltaron ${shortage} unidades`,
    ...(count.note ? [`Nota: ${count.note}`] : []),
  ]);
  const headerRow = addHeader(sheet, COUNT_COLUMNS);
  for (const i of items) {
    addDataRow(sheet, COUNT_COLUMNS, [
      i.product.name, i.product.brand ?? '', i.product.presentation ?? '',
      i.expectedStock, i.countedStock, i.countedStock - i.expectedStock,
      i.lossQuantity ?? '', i.lossReason ? LOSS_REASON_LABELS[i.lossReason] : '', i.lossNote ?? '',
    ]);
  }
  sheet.views = [{ state: 'frozen', ySplit: headerRow }];
  return { workbook, filename: `conteo-${at.day}-${at.time.replace(':', '')}.xlsx` };
}

export const exportCount = async (req: Request, res: Response): Promise<void> => {
  try {
    const { workbook, filename } = await buildCountWorkbook(req.params.id);
    await sendWorkbook(res, workbook, filename);
  } catch (error) {
    handleError(req, res, error, 'Error al descargar el conteo');
  }
};

const ROTATION_COLUMNS: Column[] = [
  { header: 'Producto', width: 36 },
  { header: 'Marca', width: 20 },
  { header: 'Presentación', width: 16 },
  { header: 'Tipo', width: 18 },
  { header: 'Stock actual', width: 12, numFmt: '0' },
  { header: 'Stock mínimo', width: 13, numFmt: '0' },
  { header: 'Salió (según conteos)', width: 20, numFmt: '0' },
  { header: 'Bajas con motivo', width: 16, numFmt: '0' },
  { header: 'Comprado', width: 11, numFmt: '0' },
  { header: 'Devuelto al proveedor', width: 20, numFmt: '0' },
  { header: 'Veces que se agotó', width: 18, numFmt: '0' },
  { header: 'Días en 0', width: 10, numFmt: '0' },
  { header: 'Último movimiento', width: 18, numFmt: 'dd/mm/yyyy hh:mm' },
];

export function buildRotationWorkbook(report: RotationReport, withLoss: boolean) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Rotación');
  addTitle(sheet, [
    `Rotación de productos del ${displayDay(report.from)} al ${displayDay(report.to)}`,
    'Lo que salió es lo que los conteos encontraron de menos (el inventario no registra ventas ni usos).',
    report.countsInPeriod === 0
      ? 'No hubo conteos en el periodo: no se sabe qué salió.'
      : `Conteos en el periodo: ${report.countsInPeriod}.`,
    ...(withLoss ? [] : ['Las bajas con motivo están incluidas en «Salió»: ver el detalle requiere acceso a Conteos.']),
    '«Días en 0» según el sistema: depende de cuándo se registró cada compra.',
  ]);
  const headerRow = addHeader(sheet, ROTATION_COLUMNS);
  const rows = [...report.rows].sort((a, b) => b.usedUnits - a.usedUnits || a.name.localeCompare(b.name, 'es'));
  for (const r of rows) {
    addDataRow(sheet, ROTATION_COLUMNS, [
      r.name, r.brand ?? '', r.presentation ?? '', KIND_LABELS[r.kind], r.stock, r.minStock,
      r.usedUnits, withLoss ? r.lossUnits : '', r.purchasedUnits, r.returnedUnits, r.stockoutEvents, r.stockoutDays,
      r.lastMovementAt ? excelClinicDate(r.lastMovementAt) : '',
    ]);
  }
  sheet.views = [{ state: 'frozen', ySplit: headerRow }];
  return { workbook, filename: `rotacion-${report.from}-a-${report.to}.xlsx` };
}

export const exportRotation = async (req: Request, res: Response): Promise<void> => {
  try {
    const range = parseReportRange(req.query.from, req.query.to);
    const kind = parseKind(req.query.kind);
    const withLoss = accessOf(req).counts;
    const report = await getRotationReport(range, { kind, withLoss });
    const { workbook, filename } = buildRotationWorkbook(report, withLoss);
    await sendWorkbook(res, workbook, filename);
  } catch (error) {
    handleError(req, res, error, 'Error al descargar la rotación');
  }
};

/** Texto de la columna «Referencia»: de qué compra, devolución o conteo salió el movimiento. */
export function movementReference(m: {
  purchaseItem?: { purchaseId: string } | null;
  // La forma exacta depende de qué incluyó movementInclude (según el acceso).
  supplierReturnItem?: { reason: string | null; supplierReturn?: { reason: string } } | null;
  stockCountItem?: { lossQuantity?: number | null; lossReason?: string | null } | null;
}): string {
  if (m.purchaseItem) return 'Compra';
  if (m.supplierReturnItem) {
    const reason = m.supplierReturnItem.reason ?? m.supplierReturnItem.supplierReturn?.reason;
    return reason ? `Devolución: ${RETURN_REASON_LABELS[reason] ?? reason}` : 'Devolución';
  }
  if (m.stockCountItem) {
    const { lossQuantity, lossReason } = m.stockCountItem;
    return lossQuantity && lossReason
      ? `Conteo: ${lossQuantity} de baja (${LOSS_REASON_LABELS[lossReason as keyof typeof LOSS_REASON_LABELS] ?? lossReason})`
      : 'Conteo';
  }
  return '';
}

/**
 * Movimientos del rango en Excel. Puede ser largo: se escribe en streaming,
 * de 500 en 500, dentro de una transacción REPEATABLE READ para que el
 * archivo sea una sola foto aunque entren movimientos mientras se descarga.
 */
export const exportMovements = async (req: Request, res: Response): Promise<void> => {
  let query;
  try {
    // Validar antes de mandar cabeceras: un filtro mal escrito es un error, no un archivo vacío.
    query = parseMovementQuery(req.query);
  } catch (error) {
    handleError(req, res, error, 'Error al descargar los movimientos');
    return;
  }
  const access = accessOf(req);
  const where = movementWhere(query);
  const include = movementInclude(access);

  res.attachment(`movimientos-${query.range.from}-a-${query.range.to}.xlsx`);
  res.type(XLSX_TYPE);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
  const sheet = workbook.addWorksheet('Movimientos');
  sheet.columns = [
    { header: 'Fecha y hora', key: 'createdAt', width: 18, style: { numFmt: 'dd/mm/yyyy hh:mm' } },
    { header: 'Producto', key: 'product', width: 36 },
    { header: 'Marca', key: 'brand', width: 20 },
    { header: 'Tipo', key: 'type', width: 10 },
    { header: 'Motivo', key: 'reason', width: 24 },
    { header: 'Cantidad', key: 'quantity', width: 10, style: { numFmt: '+0;-0;0' } },
    { header: 'Stock después', key: 'stockAfter', width: 14 },
    { header: 'Registrado por', key: 'createdBy', width: 24 },
    { header: 'Referencia', key: 'reference', width: 34 },
    { header: 'Nota', key: 'note', width: 30 },
  ];
  sheet.getRow(1).font = { bold: true };
  let cursor: { id: string } | undefined;
  try {
    await prisma.$transaction(async tx => {
      while (!res.destroyed) {
        const rows = await tx.inventoryMovement.findMany({
          where, include, orderBy: MOVEMENT_ORDER, cursor, skip: cursor ? 1 : 0, take: EXPORT_BATCH,
        });
        for (const m of rows) {
          sheet.addRow({
            createdAt: excelClinicDate(m.createdAt),
            product: productText(m.product),
            brand: m.product.brand ?? '',
            type: m.type === 'in' ? 'Entrada' : 'Salida',
            reason: REASON_LABELS[m.reason],
            quantity: m.type === 'in' ? m.quantity : -m.quantity,
            stockAfter: m.stockAfter,
            createdBy: fullName(m.createdBy),
            reference: movementReference(m),
            note: m.note ?? '',
          }).commit();
        }
        if (rows.length < EXPORT_BATCH) break;
        cursor = { id: rows[rows.length - 1].id };
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
    await workbook.commit();
  } catch (error) {
    if (!res.headersSent) {
      res.removeHeader('Content-Disposition');
      handleError(req, res, error, 'Error al descargar los movimientos');
      return;
    }
    logUnexpectedError(req, error);
    res.destroy();
  }
};
