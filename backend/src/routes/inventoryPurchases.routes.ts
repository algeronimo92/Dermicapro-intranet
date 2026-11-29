import { Router } from 'express';
import {
  createPurchase,
  getPurchase,
  listAvailableInvoices,
  listPurchases,
} from '../controllers/purchases.controller';
import { requireModule } from '../middlewares/auth';

/** Compras. Montado en /inventory (ya autenticado y con 'view'). */
const router = Router();

router.get('/purchases', requireModule('inventory', 'purchases'), listPurchases);
router.get('/purchases/available-invoices', requireModule('inventory', 'purchase'), listAvailableInvoices);
router.get('/purchases/:id', requireModule('inventory', 'purchases'), getPurchase);
router.post('/purchases', requireModule('inventory', 'purchase'), createPurchase);

export default router;
