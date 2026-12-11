import { Router } from 'express';
import {
  changePackage,
  changePackageOptions,
  conclude,
  previewChangePackage,
  previewConclude,
  previewRevertConclude,
  revertConclude,
} from '../controllers/serviceInstances.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

const router = Router();

router.use(authenticate);

// Concluir no fija ningún monto (lo calcula el servidor) y el resultado es
// saldo a favor, no dinero: por eso lo hace quien atiende al paciente. Entregar
// el dinero es un retiro de saldo, con su propio permiso.
const canConclude = authorize(ROLES.ADMIN, ROLES.SALES, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT);

router.post('/:id/conclude/preview', canConclude, previewConclude);
router.post('/:id/conclude', canConclude, conclude);

// Cambiar de paquete antes de la primera sesión: quien tiene al paciente
// delante elige un paquete del catálogo y el servidor calcula el resto.
router.get('/:id/change-package/options', canConclude, changePackageOptions);
router.post('/:id/change-package/preview', canConclude, previewChangePackage);
router.post('/:id/change-package', canConclude, changePackage);

// Deshacer una conclusión descuenta saldo y devuelve el precio: sólo administración.
router.post('/:id/conclude/revert/preview', authorize(ROLES.ADMIN), previewRevertConclude);
router.post('/:id/conclude/revert', authorize(ROLES.ADMIN), revertConclude);

export default router;
