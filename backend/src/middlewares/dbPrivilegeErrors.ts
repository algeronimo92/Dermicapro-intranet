import { Request, Response, NextFunction } from 'express';
import { dbRoleContext } from '../config/dbRoleContext';
import { tableLabel } from '../constants/dbPrivileges';

/**
 * Lo que se le dice a la persona cuando la base rechaza una escritura por un
 * CHECK. Los que no están aquí reciben el mensaje genérico.
 */
const CHECK_MESSAGES: Record<string, string> = {
  patients_account_balance_non_negative_check:
    'El saldo a favor del paciente no alcanza para esta operación',
  service_packages_unit_price_covers_price:
    'El paquete no puede costar más que sus sesiones sueltas',
  balance_withdrawals_balance_after_non_negative:
    'El saldo a favor del paciente no alcanza para esta operación',
};

const GENERIC_CHECK_MESSAGE =
  'La operación no se pudo completar porque dejaría un dato inválido. Revise los datos e intente de nuevo';

/**
 * Convierte en una respuesta clara los 500 cuya causa real fue un rechazo de
 * PostgreSQL que la persona puede entender:
 *
 * - Falta de privilegios (SQLSTATE 42501) -> 403 "tu rol no tiene privilegios
 *   sobre X".
 * - Un CHECK incumplido (SQLSTATE 23514) -> 409 con el motivo. Por ejemplo,
 *   anular una reserva cuyo saldo ya se gastó dejaría el saldo en negativo: no
 *   es un fallo del sistema, es una operación que no procede.
 *
 * Los controladores capturan sus propios errores y responden 500 con un texto
 * genérico ("Error al obtener pacientes"). El pool anota la causa en el
 * contexto de la petición (config/database.ts) y aquí se reemplaza esa
 * respuesta. Así no hay que tocar cada controlador.
 */
export const dbPrivilegeErrors = (_req: Request, res: Response, next: NextFunction): void => {
  const status = res.status.bind(res);
  const json = res.json.bind(res);

  res.status = (code: number) => {
    const store = dbRoleContext.getStore();
    if (code >= 500 && store?.deniedTable) {
      res.locals.dbPrivilegeDenied = store.deniedTable;
      return status(403);
    }
    if (code >= 500 && store?.checkViolation) {
      res.locals.dbCheckViolation = store.checkViolation;
      return status(409);
    }
    return status(code);
  };

  res.json = (body?: unknown) => {
    const denied = res.locals.dbPrivilegeDenied as string | undefined;
    if (denied) {
      const message = `Tu rol no tiene privilegios en la base de datos sobre "${tableLabel(denied)}". ` +
        'Pide al administrador que los otorgue en Empleados → Privilegios.';
      // Ambos campos: unas pantallas leen `error` y otras `message`.
      return json({
        error: message,
        message,
        code: 'DB_PRIVILEGE_DENIED',
        table: denied,
      });
    }

    const violated = res.locals.dbCheckViolation as string | undefined;
    if (violated) {
      const message = CHECK_MESSAGES[violated] ?? GENERIC_CHECK_MESSAGE;
      return json({
        error: message,
        message,
        code: 'DB_CHECK_VIOLATION',
        constraint: violated,
      });
    }

    return json(body);
  };

  next();
};
