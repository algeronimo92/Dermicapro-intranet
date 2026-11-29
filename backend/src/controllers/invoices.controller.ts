import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../config/database';
import { dbRoleContext } from '../config/dbRoleContext';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { hasMagicBytes } from '../middlewares/upload';
import { invoiceAttachmentStorage } from '../services/invoice-attachment-storage';
import ExcelJS from 'exceljs';
import { processInvoiceObjectDeletions, queueInvoiceObjectDeletions } from '../services/invoice-object-cleanup.service';
import {
  getInvoiceReport, invoiceCategories, invoiceDate, invoiceDocumentTypes, invoiceWhere, normalizeNumber, normalizeSeries,
  numberKeyOf, parseInvoiceQuery,
} from '../services/invoice-report.service';
import { ROLES } from '../constants/roles';
import { GeminiError, isConfigurationFailure } from '../services/integrations/gemini.client';
import { invoiceAiAvailable, StoredKeyUnreadableError } from '../services/integrations/invoiceAi.service';
import { extractInvoice, prepareFilesForReading } from '../services/integrations/invoiceExtraction.service';

/** La clínica: cliente de todas las facturas que se registran (y RUC con el que se compara lo leído con IA). */
export const invoiceCustomer = {
  customerDocument: '20615564819',
  customerName: 'CENTRO AVANZADO DE REJUVENECIMIENTO FACIAL Y TECNOESTETICA S.A.C.',
  customerAddress: 'Av. Víctor Larco Herrera Nro. 877, Urb. Vista Alegre, La Libertad – Trujillo – Víctor Larco Herrera',
};

const amount = z.string().trim().regex(
  /^(?:\d{1,10}(?:\.\d{1,2})?|\.\d{1,2})$/,
  'Ingresa un importe válido con hasta dos decimales',
);

const invoiceInput = z.object({
  documentType: z.enum(invoiceDocumentTypes),
  issuerRuc: z.string().trim().regex(/^\d{11}$/, 'El RUC debe tener 11 dígitos'),
  issuerName: z.string().trim().min(1).max(200),
  issueDate: invoiceDate,
  issueTime: z.union([z.iso.time({ precision: -1 }), z.literal('')]).optional(),
  currency: z.enum(['PEN', 'USD']).default('PEN'),
  taxableSubtotal: amount,
  discount: z.union([amount, z.literal('')]).optional(),
  tax: amount,
  total: amount,
  paymentCondition: z.enum(['Contado', 'Crédito']).default('Contado'),
  category: z.enum(invoiceCategories).optional(),
});

/**
 * Tipos de factura que la persona puede ver y registrar. Inventario sólo maneja
 * las de Productos; PostgreSQL lo hace cumplir con la política de filas de
 * registered_invoices (ver la migración add_inventory_purchases).
 */
function allowedCategories(req: Request): readonly (typeof invoiceCategories)[number][] {
  return req.user?.roleName === ROLES.INVENTORY ? ['products'] : invoiceCategories;
}

function resolveCategory(req: Request, requested: (typeof invoiceCategories)[number] | undefined) {
  const allowed = allowedCategories(req);
  const category = requested ?? (allowed.length === 1 ? allowed[0] : 'treatments');
  if (!allowed.includes(category)) throw new AppError('Solo puedes registrar facturas de Productos', 403);
  return category;
}

/**
 * Lo que ve quien registra cuando la lectura con IA falla por configuración
 * (clave, permisos, modelo): no puede abrir Configuración -> Integraciones,
 * así que sólo se le pide avisar. El detalle lo ve el admin en esa pantalla.
 */
export const AI_UNAVAILABLE_FOR_STAFF = 'La lectura con IA no está disponible. Avisa al administrador y llena los datos a mano.';

const LINKED_TO_PURCHASE = 'Esta factura está ligada a una compra de inventario: no se puede eliminar.';

type DocumentNumber = { series: string | null; number: string | null; numberKey: string | null };
type DocumentKey = { issuerRuc: string; documentType: string; series: string; numberKey: string };

const blank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * Serie y número del cuerpo. undefined si no vinieron (al editar se conservan
 * los actuales); los dos vacíos los borran. Van juntos o ninguno: sólo con los
 * dos el índice único puede detectar una factura registrada dos veces.
 */
export function parseDocumentNumber(body: Record<string, unknown> | undefined): DocumentNumber | undefined {
  const rawSeries = body?.series;
  const rawNumber = body?.number;
  if (rawSeries === undefined && rawNumber === undefined) return undefined;
  if ((!blank(rawSeries) && typeof rawSeries !== 'string') || (!blank(rawNumber) && typeof rawNumber !== 'string')) {
    throw new AppError('Revisa la serie y el número del comprobante', 400);
  }
  if (blank(rawSeries) && blank(rawNumber)) return { series: null, number: null, numberKey: null };
  if (blank(rawSeries) || blank(rawNumber)) {
    throw new AppError('Escribe la serie y el número del comprobante, o deja los dos vacíos', 400);
  }
  const series = normalizeSeries(rawSeries);
  if (!series) throw new AppError('La serie debe tener de 1 a 4 letras o dígitos (ej. F001)', 400);
  const number = normalizeNumber(rawNumber);
  if (!number) throw new AppError('El número del comprobante debe tener solo dígitos (hasta 10)', 400);
  return { series, number, numberKey: numberKeyOf(number) };
}

/**
 * Lecturas que el rol de la persona podría no tener (purchases): sólo se
 * pregunta si existe, como dueño de la base. Prisma es perezoso: se espera
 * DENTRO del contexto.
 */
const asOwner = <T>(query: () => PromiseLike<T>): Promise<T> =>
  dbRoleContext.run({ dbRole: null }, async () => await query());

const linkedPurchase = (invoiceId: string) =>
  asOwner(() => prisma.purchase.findFirst({ where: { invoiceId }, select: { id: true } }));

class DuplicateInvoiceError extends AppError {
  constructor(message: string, readonly existingId?: string) {
    super(message, 409);
  }
}

const documentKeyOf = (fields: { issuerRuc: string; documentType: string }, number: DocumentNumber): DocumentKey | null =>
  number.series && number.numberKey
    ? { issuerRuc: fields.issuerRuc, documentType: fields.documentType, series: number.series, numberKey: number.numberKey }
    : null;

/**
 * Comprobante ya registrado con el mismo emisor, tipo, serie y número. Se
 * busca con el rol de la persona: si la política de filas no le deja verlo
 * (inventario sólo ve las de Productos), el aviso no da datos de la otra.
 */
async function findDuplicate(key: DocumentKey, excludeId?: string): Promise<DuplicateInvoiceError | null> {
  const existing = await prisma.registeredInvoice.findFirst({
    where: { ...key, ...(excludeId && { id: { not: excludeId } }) },
    select: { id: true, documentType: true, series: true, number: true, issuerName: true },
  });
  if (!existing) return null;
  return new DuplicateInvoiceError(
    `Ese comprobante ya está registrado: ${existing.documentType} ${existing.series}-${existing.number} de ${existing.issuerName.replace(/\.+$/, '')}.`,
    existing.id,
  );
}

/** Para el P2002 del índice: si la persona no puede ver la otra, aviso sin datos. */
async function duplicateAfterConflict(key: DocumentKey, excludeId?: string): Promise<DuplicateInvoiceError> {
  return await findDuplicate(key, excludeId) ?? new DuplicateInvoiceError('Este comprobante ya está registrado.');
}

/** El único índice único de registered_invoices (además del id) es el del comprobante. */
const isDuplicateDocument = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** 409 con existingId en el cuerpo (el errorHandler genérico sólo manda `error`). */
function sendDuplicate(res: Response, error: DuplicateInvoiceError) {
  res.status(409).json({ error: error.message, ...(error.existingId && { existingId: error.existingId }) });
}

/** El trigger de la base impide que una factura ligada a una compra deje de ser de Productos. */
function categoryLockedError(error: unknown) {
  return error instanceof Error && error.message.includes('INVOICE_CATEGORY_LOCKED')
    ? new AppError('Esta factura está ligada a una compra de inventario: debe seguir siendo de Productos', 409)
    : null;
}

const revisionInput = z.union([
  z.number(),
  z.string().regex(/^\d+$/).transform(Number),
]).pipe(z.number().int().min(0).max(2147483646));

function parseRevision(req: Request): number {
  const parsed = revisionInput.safeParse(req.body?.revision);
  if (!parsed.success) throw new AppError('Recarga el comprobante antes de guardar los cambios', 400);
  return parsed.data;
}

const summarySelect = {
  id: true,
  documentType: true,
  issuerRuc: true,
  issuerName: true,
  issueDate: true,
  series: true,
  number: true,
  currency: true,
  total: true,
  category: true,
  _count: { select: { attachments: true } },
} satisfies Prisma.RegisteredInvoiceSelect;

const detailSelect = {
  ...summarySelect,
  customerDocument: true,
  customerName: true,
  customerAddress: true,
  issueTime: true,
  taxableSubtotal: true,
  discount: true,
  tax: true,
  paymentCondition: true,
  revision: true,
  createdBy: { select: { firstName: true, lastName: true } },
  attachments: { select: { id: true, fileName: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.RegisteredInvoiceSelect;

type UploadedObject = { key: string; versionId?: string | null };

async function removeUploadedObjects(req: Request, objects: UploadedObject[]) {
  try {
    // Como dueño: invoice_object_deletions no tiene GRANT para quien registra
    // facturas, y sin esto sus adjuntos quedaban huérfanos en MinIO.
    await asOwner(() => queueInvoiceObjectDeletions(prisma, objects));
    void processInvoiceObjectDeletions();
  } catch (error) {
    logUnexpectedError(req, error);
  }
}

export async function getInvoiceDefaults(req: Request, res: Response): Promise<void> {
  // aiAvailable: el formulario ofrece «Leer datos de la factura» sólo si el
  // admin configuró la integración (Configuración -> Integraciones).
  // storageAvailable: sin MinIO la lectura funciona igual, pero el formulario
  // avisa antes que la foto no quedará guardada y guarda sin ella.
  res.json({
    ...invoiceCustomer,
    categories: allowedCategories(req),
    aiAvailable: await invoiceAiAvailable(),
    storageAvailable: !!invoiceAttachmentStorage,
  });
}

/**
 * Lee con IA las fotos o el PDF de un comprobante (hasta 5 archivos, en orden:
 * las páginas de un mismo comprobante) y devuelve sus datos para llenar el
 * formulario. No guarda nada: la persona revisa y recién registra.
 */
export async function extractInvoiceData(req: Request, res: Response): Promise<void> {
  const files = prepareFilesForReading(req.files as Express.Multer.File[] | undefined);
  try {
    const run = await extractInvoice(files, invoiceCustomer.customerDocument, { requestId: req.id, userId: req.user?.id });
    res.json({
      fields: run.fields,
      documentNumber: run.documentNumber,
      items: run.items,
      warnings: run.warnings,
      readFiles: run.readFiles,
      itemsDiscarded: run.itemsDiscarded,
    });
  } catch (error) {
    if ((error instanceof GeminiError && isConfigurationFailure(error.reason)) || error instanceof StoredKeyUnreadableError) {
      throw new AppError(AI_UNAVAILABLE_FOR_STAFF, 503);
    }
    throw error;
  }
}

export async function listInvoices(req: Request, res: Response): Promise<void> {
  const query = parseInvoiceQuery(req.query);
  const where = invoiceWhere(query);
  const limit = 20;
  const [data, total] = await prisma.$transaction([
    prisma.registeredInvoice.findMany({
      select: summarySelect,
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * limit,
      take: limit,
    }),
    prisma.registeredInvoice.count({ where }),
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  res.json({ data, total, totalPages: Math.max(1, Math.ceil(total / limit)) });
}

export async function invoiceReport(req: Request, res: Response): Promise<void> {
  res.json(await getInvoiceReport(parseInvoiceQuery(req.query)));
}

export async function exportInvoices(req: Request, res: Response): Promise<void> {
  const query = parseInvoiceQuery(req.query);
  const where = { ...invoiceWhere(query), createdAt: { lte: new Date() } };
  res.attachment('facturas.xlsx');
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
  const sheet = workbook.addWorksheet('Facturas');
  sheet.columns = [
    { header: 'Tipo de factura', key: 'category', width: 16 },
    { header: 'Tipo de documento', key: 'documentType', width: 22 },
    { header: 'Serie', key: 'series', width: 10 },
    { header: 'Número', key: 'number', width: 14 },
    { header: 'RUC emisor', key: 'issuerRuc', width: 16 },
    { header: 'Razón social emisor', key: 'issuerName', width: 40 },
    { header: 'Fecha de emisión', key: 'issueDate', width: 18, style: { numFmt: 'dd/mm/yyyy' } },
    { header: 'Moneda', key: 'currency', width: 12 },
    { header: 'Subtotal gravado', key: 'taxableSubtotal', width: 20, style: { numFmt: '#,##0.00' } },
    { header: 'Descuento', key: 'discount', width: 16, style: { numFmt: '#,##0.00' } },
    { header: 'IGV', key: 'tax', width: 16, style: { numFmt: '#,##0.00' } },
    { header: 'Total', key: 'total', width: 18, style: { numFmt: '#,##0.00' } },
    { header: 'Condición de pago', key: 'paymentCondition', width: 22 },
    { header: 'Cantidad de adjuntos', key: 'attachmentCount', width: 22 },
  ];
  sheet.getRow(1).font = { bold: true };
  let cursor: { id: string } | undefined;
  try {
    // Mantener una sola vista del registro aunque se editen o eliminen facturas durante la exportación.
    await prisma.$transaction(async tx => {
      while (!res.destroyed) {
        const rows = await tx.registeredInvoice.findMany({
          where,
          select: {
            ...summarySelect, taxableSubtotal: true, discount: true, tax: true, paymentCondition: true,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          cursor,
          skip: cursor ? 1 : 0,
          take: 500,
        });
        for (const row of rows) {
          sheet.addRow({
            ...row,
            category: row.category === 'products' ? 'Productos' : 'Tratamientos',
            series: row.series ?? '',
            number: row.number ?? '',
            taxableSubtotal: row.taxableSubtotal.toNumber(),
            discount: row.discount?.toNumber() ?? 0,
            tax: row.tax.toNumber(),
            total: row.total.toNumber(),
            paymentCondition: row.paymentCondition === 'Contado' ? 'Al contado' : row.paymentCondition,
            attachmentCount: row._count.attachments,
          }).commit();
        }
        if (rows.length < 500) break;
        cursor = { id: rows[rows.length - 1].id };
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
    await workbook.commit();
  } catch (error) {
    if (!res.headersSent) throw error;
    logUnexpectedError(req, error);
    res.destroy();
  }
}

function parseInvoiceData(req: Request) {
  const input = invoiceInput.safeParse(req.body);
  if (!input.success) {
    const issue = input.error.issues[0];
    const fieldErrors: Partial<Record<keyof z.infer<typeof invoiceInput>, string>> = {
      issuerName: 'Ingresa la razón social del emisor (hasta 200 caracteres)',
      documentType: 'Selecciona un tipo de documento válido',
      issueDate: 'Ingresa una fecha de emisión válida',
      issueTime: 'Ingresa una hora de emisión válida',
      currency: 'Selecciona una moneda válida',
      paymentCondition: 'Selecciona una condición de pago válida',
    };
    const field = issue.path[0] as keyof z.infer<typeof invoiceInput>;
    throw new AppError(fieldErrors[field] ?? issue.message, 400);
  }

  return input.data;
}

async function uploadInvoiceAttachments(req: Request, invoiceId: string) {
  const files = (req.files ?? []) as Express.Multer.File[];
  const validatedFiles = files.map(file => {
    if (!hasMagicBytes(file.buffer, file.mimetype)) {
      throw new AppError('El contenido de un adjunto no coincide con su tipo de archivo', 400);
    }
    return {
      fileName: file.originalname.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) || 'comprobante',
      mimeType: file.mimetype,
      buffer: file.buffer,
    };
  });
  const storage = invoiceAttachmentStorage;
  if (!storage && validatedFiles.length > 0) {
    throw new AppError('Almacenamiento de adjuntos no disponible', 503);
  }

  const uploadedObjects: UploadedObject[] = [];
  const attachments: Prisma.RegisteredInvoiceAttachmentCreateWithoutInvoiceInput[] = [];

  try {
    if (storage) {
      for (const { buffer, ...file } of validatedFiles) {
        const object: UploadedObject = { key: `facturas/${invoiceId}/${randomUUID()}` };
        uploadedObjects.push(object);
        const uploaded = await storage.upload(object.key, buffer, file.mimeType);
        object.versionId = uploaded.versionId;
        attachments.push({ ...file, objectKey: object.key });
      }
    }
  } catch (error) {
    await removeUploadedObjects(req, uploadedObjects);
    logUnexpectedError(req, error);
    throw new AppError('No se pudieron guardar los adjuntos. Intenta nuevamente.', 502);
  }

  return { uploadedObjects, attachments };
}

export async function createInvoice(req: Request, res: Response): Promise<void> {
  const { issueDate, issueTime, discount, category, ...fields } = parseInvoiceData(req);
  const documentNumber = parseDocumentNumber(req.body) ?? { series: null, number: null, numberKey: null };
  const resolvedCategory = resolveCategory(req, category);
  const documentKey = documentKeyOf(fields, documentNumber);
  // Antes de subir adjuntos: si ya está registrado, no hay nada que subir.
  const duplicate = documentKey && await findDuplicate(documentKey);
  if (duplicate) return sendDuplicate(res, duplicate);
  const invoiceId = randomUUID();
  const { uploadedObjects, attachments } = await uploadInvoiceAttachments(req, invoiceId);

  try {
    const invoice = await prisma.registeredInvoice.create({
      data: {
        id: invoiceId,
        ...fields,
        ...documentNumber,
        ...invoiceCustomer,
        category: resolvedCategory,
        issueDate: new Date(issueDate),
        issueTime: issueTime || null,
        discount: discount || null,
        createdById: req.user!.id,
        attachments: { create: attachments },
      },
      select: { id: true },
    });
    res.status(201).json(invoice);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2003', 'P2004'].includes(error.code)) {
      await removeUploadedObjects(req, uploadedObjects);
      // Otra persona registró el mismo comprobante entre la revisión y el guardado,
      // o existe uno que la política de filas no le deja ver.
      if (isDuplicateDocument(error) && documentKey) return sendDuplicate(res, await duplicateAfterConflict(documentKey));
    } else if (uploadedObjects.length) {
      // Si el resultado del commit es incierto, conservar los objetos evita romper un registro confirmado.
      console.warn(JSON.stringify({ event: 'invoice_attachment_commit_uncertain', invoice_id: invoiceId, request_id: req.id }));
    }
    throw error;
  }
}

export async function getInvoice(req: Request, res: Response): Promise<void> {
  const invoice = await prisma.registeredInvoice.findUnique({
    where: { id: req.params.id },
    select: detailSelect,
  });
  if (!invoice) throw new AppError('Comprobante no encontrado', 404);
  res.json(invoice);
}

export async function updateInvoice(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const revision = parseRevision(req);
  const { issueDate, issueTime, discount, category, ...fields } = parseInvoiceData(req);
  const requestedNumber = parseDocumentNumber(req.body);
  // Sin tipo en la petición se conserva el actual.
  if (category) resolveCategory(req, category);
  const current = await prisma.registeredInvoice.findUnique({
    where: { id },
    select: {
      revision: true, documentType: true, series: true, number: true, numberKey: true,
      attachments: { select: { id: true, objectKey: true } },
    },
  });
  if (!current) throw new AppError('Comprobante no encontrado', 404);
  if (current.revision !== revision) throw new AppError('El comprobante cambió. Recárgalo antes de editarlo.', 409);
  // Sin serie ni número en la petición se conservan los actuales.
  const documentKey = documentKeyOf(fields, requestedNumber ?? {
    series: current.series ?? null, number: current.number ?? null, numberKey: current.numberKey ?? null,
  });
  // Una compra sólo se respalda con Factura o Boleta: la que ya respalda una no
  // puede volverse nota de crédito o débito (dejaría stock sumado por una nota).
  if (!['Factura', 'Boleta'].includes(fields.documentType) && fields.documentType !== current.documentType &&
      await linkedPurchase(id)) {
    throw new AppError('Esta factura está ligada a una compra de inventario: debe seguir siendo Factura o Boleta.', 409);
  }
  const duplicate = documentKey && await findDuplicate(documentKey, id);
  if (duplicate) return sendDuplicate(res, duplicate);

  let retainedIds: string[] = current.attachments.map(file => file.id);
  if (req.body.retainedAttachmentIds !== undefined) {
    let value: unknown;
    try { value = JSON.parse(req.body.retainedAttachmentIds); } catch { value = null; }
    const parsed = z.array(z.string().min(1)).max(5).safeParse(value);
    if (!parsed.success || new Set(parsed.data).size !== parsed.data.length ||
        parsed.data.some(fileId => !current.attachments.some(file => file.id === fileId))) {
      throw new AppError('Revisa los adjuntos que deseas conservar', 400);
    }
    retainedIds = parsed.data;
  }
  const files = (req.files ?? []) as Express.Multer.File[];
  if (files.length + retainedIds.length > 5) throw new AppError('Puedes conservar hasta 5 adjuntos en total', 400);
  const removed = current.attachments.filter(file => !retainedIds.includes(file.id));
  const { uploadedObjects, attachments } = await uploadInvoiceAttachments(req, id);

  try {
    const invoice = await prisma.$transaction(async tx => {
      const updated = await tx.registeredInvoice.update({
        where: { id, revision },
        data: {
          ...fields,
          ...requestedNumber,
          ...(category && { category }),
          issueDate: new Date(issueDate),
          issueTime: issueTime || null,
          discount: discount || null,
          revision: { increment: 1 },
          attachments: {
            deleteMany: { id: { in: removed.map(file => file.id) } },
            create: attachments,
          },
        },
        select: { id: true, revision: true },
      });
      await queueInvoiceObjectDeletions(tx, removed.flatMap(file => file.objectKey ? [{ key: file.objectKey }] : []));
      return updated;
    });
    void processInvoiceObjectDeletions();
    res.json(invoice);
  } catch (error) {
    const locked = categoryLockedError(error);
    if (locked) {
      await removeUploadedObjects(req, uploadedObjects);
      throw locked;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2003', 'P2004', 'P2025', 'P2034'].includes(error.code)) {
      await removeUploadedObjects(req, uploadedObjects);
      if (error.code === 'P2025' || error.code === 'P2034') {
        throw new AppError('El comprobante cambió. Recárgalo antes de editarlo.', 409);
      }
      if (isDuplicateDocument(error) && documentKey) return sendDuplicate(res, await duplicateAfterConflict(documentKey, id));
    } else if (uploadedObjects.length) {
      console.warn(JSON.stringify({ event: 'invoice_attachment_commit_uncertain', invoice_id: id, request_id: req.id }));
    }
    throw error;
  }
}

export async function deleteInvoice(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const revision = parseRevision(req);
  const current = await prisma.registeredInvoice.findUnique({
    where: { id },
    select: { revision: true, attachments: { select: { objectKey: true } } },
  });
  if (!current) {
    res.status(204).end();
    return;
  }
  if (current.revision !== revision) throw new AppError('El comprobante cambió. Recárgalo antes de eliminarlo.', 409);
  // Aviso inmediato en el caso normal; la comprobación que vale es la de dentro de la transacción.
  if (await linkedPurchase(id)) throw new AppError(LINKED_TO_PURCHASE, 409);
  try {
    await prisma.$transaction(async tx => {
      await tx.registeredInvoice.delete({ where: { id, revision } });
      // El DELETE bloquea la fila y espera a una compra que se esté ligando a
      // esta factura en ese momento; cuando sigue, esa compra ya está
      // confirmada y la consulta como dueño (otra conexión) todavía la ve
      // ligada, porque el ON DELETE SET NULL de esta transacción no está
      // confirmado. Si la hay se deshace todo: la compra quedaría sin respaldo.
      if (await linkedPurchase(id)) throw new AppError(LINKED_TO_PURCHASE, 409);
      await queueInvoiceObjectDeletions(tx, current.attachments.flatMap(file => file.objectKey ? [{ key: file.objectKey }] : []));
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2025', 'P2034'].includes(error.code)) {
      throw new AppError('El comprobante cambió. Recárgalo antes de eliminarlo.', 409);
    }
    throw error;
  }
  void processInvoiceObjectDeletions();
  res.status(204).end();
}

export async function downloadInvoiceAttachment(req: Request, res: Response): Promise<void> {
  const attachment = await prisma.registeredInvoiceAttachment.findUnique({
    where: { id: req.params.attachmentId, invoiceId: req.params.id },
    select: { fileName: true, mimeType: true, content: true, objectKey: true },
  });
  if (!attachment) throw new AppError('Adjunto no encontrado', 404);

  let content: Buffer;
  if (attachment.objectKey) {
    if (!invoiceAttachmentStorage) throw new AppError('Almacenamiento de adjuntos no disponible', 503);
    try {
      content = await invoiceAttachmentStorage.download(attachment.objectKey);
    } catch (error) {
      logUnexpectedError(req, error);
      throw new AppError('No se pudo descargar el adjunto. Intenta nuevamente.', 502);
    }
  } else {
    if (!attachment.content) throw new AppError('Adjunto no encontrado', 404);
    content = Buffer.from(attachment.content);
  }

  res.attachment(attachment.fileName);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(attachment.mimeType).send(content);
}
