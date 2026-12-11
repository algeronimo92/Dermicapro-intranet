import { Router, Request, Response } from 'express';
import { ROLES } from '../constants/roles';
import { DB_TABLES, OBJECT_PRIVILEGES } from '../constants/dbPrivileges';
import { authenticate, authorize } from '../middlewares/auth';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { getRolePrivileges, moduleCatalog, previewAction, setRolePrivileges } from '../services/dbPrivileges.service';

const router = Router();

router.use(authenticate, authorize(ROLES.ADMIN));

// GET /api/db-privileges — matriz de privilegios de cada rol, leída de PostgreSQL
router.get('/', async (req: Request, res: Response) => {
  try {
    res.json({
      data: {
        tables: DB_TABLES,
        privileges: OBJECT_PRIVILEGES,
        // Acciones de Facturas e Inventario con lo que pide cada una en la base.
        modules: moduleCatalog(),
        roles: await getRolePrivileges(),
      },
    });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al leer los privilegios de la base de datos' });
  }
});

// POST /api/db-privileges/action-preview — { grants, module, action, enabled }
// Cómo queda el borrador de la pantalla al dar o quitar una acción. No escribe
// nada: se aplica con el PUT de abajo, después de que el admin lo revise.
router.post('/action-preview', (req: Request, res: Response) => {
  try {
    res.json({ data: previewAction(req.body ?? {}) });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al calcular los privilegios de la acción' });
  }
});

// PUT /api/db-privileges/:role — { grants: { tabla: ['SELECT', ...] } }
router.put('/:role', async (req: Request, res: Response) => {
  try {
    const statements = await setRolePrivileges(req.params.role, req.body?.grants);
    console.log(JSON.stringify({
      event: 'db_privileges_changed',
      request_id: req.id,
      user_id: req.user?.id,
      role: req.params.role,
      statements,
    }));
    const roles = await getRolePrivileges();
    res.json({
      data: roles.find(r => r.appRole === req.params.role),
      message: statements.length ? `${statements.length} cambio(s) aplicados` : 'Sin cambios',
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al aplicar los privilegios' });
  }
});

export default router;
