import { Router } from 'express';
import {
  createStockCount,
  discardStockCountDraft,
  getStockCount,
  getStockCountDraft,
  listStockCounts,
  previousStockCount,
  saveStockCountDraft,
  stockCountStatus,
} from '../controllers/stockCounts.controller';
import { requireModule } from '../middlewares/auth';

/** Conteos de inventario. Montado en /inventory (ya autenticado y con 'view'). */
const router = Router();

router.get('/counts', requireModule('inventory', 'counts'), listStockCounts);
router.get('/counts/status', requireModule('inventory', 'counts'), stockCountStatus);
router.get('/counts/previous', requireModule('inventory', 'counts'), previousStockCount);
router.get('/counts/draft', requireModule('inventory', 'count'), getStockCountDraft);
router.put('/counts/draft', requireModule('inventory', 'count'), saveStockCountDraft);
router.delete('/counts/draft', requireModule('inventory', 'count'), discardStockCountDraft);
router.get('/counts/:id', requireModule('inventory', 'counts'), getStockCount);
router.post('/counts', requireModule('inventory', 'count'), createStockCount);

export default router;
