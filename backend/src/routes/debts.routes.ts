import { Router } from 'express';
import { exportDebts, getDebts, previewSettle, settle } from '../controllers/debts.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

/**
 * Deudas pendientes: quién debe en toda la clínica. Sólo administración (igual
 * que Pagos). Cobrar sigue en la orden de pago del paciente; aquí sólo se puede
 * «marcar como pagado» en bloque (`debtSettlement.service.ts`).
 */
const router = Router();

router.use(authenticate);
router.use(authorize(ROLES.ADMIN));

router.get('/', getDebts);
router.get('/export', exportDebts);
// «Marcar como pagado»: registra pagos normales por todo lo que deben los pacientes elegidos.
router.post('/settle/preview', previewSettle);
router.post('/settle', settle);

export default router;
