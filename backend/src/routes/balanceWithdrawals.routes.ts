import { Router } from 'express';
import { voidWithdrawal } from '../controllers/balanceWithdrawals.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

const router = Router();

router.use(authenticate);

// Anular un retiro reintegra el saldo: sólo administración. Registrarlo va en
// /patients/:id/balance-withdrawals (administración y personal médico).
router.post('/:id/void', authorize(ROLES.ADMIN), voidWithdrawal);

export default router;
