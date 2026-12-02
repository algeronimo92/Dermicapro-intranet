import { Router } from 'express';
import { exportDebts, getDebts } from '../controllers/debts.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

/**
 * Deudas pendientes: quién debe en toda la clínica. Sólo lectura y sólo
 * administración (igual que Pagos); cobrar sigue en la orden de pago del paciente.
 */
const router = Router();

router.use(authenticate);
router.use(authorize(ROLES.ADMIN));

router.get('/', getDebts);
router.get('/export', exportDebts);

export default router;
