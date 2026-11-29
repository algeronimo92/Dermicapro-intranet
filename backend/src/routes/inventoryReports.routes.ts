import { Router } from 'express';
import {
  countDays,
  exportCount,
  exportMovements,
  exportProducts,
  exportRotation,
  listPeople,
  movements,
  rotation,
} from '../controllers/inventoryReports.controller';
import { requireModule } from '../middlewares/auth';

/**
 * Reportes de inventario de sólo lectura (Resumen, movimientos, descargas a
 * Excel). Montado en /inventory/reports (ya autenticado y con 'view').
 *
 * Con 'view' se ven productos y movimientos; los vínculos a compras,
 * devoluciones y conteos, y las bajas con motivo, sólo según el acceso a cada
 * pestaña. El calendario y el detalle de un conteo exigen 'counts'.
 */
const router = Router();

router.get('/people', listPeople);
router.get('/rotation', rotation);
router.get('/rotation.xlsx', exportRotation);
router.get('/count-days', requireModule('inventory', 'counts'), countDays);
router.get('/movements', movements);
router.get('/movements.xlsx', exportMovements);
router.get('/products.xlsx', exportProducts);
router.get('/counts/:id.xlsx', requireModule('inventory', 'counts'), exportCount);

export default router;
