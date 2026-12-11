import { Router } from 'express';
import multer from 'multer';
import { config } from '../config/env';
import { INVOICE_FILE_TYPES, INVOICE_FILE_TYPES_TEXT } from '../constants/invoiceFiles';
import { createInvoice, deleteInvoice, downloadInvoiceAttachment, exportInvoices, extractInvoiceData, getInvoice, getInvoiceDefaults, invoiceReport, listInvoices, updateInvoice } from '../controllers/invoices.controller';
import { authenticate, requireModule } from '../middlewares/auth';
import { AppError } from '../middlewares/errorHandler';
import { invoiceAiReadLimiter, uploadLimiter } from '../middlewares/rateLimiter';
import { invoiceReadUpload } from '../services/integrations/invoiceReadUpload';

const router = Router();
const uploadAttachments = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: {
    fileSize: Math.min(config.upload.maxFileSize, 5 * 1024 * 1024),
    files: 5,
    fields: 21, // los datos del comprobante, con serie y número
    fieldSize: 40000,
  },
  fileFilter: (_req, file, callback) => {
    if (!INVOICE_FILE_TYPES.has(file.mimetype)) {
      return callback(new AppError(`Solo se permiten adjuntos: ${INVOICE_FILE_TYPES_TEXT}`, 400));
    }
    callback(null, true);
  },
}).array('attachments', 5);

// Quién ve y qué puede hacer lo decide Empleados -> Privilegios (constants/modules.ts).
router.use(authenticate, requireModule('invoices', 'view'));
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.get('/', listInvoices);
router.get('/report', invoiceReport);
router.get('/export', exportInvoices);
router.post('/', requireModule('invoices', 'create'), uploadLimiter, uploadAttachments, createInvoice);
// Leer con IA los datos del comprobante (no guarda nada): hasta 5 fotos o PDF
// del mismo comprobante. Límite propio para no gastar el de guardar facturas.
router.post('/extract', requireModule('invoices', 'create'), invoiceAiReadLimiter, invoiceReadUpload(0), extractInvoiceData);
// El formulario lo pide al registrar y al editar.
router.get('/defaults', requireModule('invoices', ['create', 'edit']), getInvoiceDefaults);
router.get('/:id', getInvoice);
router.put('/:id', requireModule('invoices', 'edit'), uploadLimiter, uploadAttachments, updateInvoice);
router.delete('/:id', requireModule('invoices', 'delete'), deleteInvoice);
router.get('/:id/attachments/:attachmentId', downloadInvoiceAttachment);

export default router;
