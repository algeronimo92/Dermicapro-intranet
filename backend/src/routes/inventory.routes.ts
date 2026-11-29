import { Router } from 'express';
import {
  createProduct,
  getProduct,
  listBrands,
  listMovements,
  listProducts,
  dailyStock,
  shoppingList,
  updateProduct,
  updateStockAlerts,
  uploadProductPhoto,
} from '../controllers/inventory.controller';
import {
  createPurchase,
  getPurchase,
  listAvailableInvoices,
  listPurchases,
} from '../controllers/purchases.controller';
import { createSupplierReturn, getSupplierReturn, listSupplierReturns } from '../controllers/supplierReturns.controller';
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
import { authenticate, requireModule } from '../middlewares/auth';
import { productPhotoLimiter } from '../middlewares/rateLimiter';
import { processUpload, upload } from '../middlewares/upload';

const router = Router();

// Quién consulta y quién modifica lo decide Empleados -> Privilegios
// (constants/modules.ts): products, inventory_movements, compras, devoluciones y conteos.
router.use(authenticate, requireModule('inventory', 'view'));

// Productos
router.get('/products', listProducts);
router.get('/products/brands', listBrands);
router.get('/daily-stock', dailyStock);
router.get('/shopping-list', shoppingList);
router.put('/products/alerts', requireModule('inventory', 'edit'), updateStockAlerts);
router.get('/products/:id', getProduct);
router.get('/products/:id/movements', listMovements);

router.post('/products', requireModule('inventory', 'create'), createProduct);
router.put('/products/:id', requireModule('inventory', 'edit'), updateProduct);
router.post('/products/:id/photo', requireModule('inventory', 'edit'), productPhotoLimiter, upload.single('photo'), processUpload, uploadProductPhoto);

// Compras
router.get('/purchases', requireModule('inventory', 'purchases'), listPurchases);
router.get('/purchases/available-invoices', requireModule('inventory', 'purchase'), listAvailableInvoices);
router.get('/purchases/:id', requireModule('inventory', 'purchases'), getPurchase);
router.post('/purchases', requireModule('inventory', 'purchase'), createPurchase);

// Devoluciones al proveedor
router.get('/returns', requireModule('inventory', 'returns'), listSupplierReturns);
router.get('/returns/:id', requireModule('inventory', 'returns'), getSupplierReturn);
router.post('/returns', requireModule('inventory', 'return'), createSupplierReturn);

// Conteos de inventario
router.get('/counts', requireModule('inventory', 'counts'), listStockCounts);
router.get('/counts/status', requireModule('inventory', 'counts'), stockCountStatus);
router.get('/counts/previous', requireModule('inventory', 'counts'), previousStockCount);
router.get('/counts/draft', requireModule('inventory', 'count'), getStockCountDraft);
router.put('/counts/draft', requireModule('inventory', 'count'), saveStockCountDraft);
router.delete('/counts/draft', requireModule('inventory', 'count'), discardStockCountDraft);
router.get('/counts/:id', requireModule('inventory', 'counts'), getStockCount);
router.post('/counts', requireModule('inventory', 'count'), createStockCount);

export default router;
