import { Router } from 'express';
import { exportLeadsExcel, exportLeadsPdf, getLeads, getSpendTiers, updateSpendTiers } from '../controllers/leads.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

/**
 * Leads: todos los pacientes registrados con los tratamientos que se hicieron y
 * hace cuánto. Sólo lectura y sólo administración (son datos de contacto de toda la clínica).
 */
const router = Router();

router.use(authenticate);
router.use(authorize(ROLES.ADMIN));

router.get('/', getLeads);
router.get('/export', exportLeadsExcel);
router.get('/export/pdf', exportLeadsPdf);
router.get('/tiers', getSpendTiers);
router.put('/tiers', updateSpendTiers);

export default router;
