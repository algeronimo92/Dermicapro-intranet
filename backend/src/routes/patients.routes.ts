import { Router } from 'express';
import {
  getAllPatients,
  getPatientById,
  createPatient,
  updatePatient,
  deletePatient,
  resetPatientPassword,
  getPatientHistory,
  getCreditHistory,
} from '../controllers/patients.controller';
import { addCredit } from '../controllers/payments.controller';
import { createWithdrawal } from '../controllers/balanceWithdrawals.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

const router = Router();

router.use(authenticate);

router.get('/', getAllPatients);
router.get('/:id', getPatientById);
router.post('/', createPatient);
router.put('/:id', updatePatient);
router.delete('/:id', authorize(ROLES.ADMIN), deletePatient);
router.get('/:id/history', getPatientHistory);
router.get('/:id/credit-history', getCreditHistory);
router.post('/:id/add-credit', addCredit);
// Entregar dinero contra el saldo a favor: administración y personal médico
// (decisión de la dueña). Asistente y ventas no.
router.post('/:id/balance-withdrawals', authorize(ROLES.ADMIN, ROLES.MEDICAL_STAFF), createWithdrawal);
router.patch('/:id/password', resetPatientPassword);

export default router;
