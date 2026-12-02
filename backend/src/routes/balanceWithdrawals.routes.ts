import { Router } from 'express';
import { listWithdrawals, voidWithdrawal } from '../controllers/balanceWithdrawals.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

const router = Router();

router.use(authenticate);

// La lista de toda la clínica es de administración, como la de pagos.
router.get('/', authorize(ROLES.ADMIN), listWithdrawals);

// Anular un retiro reintegra el saldo: sólo administración. Registrarlo va en
// /patients/:id/balance-withdrawals (administración y personal médico).
router.post('/:id/void', authorize(ROLES.ADMIN), voidWithdrawal);

export default router;
