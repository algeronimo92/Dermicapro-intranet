import { Router } from 'express';

/**
 * Reportes de inventario de sólo lectura (Resumen, movimientos, descargas a
 * Excel). Montado en /inventory/reports (ya autenticado y con 'view').
 */
const router = Router();

export default router;
