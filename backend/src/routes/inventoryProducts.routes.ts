import { Router } from 'express';
import {
  createProduct,
  dailyStock,
  getProduct,
  listBrands,
  listMovements,
  listProductChanges,
  listProducts,
  shoppingList,
  updateProduct,
  updateStockAlerts,
  uploadProductPhoto,
} from '../controllers/inventory.controller';
import { requireModule } from '../middlewares/auth';
import { productPhotoLimiter } from '../middlewares/rateLimiter';
import { processUpload, upload } from '../middlewares/upload';

/** Productos, alertas, lista de compras y stock diario. Montado en /inventory (ya autenticado y con 'view'). */
const router = Router();

router.get('/products', listProducts);
router.get('/products/brands', listBrands);
router.get('/daily-stock', dailyStock);
router.get('/shopping-list', shoppingList);
router.put('/products/alerts', requireModule('inventory', 'edit'), updateStockAlerts);
router.get('/products/:id', getProduct);
router.get('/products/:id/movements', listMovements);
// Quién cambió el mínimo, el precio o desactivó el producto.
router.get('/products/:id/changes', requireModule('inventory', 'changes'), listProductChanges);

router.post('/products', requireModule('inventory', 'create'), createProduct);
router.put('/products/:id', requireModule('inventory', 'edit'), updateProduct);
router.post('/products/:id/photo', requireModule('inventory', 'edit'), productPhotoLimiter, upload.single('photo'), processUpload, uploadProductPhoto);

export default router;
