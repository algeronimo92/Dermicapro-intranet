import { Router } from 'express';
import {
  attachPurchaseInvoice,
  createPurchase,
  getPurchase,
  listAvailableInvoices,
  listInvoiceAliases,
  listPurchases,
} from '../controllers/purchases.controller';
import { requireModule } from '../middlewares/auth';

/** Compras. Montado en /inventory (ya autenticado y con 'view'). */
const router = Router();

router.get('/purchases', requireModule('inventory', 'purchases'), listPurchases);
// Antes de /purchases/:id, o "available-invoices" y "aliases" se leerían como un id.
// También para ligar después la factura a una compra ya registrada.
router.get('/purchases/available-invoices', requireModule('inventory', ['purchase', 'purchaseInvoice']), listAvailableInvoices);
router.get('/purchases/aliases', requireModule('inventory', 'purchase'), listInvoiceAliases);
router.get('/purchases/:id', requireModule('inventory', 'purchases'), getPurchase);
router.post('/purchases', requireModule('inventory', 'purchase'), createPurchase);
// Lo único que cambia de una compra registrada: la factura que le faltaba.
router.put('/purchases/:id/invoice', requireModule('inventory', 'purchaseInvoice'), attachPurchaseInvoice);

export default router;
