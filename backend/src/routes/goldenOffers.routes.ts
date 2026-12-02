import { Router } from 'express';
import { getGoldenOffers, postGoldenOffer, putGoldenOffer, removeGoldenOffer } from '../controllers/goldenOffers.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

const router = Router();

router.use(authenticate);

// Verlas: quien trabaja con citas (la vendedora las ve en las fichas, aunque no
// las vende). Venderlas es parte de Editar cita (PUT /appointments/:id,
// sessionOperations.goldenOffer) y sólo del personal de cabina.
router.get('/', authorize(ROLES.ADMIN, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT, ROLES.SALES), getGoldenOffers);

// El catálogo de ofertas es de administración.
router.post('/', authorize(ROLES.ADMIN), postGoldenOffer);
router.put('/:id', authorize(ROLES.ADMIN), putGoldenOffer);
router.delete('/:id', authorize(ROLES.ADMIN), removeGoldenOffer);

export default router;
