import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { ROLES } from '../constants/roles';
import { EARNED_COMMISSION_STATUSES } from '../services/commission.service';
import { dbRoleContext } from '../config/dbRoleContext';
import { APPOINTMENT_INTERESTS_INCLUDE } from '../services/appointmentInterest.service';
import { assertReleasable, getCommissionReleases } from '../services/commissionRelease.service';
import {
  COMMISSION_ORIGIN,
  createManualCommission,
  parseManualAmount,
  parseManualCommission,
} from '../services/manualCommission.service';

// Si una comisión ya se libera (cita atendida y tratamiento pagado en parte) es
// un dato del sistema, no depende de lo que el rol de quien consulta pueda leer
// de pagos: se calcula como dueño de la base. Las consultas de Prisma son
// perezosas, por eso se esperan DENTRO del contexto.
const asOwner = <T>(query: () => PromiseLike<T>): Promise<T> =>
  dbRoleContext.run({ dbRole: null }, async () => await query());

/** Lo que la lista muestra de la cita: paciente, por qué vino y qué se hizo. */
const COMMISSION_APPOINTMENT_SELECT = {
  id: true,
  scheduledDate: true,
  status: true,
  attendedAt: true,
  patient: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      dni: true,
    },
  },
  interests: APPOINTMENT_INTERESTS_INCLUDE,
  appointmentServices: {
    where: { deletedAt: null },
    select: {
      serviceInstance: {
        select: {
          id: true,
          saleOrigin: true,
          service: { select: { id: true, name: true } },
          servicePackage: { select: { id: true, label: true, sessions: true } },
        },
      },
    },
  },
} as const;


/**
 * Obtener todas las comisiones con filtros
 */
export const getAllCommissions = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      page = '1',
      limit = '20',
      status,
      salesPersonId,
      startDate,
      endDate,
      serviceId,
      appointmentId,
      origin,
    } = req.query;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const take = parseInt(limit as string);

    const where: any = {};

    // Filtro por estado
    if (status) {
      where.status = status;
    }

    // Sólo administración ve las de todos; el resto (ventas y personal de
    // cabina), las suyas.
    if (req.user?.roleName !== ROLES.ADMIN) {
      where.salesPersonId = req.user!.id;
    } else if (salesPersonId) {
      where.salesPersonId = salesPersonId;
    }

    // Las de una cita (para saber si un tratamiento ya tiene la suya).
    if (typeof appointmentId === 'string' && appointmentId !== '') {
      where.appointmentId = appointmentId;
    }

    // Automáticas (de quien separó la cita) o manuales (cambio en cabina).
    if (origin === COMMISSION_ORIGIN.AUTOMATIC || origin === COMMISSION_ORIGIN.MANUAL) {
      where.origin = origin;
    }

    // Filtro por servicio
    if (serviceId) {
      where.serviceId = serviceId;
    }

    // Filtro por rango de fechas
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        where.createdAt.gte = new Date(startDate as string);
      }
      if (endDate) {
        where.createdAt.lte = new Date(endDate as string);
      }
    }

    const [commissions, total] = await Promise.all([
      prisma.commission.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          salesPerson: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          appointment: { select: COMMISSION_APPOINTMENT_SELECT },
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },
          service: {
            select: {
              id: true,
              name: true,
            },
          },
          servicePackage: {
            select: {
              id: true,
              label: true,
              sessions: true,
              price: true,
            },
          },
          serviceInstance: {
            select: {
              id: true,
              finalPrice: true,
              totalSessions: true,
            },
          },
          approvedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },
          paidBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      }),
      prisma.commission.count({ where }),
    ]);

    // Calcular totales por estado
    const totals = await prisma.commission.groupBy({
      by: ['status'],
      where: where.salesPersonId ? { salesPersonId: where.salesPersonId } : {},
      _sum: {
        commissionAmount: true,
      },
      _count: true,
    });

    // ¿Ya se libera cada una? Cita atendida y tratamiento pagado al menos en parte.
    const releases = await asOwner(() => getCommissionReleases(prisma, commissions));

    res.json({
      data: commissions.map((commission) => ({ ...commission, release: releases.get(commission.id) ?? null })),
      pagination: {
        page: parseInt(page as string),
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
      summary: {
        totals: totals.map((t) => ({
          status: t.status,
          count: t._count,
          amount: t._sum.commissionAmount || 0,
        })),
      },
    });
  } catch (error) {
    logUnexpectedError(req, error);
    console.error('Error fetching commissions:', error);
    res.status(500).json({ error: 'Error al obtener comisiones' });
  }
};

/**
 * Registrar a mano la comisión de un cambio en cabina (upselling). Nace
 * pendiente; administración la aprueba o la rechaza.
 */
export const createCommission = async (req: Request, res: Response): Promise<void> => {
  try {
    const input = parseManualCommission(req.body ?? {}, {
      id: req.user!.id,
      isAdmin: req.user!.roleName === ROLES.ADMIN,
    });

    const commission = await prisma.$transaction((tx) => createManualCommission(tx, input));

    res.status(201).json(commission);
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    logUnexpectedError(req, error);
    console.error('Error creating manual commission:', error);
    res.status(500).json({ error: 'Error al registrar la comisión' });
  }
};

/**
 * Obtener una comisión por ID
 */
export const getCommissionById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const commission = await prisma.commission.findUnique({
      where: { id },
      include: {
        salesPerson: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        appointment: {
          include: {
            patient: true,
          },
        },
        service: true,
        servicePackage: true,
        serviceInstance: {
          include: {
            service: true,
            servicePackage: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        paidBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    if (!commission) {
      throw new AppError('Comisión no encontrada', 404);
    }

    // Verificar permisos: solo admin o el vendedor pueden ver la comisión
    if (req.user?.roleName !== ROLES.ADMIN && commission.salesPersonId !== req.user?.id) {
      throw new AppError('No autorizado', 403);
    }

    res.json(commission);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error fetching commission:', error);
      res.status(500).json({ error: 'Error al obtener comisión' });
    }
  }
};

/**
 * Obtener resumen de comisiones por vendedor
 */
export const getCommissionsSummaryBySales = async (req: Request, res: Response): Promise<void> => {
  try {
    const { startDate, endDate } = req.query;

    const where: any = {};

    // Filtro por rango de fechas
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        where.createdAt.gte = new Date(startDate as string);
      }
      if (endDate) {
        where.createdAt.lte = new Date(endDate as string);
      }
    }

    // Agrupar por vendedor y estado
    const summary = await prisma.commission.groupBy({
      by: ['salesPersonId', 'status'],
      where,
      _sum: {
        commissionAmount: true,
      },
      _count: true,
    });

    // Obtener información de vendedores
    const salesPersonIds = [...new Set(summary.map((s) => s.salesPersonId))];
    const salesPersons = await prisma.user.findMany({
      where: {
        id: { in: salesPersonIds },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
      },
    });

    // Agrupar por vendedor
    const result = salesPersons.map((person) => {
      const personCommissions = summary.filter((s) => s.salesPersonId === person.id);

      const byStatus = personCommissions.reduce(
        (acc, curr) => {
          const amount = curr._sum.commissionAmount || 0;
          acc[curr.status] = {
            count: curr._count,
            amount: Number(amount),
          };
          return acc;
        },
        {} as Record<string, { count: number; amount: number }>
      );

      // Los totales son lo ganado: las canceladas y rechazadas quedan en
      // byStatus, pero no suman.
      const earned = personCommissions.filter((curr) =>
        (EARNED_COMMISSION_STATUSES as readonly string[]).includes(curr.status)
      );

      const totalAmount = earned.reduce(
        (sum, curr) => {
          const amount = curr._sum.commissionAmount || 0;
          return sum + Number(amount);
        },
        0
      );

      const totalCount = earned.reduce((sum, curr) => sum + curr._count, 0);

      return {
        salesPerson: person,
        byStatus,
        totalAmount,
        totalCount,
      };
    });

    res.json(result);
  } catch (error) {
    logUnexpectedError(req, error);
    console.error('Error fetching commissions summary:', error);
    res.status(500).json({ error: 'Error al obtener resumen de comisiones' });
  }
};

/**
 * Aprobar una comisión
 */
export const approveCommission = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { notes } = req.body;

    // Una manual la escribió quien hizo el cambio en cabina: al aprobarla,
    // administración puede corregir el monto. La automática sale del catálogo.
    const correctedAmount = req.body.commissionAmount !== undefined && req.body.commissionAmount !== null
      && req.body.commissionAmount !== ''
      ? parseManualAmount(req.body.commissionAmount)
      : undefined;

    // Verificar que existe y obtener la cita asociada
    const existing = await prisma.commission.findUnique({
      where: { id },
      include: {
        appointment: {
          select: {
            id: true,
            status: true,
            attendedAt: true,
          },
        },
      },
    });

    if (!existing) {
      throw new AppError('Comisión no encontrada', 404);
    }

    if (existing.status !== 'pending') {
      throw new AppError(`No se puede aprobar una comisión con estado: ${existing.status}`, 400);
    }

    // Se libera cuando el paciente vino a su cita y pagó al menos una parte
    // del tratamiento.
    const releases = await getCommissionReleases(prisma, [existing]);
    assertReleasable(releases.get(existing.id));

    if (correctedAmount !== undefined) {
      if (existing.origin !== COMMISSION_ORIGIN.MANUAL) {
        throw new AppError('Sólo se puede corregir el monto de una comisión registrada a mano', 400);
      }
      if (correctedAmount > Number(existing.baseAmount)) {
        throw new AppError(
          `La comisión no puede ser mayor que el precio del tratamiento (S/ ${Number(existing.baseAmount).toFixed(2)})`,
          400,
        );
      }
    }

    const amountChanged = correctedAmount !== undefined && correctedAmount !== Number(existing.commissionAmount);
    const adminNotes = [
      amountChanged
        ? `Monto corregido al aprobar: S/ ${Number(existing.commissionAmount).toFixed(2)} → S/ ${correctedAmount!.toFixed(2)}`
        : null,
      typeof notes === 'string' && notes.trim() !== '' ? `Administración: ${notes.trim()}` : null,
    ].filter(Boolean).join('\n');

    // Sólo si sigue pendiente: dos aprobaciones a la vez, o un rechazo que se
    // adelantó, no pisan el estado.
    const claimed = await prisma.commission.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'approved' },
    });
    if (claimed.count === 0) {
      throw new AppError('La comisión ya no está pendiente. Actualice la lista', 409);
    }

    // Aprobar
    const commission = await prisma.commission.update({
      where: { id },
      data: {
        status: 'approved',
        approvedAt: new Date(),
        approvedById: req.user!.id,
        // La explicación de quien registró una manual no se pierde: la nota de
        // administración se agrega debajo.
        // Lo que ya decía (la explicación de quien la registró, o «vino por…»)
        // no se pierde: lo de administración se agrega debajo.
        notes: adminNotes ? [existing.notes, adminNotes].filter(Boolean).join('\n') : existing.notes,
        commissionAmount: correctedAmount,
      },
      include: {
        salesPerson: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        service: true,
        servicePackage: true,
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    res.json(commission);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error approving commission:', error);
      res.status(500).json({ error: 'Error al aprobar comisión' });
    }
  }
};

/**
 * Rechazar una comisión
 */
export const rejectCommission = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { rejectionReason } = req.body;

    if (!rejectionReason) {
      throw new AppError('El motivo de rechazo es requerido', 400);
    }

    // Verificar que existe
    const existing = await prisma.commission.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new AppError('Comisión no encontrada', 404);
    }

    if (existing.status !== 'pending') {
      throw new AppError(`No se puede rechazar una comisión con estado: ${existing.status}`, 400);
    }

    // Rechazar
    const commission = await prisma.commission.update({
      where: { id },
      data: {
        status: 'rejected',
        rejectionReason,
        approvedById: req.user!.id,
        approvedAt: new Date(),
      },
      include: {
        salesPerson: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        service: true,
        servicePackage: true,
      },
    });

    res.json(commission);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error rejecting commission:', error);
      res.status(500).json({ error: 'Error al rechazar comisión' });
    }
  }
};

/**
 * Marcar comisión como pagada
 */
export const markAsPaid = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { paymentMethod, paymentReference, notes } = req.body;

    // Verificar que existe
    const existing = await prisma.commission.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new AppError('Comisión no encontrada', 404);
    }

    if (existing.status !== 'approved') {
      throw new AppError(`No se puede pagar una comisión con estado: ${existing.status}. Debe ser aprobada primero.`, 400);
    }

    // Marcar como pagada
    const commission = await prisma.commission.update({
      where: { id },
      data: {
        status: 'paid',
        paidAt: new Date(),
        paidById: req.user!.id,
        paymentMethod: paymentMethod || 'cash',
        paymentReference,
        notes: notes || existing.notes,
      },
      include: {
        salesPerson: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        service: true,
        servicePackage: true,
        paidBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    res.json(commission);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error marking commission as paid:', error);
      res.status(500).json({ error: 'Error al marcar comisión como pagada' });
    }
  }
};

/**
 * Aprobar múltiples comisiones en lote
 */
export const batchApprove = async (req: Request, res: Response): Promise<void> => {
  try {
    const { commissionIds, notes } = req.body;

    if (!commissionIds || !Array.isArray(commissionIds) || commissionIds.length === 0) {
      throw new AppError('Se requiere un array de IDs de comisiones', 400);
    }

    // Verificar que todas las comisiones tengan citas atendidas
    const commissions = await prisma.commission.findMany({
      where: {
        id: { in: commissionIds },
      },
      include: {
        appointment: {
          select: {
            id: true,
            status: true,
          },
        },
      },
    });

    // Validar que todas las citas fueron atendidas
    const notAttendedCommissions = commissions.filter(
      c => !c.appointment || c.appointment.status !== 'attended'
    );

    if (notAttendedCommissions.length > 0) {
      throw new AppError(
        `No se pueden aprobar ${notAttendedCommissions.length} comisión(es): las citas no han sido atendidas`,
        400
      );
    }

    // ...y que el paciente ya pagó al menos una parte del tratamiento. Sólo
    // importa en las pendientes: las demás no se van a tocar.
    const releases = await getCommissionReleases(prisma, commissions);
    const unpaid = commissions.filter(
      (c) => c.status === 'pending' && releases.get(c.id)?.waitingFor === 'payment',
    );
    if (unpaid.length > 0) {
      throw new AppError(
        `No se pueden aprobar ${unpaid.length} comisión(es) todavía: el paciente aún no ha pagado nada del tratamiento. Quítelas de la selección`,
        409,
      );
    }

    // Actualizar en lote solo las que están pending
    const result = await prisma.commission.updateMany({
      where: {
        id: { in: commissionIds },
        status: 'pending',
      },
      data: {
        status: 'approved',
        approvedAt: new Date(),
        approvedById: req.user!.id,
        notes,
      },
    });

    res.json({
      message: `${result.count} comisión(es) aprobada(s) correctamente`,
      count: result.count,
    });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error batch approving commissions:', error);
      res.status(500).json({ error: 'Error al aprobar comisiones en lote' });
    }
  }
};

/**
 * Marcar múltiples comisiones como pagadas en lote
 */
export const batchMarkAsPaid = async (req: Request, res: Response): Promise<void> => {
  try {
    const { commissionIds, paymentMethod, paymentReference, notes } = req.body;

    if (!commissionIds || !Array.isArray(commissionIds) || commissionIds.length === 0) {
      throw new AppError('Se requiere un array de IDs de comisiones', 400);
    }

    // Actualizar en lote
    const result = await prisma.commission.updateMany({
      where: {
        id: { in: commissionIds },
        status: 'approved',
      },
      data: {
        status: 'paid',
        paidAt: new Date(),
        paidById: req.user!.id,
        paymentMethod: paymentMethod || 'cash',
        paymentReference,
        notes,
      },
    });

    res.json({
      message: `${result.count} comisión(es) marcada(s) como pagada(s) correctamente`,
      count: result.count,
    });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error batch marking commissions as paid:', error);
      res.status(500).json({ error: 'Error al marcar comisiones como pagadas en lote' });
    }
  }
};

/**
 * Cancelar una comisión
 */
export const cancelCommission = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { notes } = req.body;

    // Verificar que existe
    const existing = await prisma.commission.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new AppError('Comisión no encontrada', 404);
    }

    if (existing.status === 'paid') {
      throw new AppError('No se puede cancelar una comisión ya pagada', 400);
    }

    // Cancelar
    const commission = await prisma.commission.update({
      where: { id },
      data: {
        status: 'cancelled',
        notes: notes || existing.notes,
      },
      include: {
        salesPerson: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        service: true,
        servicePackage: true,
      },
    });

    res.json(commission);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error cancelling commission:', error);
      res.status(500).json({ error: 'Error al cancelar comisión' });
    }
  }
};
