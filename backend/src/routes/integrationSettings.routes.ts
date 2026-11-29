import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';
import {
  deleteInvoiceAiSettings,
  getInvoiceAiSettings,
  listInvoiceAiModels,
  putInvoiceAiSettings,
} from '../controllers/integrationSettings.controller';

/** Configuración -> Integraciones. Sólo admin. */
const router = Router();

router.use(authenticate, authorize(ROLES.ADMIN));

// Lectura de facturas con IA (Inventario)
router.get('/invoice-ai', getInvoiceAiSettings);
router.put('/invoice-ai', putInvoiceAiSettings);
router.delete('/invoice-ai', deleteInvoiceAiSettings);
router.post('/invoice-ai/models', listInvoiceAiModels);

export default router;
