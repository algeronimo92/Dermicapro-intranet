import { Router } from 'express';
import { createSupplierReturn, getSupplierReturn, listSupplierReturns } from '../controllers/supplierReturns.controller';
import { requireModule } from '../middlewares/auth';

/** Devoluciones al proveedor. Montado en /inventory (ya autenticado y con 'view'). */
const router = Router();

router.get('/returns', requireModule('inventory', 'returns'), listSupplierReturns);
router.get('/returns/:id', requireModule('inventory', 'returns'), getSupplierReturn);
router.post('/returns', requireModule('inventory', 'return'), createSupplierReturn);

export default router;
