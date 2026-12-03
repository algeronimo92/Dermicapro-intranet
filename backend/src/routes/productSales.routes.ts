import { Router } from 'express';
import {
  approveCommissions,
  createSale,
  getSale,
  listCommissions,
  listSales,
  listSellableProducts,
  listSellers,
  payCommissions,
  rejectProductCommission,
  voidSale,
} from '../controllers/productSales.controller';
import { ROLES } from '../constants/roles';
import { authenticate, authorize, requireModule } from '../middlewares/auth';

/**
 * Venta de productos (módulo aparte de los servicios). Quién ve, vende y
 * anula lo decide Empleados -> Privilegios (constants/modules.ts): por defecto
 * vende el personal de cabina y anula administración. Aprobar y pagar las
 * comisiones es sólo de administración, como las de los tratamientos.
 */
const router = Router();

router.use(authenticate, requireModule('productSales', 'view'));

// Antes de /:id, o "products", "sellers" y "commissions" se leerían como un id.
router.get('/products', requireModule('productSales', 'sell'), listSellableProducts);
router.get('/sellers', authorize(ROLES.ADMIN), listSellers);

router.get('/commissions', listCommissions);
router.post('/commissions/approve', authorize(ROLES.ADMIN), approveCommissions);
router.post('/commissions/pay', authorize(ROLES.ADMIN), payCommissions);
router.post('/commissions/:id/reject', authorize(ROLES.ADMIN), rejectProductCommission);

router.get('/', listSales);
router.post('/', requireModule('productSales', 'sell'), createSale);
router.get('/:id', getSale);
router.post('/:id/void', requireModule('productSales', 'void'), voidSale);

export default router;
