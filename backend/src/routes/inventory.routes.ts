import { Router } from 'express';
import { authenticate, requireModule } from '../middlewares/auth';
import productsRoutes from './inventoryProducts.routes';
import purchasesRoutes from './inventoryPurchases.routes';
import returnsRoutes from './inventoryReturns.routes';
import countsRoutes from './inventoryCounts.routes';
import reportsRoutes from './inventoryReports.routes';

const router = Router();

// Quién consulta y quién modifica lo decide Empleados -> Privilegios
// (constants/modules.ts): products, inventory_movements, compras, devoluciones y conteos.
// Cada apartado tiene su propio archivo de rutas.
router.use(authenticate, requireModule('inventory', 'view'));

router.use('/reports', reportsRoutes);
router.use(productsRoutes);
router.use(purchasesRoutes);
router.use(returnsRoutes);
router.use(countsRoutes);

export default router;
