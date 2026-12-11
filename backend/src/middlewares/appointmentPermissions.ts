import { Request, Response, NextFunction } from 'express';
import prisma from '../config/database';
import { ROLES } from '../constants/roles';
import { APPOINTMENT_CHANGED_MESSAGE } from '../services/appointmentExpectation';
import { logUnexpectedError } from './errorHandler';

type Action = 'edit' | 'photos' | 'receipt' | 'attend' | 'attendees';

// Transiciones de appointmentStateMachine.config.ts, aplicadas también en la API.
const staff = [ROLES.ADMIN, ROLES.MEDICAL_STAFF, ROLES.SALES, ROLES.ASSISTANT];
const managers = [ROLES.ADMIN, ROLES.MEDICAL_STAFF, ROLES.SALES];
const transitions: Record<string, readonly string[]> = {
  'reserved:in_progress': staff,
  'reserved:cancelled': managers,
  'reserved:no_show': managers,
  'in_progress:attended': staff,
  'in_progress:reserved': staff,
  'in_progress:cancelled': managers,
  'in_progress:no_show': managers,
  'attended:in_progress': [ROLES.ADMIN, ROLES.MEDICAL_STAFF],
  'cancelled:reserved': managers,
  'no_show:reserved': managers,
  'no_show:in_progress': [ROLES.ADMIN],
};

// Permisos de acciones de appointmentStates.config.ts.
// El estado se consulta en la base de datos, nunca se toma del cliente.
export const authorizeAppointment = (action: Action) => async (
  req: Request, res: Response, next: NextFunction
): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'No autenticado' });
    return;
  }
  try {
    const appointment = await prisma.appointment.findUnique({
      where: { id: req.params.id }, select: { status: true },
    });
    if (!appointment) {
      res.status(404).json({ error: 'Cita no encontrada' });
      return;
    }
    // Quien manda el estado que veía en pantalla y ya no es ese: la cita cambió
    // mientras tanto. Se dice eso, y no «no tienes permiso».
    const expectedStatus = req.body?.expectedStatus;
    if (typeof expectedStatus === 'string' && expectedStatus !== '' && expectedStatus !== appointment.status) {
      res.status(409).json({ error: APPOINTMENT_CHANGED_MESSAGE });
      return;
    }
    const role = req.user.roleName;
    const isAdmin = role === ROLES.ADMIN;
    const isSales = role === ROLES.SALES;
    const isMedical = role === ROLES.MEDICAL_STAFF;
    const isStaff = isAdmin || isSales || isMedical || role === ROLES.ASSISTANT;
    const active = ['reserved', 'in_progress', 'attended'].includes(appointment.status);
    const editable = ['reserved', 'in_progress'].includes(appointment.status);
    let allowed = false;
    switch (action) {
      case 'edit': {
        const editsDetails = ['scheduledDate', 'durationMinutes', 'sessionOperations']
          .some(key => req.body?.[key] !== undefined);
        // Los asistentes pueden cambiar el estado, pero no editar detalles. La
        // excepción es vender una golden offer con el paciente en atención:
        // cualquier personal de cabina puede (regla del dueño), y sólo eso.
        const operations = req.body?.sessionOperations;
        const onlySellsGoldenOffer = role === ROLES.ASSISTANT
          && appointment.status === 'in_progress'
          && req.body?.scheduledDate === undefined && req.body?.durationMinutes === undefined
          && operations !== null && typeof operations === 'object'
          // Una venta de verdad: `goldenOffer: null` no vende nada y dejaría pasar sólo el borrado.
          && operations.goldenOffer !== null && typeof operations.goldenOffer === 'object'
          && typeof operations.goldenOffer.goldenOfferId === 'string'
          && Object.keys(operations).every((key) => key === 'goldenOffer' || key === 'toDelete')
          && (operations.toDelete === undefined
            || (Array.isArray(operations.toDelete) && operations.toDelete.length <= 1
              // Quitar un tratamiento sólo si la oferta ocupa su lugar en la cita.
              && (operations.toDelete.length === 0 || operations.goldenOffer.scheduleToday === true)));
        allowed = isStaff
          && (!editsDetails || isAdmin || (editable && (isSales || isMedical)) || onlySellsGoldenOffer);
        const targetStatus = req.body?.status;
        if (targetStatus !== undefined && targetStatus !== appointment.status) {
          allowed = allowed && (transitions[`${appointment.status}:${targetStatus}`]?.includes(role ?? '') ?? false);
        }
        break;
      }
      case 'photos':
        allowed = active && isStaff;
        break;
      case 'attend':
        // Un segundo «Atender» (doble clic, otra pestaña) no es falta de permiso.
        if (isStaff && appointment.status === 'attended') {
          res.status(409).json({ error: 'La cita ya fue atendida' });
          return;
        }
        allowed = appointment.status === 'in_progress' && isStaff;
        break;
      case 'receipt':
        allowed = active && (isAdmin || isSales);
        break;
      case 'attendees':
        allowed = active && (appointment.status === 'attended' ? isAdmin || isSales : isStaff);
        break;
    }
    if (!allowed) {
      res.status(403).json({ error: 'No tienes permiso para esta acción en el estado actual de la cita' });
      return;
    }
    next();
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al verificar permisos de la cita' });
  }
};
