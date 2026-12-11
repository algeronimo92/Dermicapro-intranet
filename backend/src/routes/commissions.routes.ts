import express from 'express';
import {
  getAllCommissions,
  createCommission,
  getCommissionById,
  getCommissionsSummaryBySales,
  approveCommission,
  rejectCommission,
  markAsPaid,
  batchApprove,
  batchMarkAsPaid,
  cancelCommission,
} from '../controllers/commissions.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { ROLES } from '../constants/roles';

const router = express.Router();

// Todas las rutas requieren autenticación
router.use(authenticate);

/**
 * GET /api/commissions
 * Obtener todas las comisiones (con filtros)
 * Vendedores: solo sus comisiones
 * Admin: todas las comisiones
 */
router.get('/', authorize(ROLES.ADMIN, ROLES.SALES, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT), getAllCommissions);

/**
 * POST /api/commissions
 * Registrar a mano la comisión de un cambio en cabina (upselling) sobre una
 * cita atendida. Nace pendiente y la aprueba administración.
 * Admin: para cualquier persona. El resto: la suya.
 */
router.post('/', authorize(ROLES.ADMIN, ROLES.SALES, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT), createCommission);

/**
 * GET /api/commissions/summary
 * Obtener resumen de comisiones por vendedor
 * Solo admin
 */
router.get('/summary', authorize(ROLES.ADMIN), getCommissionsSummaryBySales);

// Las rutas de lote van ANTES de las de «/:id». Express recorre las rutas en
// orden: declaradas después, «/batch/approve» casaba con «/:id/approve» (con
// id = "batch") y respondía 404, así que aprobar y pagar en lote no funcionaba.

/**
 * POST /api/commissions/batch/approve
 * Aprobar múltiples comisiones
 * Solo admin
 */
router.post('/batch/approve', authorize(ROLES.ADMIN), batchApprove);

/**
 * POST /api/commissions/batch/pay
 * Marcar múltiples comisiones como pagadas
 * Solo admin
 */
router.post('/batch/pay', authorize(ROLES.ADMIN), batchMarkAsPaid);

/**
 * GET /api/commissions/:id
 * Obtener una comisión por ID
 * Vendedores: solo su comisión
 * Admin: cualquier comisión
 */
router.get('/:id', authorize(ROLES.ADMIN, ROLES.SALES, ROLES.MEDICAL_STAFF, ROLES.ASSISTANT), getCommissionById);

/**
 * POST /api/commissions/:id/approve
 * Aprobar una comisión
 * Solo admin
 */
router.post('/:id/approve', authorize(ROLES.ADMIN), approveCommission);

/**
 * POST /api/commissions/:id/reject
 * Rechazar una comisión
 * Solo admin
 */
router.post('/:id/reject', authorize(ROLES.ADMIN), rejectCommission);

/**
 * POST /api/commissions/:id/pay
 * Marcar comisión como pagada
 * Solo admin
 */
router.post('/:id/pay', authorize(ROLES.ADMIN), markAsPaid);

/**
 * POST /api/commissions/:id/cancel
 * Cancelar una comisión
 * Solo admin
 */
router.post('/:id/cancel', authorize(ROLES.ADMIN), cancelCommission);

export default router;
