import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { invoiceAiReadLimiter } from '../middlewares/rateLimiter';
import { invoiceReadUpload } from '../services/integrations/invoiceReadUpload';
import { ROLES } from '../constants/roles';
import {
  deleteInvoiceAiSettings,
  getInvoiceAiSettings,
  listInvoiceAiModels,
  putInvoiceAiSettings,
  testInvoiceAiRead,
} from '../controllers/integrationSettings.controller';

/** Configuración -> Integraciones. Sólo admin. */
const router = Router();

router.use(authenticate, authorize(ROLES.ADMIN));

// Lectura de facturas con IA (Inventario)
router.get('/invoice-ai', getInvoiceAiSettings);
router.put('/invoice-ai', putInvoiceAiSettings);
router.delete('/invoice-ai', deleteInvoiceAiSettings);
router.post('/invoice-ai/models', listInvoiceAiModels);
// Probar la lectura con un comprobante real (campos opcionales apiKey y model).
router.post('/invoice-ai/test', invoiceAiReadLimiter, invoiceReadUpload(2), testInvoiceAiRead);

export default router;
