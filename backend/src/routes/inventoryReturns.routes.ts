import { Router } from 'express';
import {
  addSupplierReturnFollowup,
  createSupplierReturn,
  getSupplierReturn,
  listSupplierReturns,
} from '../controllers/supplierReturns.controller';
import { requireModule } from '../middlewares/auth';

/** Devoluciones al proveedor. Montado en /inventory (ya autenticado y con 'view'). */
const router = Router();

router.get('/returns', requireModule('inventory', 'returns'), listSupplierReturns);
router.get('/returns/:id', requireModule('inventory', 'returns'), getSupplierReturn);
router.post('/returns', requireModule('inventory', 'return'), createSupplierReturn);
// Qué respondió el proveedor: lo anota quien puede registrar devoluciones.
router.post('/returns/:id/followups', requireModule('inventory', 'return'), addSupplierReturnFollowup);

export default router;
