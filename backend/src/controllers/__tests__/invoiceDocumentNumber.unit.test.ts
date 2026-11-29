import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { dbRoleContext } from '../../config/dbRoleContext';
import {
  AI_UNAVAILABLE_FOR_STAFF, createInvoice, deleteInvoice, extractInvoiceData, getInvoiceDefaults, listInvoices,
  parseDocumentNumber, updateInvoice,
} from '../invoices.controller';
import { invoiceAttachmentStorage } from '../../services/invoice-attachment-storage';
import { extractInvoice } from '../../services/integrations/invoiceExtraction.service';
import { GeminiError } from '../../services/integrations/gemini.client';
import { invoiceAiAvailable, StoredKeyUnreadableError } from '../../services/integrations/invoiceAi.service';
import { invoiceWhere, parseInvoiceQuery } from '../../services/invoice-report.service';

jest.mock('uuid', () => ({ v4: () => 'test-upload-id' }));
jest.mock('../../config/database', () => ({ __esModule: true, default: {
  registeredInvoice: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn(), delete: jest.fn() },
  purchase: { findFirst: jest.fn() },
  $transaction: jest.fn(),
} }));
jest.mock('../../services/invoice-attachment-storage', () => ({ invoiceAttachmentStorage: { upload: jest.fn(), remove: jest.fn() } }));
jest.mock('../../services/invoice-object-cleanup.service', () => ({
  queueInvoiceObjectDeletions: jest.fn(), processInvoiceObjectDeletions: jest.fn(),
}));
jest.mock('../../services/integrations/invoiceAi.service', () => ({
  ...jest.requireActual('../../services/integrations/invoiceAi.service'),
  invoiceAiAvailable: jest.fn(),
}));
jest.mock('../../services/integrations/invoiceExtraction.service', () => ({
  ...jest.requireActual('../../services/integrations/invoiceExtraction.service'),
  extractInvoice: jest.fn(),
}));

const invoice = prisma.registeredInvoice as unknown as Record<string, jest.Mock>;
const purchaseFind = prisma.purchase.findFirst as jest.Mock;
const transaction = prisma.$transaction as jest.Mock;
const upload = invoiceAttachmentStorage!.upload as jest.Mock;
const extract = extractInvoice as jest.Mock;

const fields = {
  documentType: 'Factura', issuerRuc: '20123456789', issuerName: 'Proveedor', issueDate: '2026-11-20',
  currency: 'PEN', taxableSubtotal: '10.00', tax: '1.80', total: '11.80',
};
const pdf = { originalname: 'f.pdf', mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.7 test'), size: 13 };
const request = (body: Record<string, unknown> = {}, files: unknown[] = [], roleName = 'admin') =>
  ({ id: 'req-1', params: { id: 'inv-1' }, query: {}, body: { ...fields, ...body }, files, user: { id: 'u1', roleName } }) as unknown as Request;
function response() {
  const res = { json: jest.fn(), status: jest.fn(), end: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
}
const existing = { id: 'inv-old', documentType: 'Factura', series: 'F001', number: '00045871', issuerName: 'Distribuidora Dermo S.A.C.' };

beforeEach(() => {
  jest.resetAllMocks();
  invoice.create.mockResolvedValue({ id: 'inv-1' });
  invoice.update.mockResolvedValue({ id: 'inv-1', revision: 1 });
  upload.mockResolvedValue({ versionId: 'v' });
  transaction.mockImplementation((arg: unknown) => typeof arg === 'function' ? (arg as (tx: typeof prisma) => unknown)(prisma) : Promise.all(arg as unknown[]));
});

describe('serie y número', () => {
  it('se normalizan: serie en mayúsculas sin espacios y clave sin ceros a la izquierda', () => {
    expect(parseDocumentNumber({ series: ' f 001 ', number: '00045871' })).toEqual({ series: 'F001', number: '00045871', numberKey: '45871' });
    expect(parseDocumentNumber({ series: 'E001', number: '0' })).toEqual({ series: 'E001', number: '0', numberKey: '0' });
    expect(parseDocumentNumber({})).toBeUndefined();
    expect(parseDocumentNumber({ series: '', number: '' })).toEqual({ series: null, number: null, numberKey: null });
  });

  it.each([
    [{ series: 'F001', number: '' }, /los dos vacíos/],
    [{ series: '', number: '123' }, /los dos vacíos/],
    [{ series: 'F0011', number: '123' }, /de 1 a 4 letras/],
    [{ series: 'F-0!', number: '123' }, /de 1 a 4 letras/],
    [{ series: 'F001', number: '12A' }, /solo dígitos/],
    [{ series: 'F001', number: '12345678901' }, /solo dígitos/],
    [{ series: ['F001'], number: '1' }, /Revisa/],
  ])('rechaza %p', (body, message) => {
    expect(() => parseDocumentNumber(body)).toThrow(message);
  });

  it('se guardan al registrar', async () => {
    await createInvoice(request({ series: 'f001', number: '00045871' }), response());
    expect(invoice.create.mock.calls[0][0].data).toMatchObject({ series: 'F001', number: '00045871', numberKey: '45871' });
  });

  it('sin serie ni número la factura se guarda igual (son opcionales)', async () => {
    await createInvoice(request(), response());
    expect(invoice.create.mock.calls[0][0].data).toMatchObject({ series: null, number: null, numberKey: null });
    expect(invoice.findFirst).not.toHaveBeenCalled();
  });

  it('un comprobante ya registrado: 409 con existingId, antes de subir adjuntos', async () => {
    invoice.findFirst.mockResolvedValue(existing);
    const res = response();
    await createInvoice(request({ series: 'F001', number: '45871' }, [pdf]), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Ese comprobante ya está registrado: Factura F001-00045871 de Distribuidora Dermo S.A.C..',
      existingId: 'inv-old',
    });
    expect(invoice.findFirst.mock.calls[0][0].where).toEqual({ issuerRuc: '20123456789', documentType: 'Factura', series: 'F001', numberKey: '45871' });
    expect(upload).not.toHaveBeenCalled();
    expect(invoice.create).not.toHaveBeenCalled();
  });

  it('si el índice choca con uno que la persona no puede ver, el aviso no da datos del otro', async () => {
    invoice.findFirst.mockResolvedValue(null);
    invoice.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7' }));
    const res = response();
    await createInvoice(request({ series: 'F001', number: '45871' }, [], 'inventory'), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: 'Este comprobante ya está registrado.' });
  });

  it('al editar sin serie ni número se conservan los actuales (y se revisa el duplicado con ellos)', async () => {
    invoice.findUnique.mockResolvedValue({ revision: 0, documentType: 'Factura', series: 'F002', number: '9', numberKey: '9', attachments: [] });
    await updateInvoice(request({ revision: '0' }), response());
    expect(invoice.update.mock.calls[0][0].data).not.toHaveProperty('series');
    expect(invoice.findFirst.mock.calls[0][0].where).toMatchObject({ series: 'F002', numberKey: '9', id: { not: 'inv-1' } });
  });

  it('al editar, dejar los dos vacíos los borra', async () => {
    invoice.findUnique.mockResolvedValue({ revision: 0, documentType: 'Factura', series: 'F002', number: '9', numberKey: '9', attachments: [] });
    await updateInvoice(request({ revision: '0', series: '', number: '' }), response());
    expect(invoice.update.mock.calls[0][0].data).toMatchObject({ series: null, number: null, numberKey: null });
  });

  it('al editar, el mismo comprobante que otro: 409 con existingId', async () => {
    invoice.findUnique.mockResolvedValue({ revision: 0, documentType: 'Factura', series: null, number: null, numberKey: null, attachments: [] });
    invoice.findFirst.mockResolvedValue(existing);
    const res = response();
    await updateInvoice(request({ revision: '0', series: 'F001', number: '45871' }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0]).toMatchObject({ existingId: 'inv-old' });
    expect(invoice.update).not.toHaveBeenCalled();
  });

  it('al editar, un P2002 por carrera también se responde como duplicado', async () => {
    invoice.findUnique.mockResolvedValue({ revision: 0, documentType: 'Factura', series: null, number: null, numberKey: null, attachments: [] });
    invoice.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
    invoice.update.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7' }));
    const res = response();
    await updateInvoice(request({ revision: '0', series: 'F001', number: '45871' }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0]).toMatchObject({ existingId: 'inv-old' });
  });

  it('una factura ligada a una compra no puede volverse nota de crédito', async () => {
    invoice.findUnique.mockResolvedValue({ revision: 0, documentType: 'Factura', series: null, number: null, numberKey: null, attachments: [] });
    purchaseFind.mockResolvedValue({ id: 'purchase-1' });
    await expect(updateInvoice(request({ revision: '0', documentType: 'Nota de crédito' }), response()))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/Factura o Boleta/) });
    expect(invoice.update).not.toHaveBeenCalled();
  });

  it('la lista devuelve serie y número', async () => {
    invoice.findMany.mockResolvedValue([]);
    invoice.count.mockResolvedValue(0);
    await listInvoices(request(), response());
    expect(invoice.findMany.mock.calls[0][0].select).toMatchObject({ series: true, number: true });
  });

  it('se puede buscar por serie y número', () => {
    const or = (search: string) => invoiceWhere(parseInvoiceQuery({ search })).OR;
    expect(or('F001-00045871')).toContainEqual({ series: 'F001', numberKey: '45871' });
    expect(or('f001 45871')).toContainEqual({ series: 'F001', numberKey: '45871' });
    expect(or('45871')).toContainEqual({ numberKey: '45871' });
    expect(or('F001')).toContainEqual({ series: 'F001' });
    expect(or('Dermo')).toHaveLength(2);
  });
});

describe('eliminar una factura ligada a una compra', () => {
  beforeEach(() => invoice.findUnique.mockResolvedValue({ revision: 0, attachments: [] }));

  it('responde 409 y no la borra', async () => {
    purchaseFind.mockResolvedValue({ id: 'purchase-1' });
    await expect(deleteInvoice(request({ revision: 0 }), response()))
      .rejects.toMatchObject({ statusCode: 409, message: 'Esta factura está ligada a una compra de inventario: no se puede eliminar.' });
    expect(invoice.delete).not.toHaveBeenCalled();
  });

  it('si una compra se liga mientras se borra, la transacción se deshace', async () => {
    purchaseFind.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'purchase-1' });
    await expect(deleteInvoice(request({ revision: 0 }), response())).rejects.toMatchObject({ statusCode: 409 });
    expect(invoice.delete).toHaveBeenCalled();
  });

  it('la compra se busca como dueño de la base (el rol puede no ver compras)', async () => {
    const roles: (string | null | undefined)[] = [];
    purchaseFind.mockImplementation(async () => { roles.push(dbRoleContext.getStore()?.dbRole); return null; });
    await dbRoleContext.run({ dbRole: 'emp_0123456789abcdef0123456789abcdef' }, () => deleteInvoice(request({ revision: 0 }), response()));
    expect(roles).toEqual([null, null]);
  });
});

describe('defaults', () => {
  it('dice si hay dónde guardar los adjuntos', async () => {
    (invoiceAiAvailable as jest.Mock).mockResolvedValue(true);
    const res = response();
    await getInvoiceDefaults(request(), res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ aiAvailable: true, storageAvailable: true });
  });
});

describe('leer con IA', () => {
  const run = {
    fields: { documentType: 'Factura' }, documentNumber: null, items: [], warnings: ['x'], readFiles: 2, itemsDiscarded: 0,
    usage: { inputTokens: 1, outputTokens: 1 }, model: 'gemini-3.8-flash', durationMs: 1200,
  };

  it('lee todos los archivos y devuelve sólo lo del contrato', async () => {
    extract.mockResolvedValue(run);
    const res = response();
    await extractInvoiceData(request({}, [pdf, pdf]), res);
    expect(extract.mock.calls[0][0]).toHaveLength(2);
    expect(extract.mock.calls[0][2]).toEqual({ requestId: 'req-1', userId: 'u1' });
    expect(res.json).toHaveBeenCalledWith({ fields: { documentType: 'Factura' }, documentNumber: null, items: [], warnings: ['x'], readFiles: 2, itemsDiscarded: 0 });
  });

  it('un archivo que no es lo que dice ser no llega a Gemini', async () => {
    await expect(extractInvoiceData(request({}, [{ ...pdf, buffer: Buffer.from('hola') }]), response())).rejects.toMatchObject({ statusCode: 400 });
    expect(extract).not.toHaveBeenCalled();
  });

  it.each([
    ['clave inválida', new GeminiError('La clave de Gemini no es válida', 400, 'invalid_key')],
    ['sin permiso', new GeminiError('sin permiso', 400, 'permission')],
    ['modelo retirado', new GeminiError('modelo', 400, 'model')],
    ['clave indescifrable', new StoredKeyUnreadableError()],
  ])('%s: a quien registra sólo se le pide avisar al administrador', async (_label, error) => {
    extract.mockRejectedValue(error);
    const failure = await extractInvoiceData(request({}, [pdf]), response()).catch(e => e);
    expect(failure).toMatchObject({ statusCode: 503, message: AI_UNAVAILABLE_FOR_STAFF });
    expect(failure.message).not.toMatch(/Configuración/);
  });

  it('un fallo pasajero conserva su propio mensaje', async () => {
    extract.mockRejectedValue(new GeminiError('La lectura tardó demasiado.', 504, 'timeout'));
    await expect(extractInvoiceData(request({}, [pdf]), response())).rejects.toMatchObject({ statusCode: 504, reason: 'timeout' });
  });
});
