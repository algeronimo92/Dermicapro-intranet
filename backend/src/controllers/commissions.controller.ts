import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { ROLES } from '../constants/roles';
import { EARNED_COMMISSION_STATUSES } from '../services/commission.service';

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
    } = req.query;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const take = parseInt(limit as string);

    const where: any = {};

    // Filtro por estado
    if (status) {
      where.status = status;
    }

    // Filtro por vendedor
    if (req.user?.roleName === ROLES.SALES) {
      // Si es vendedor, solo ver sus propias comisiones
      where.salesPersonId = req.user.id;
    } else if (salesPersonId) {
      where.salesPersonId = salesPersonId;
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
          appointment: {
            select: {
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

    res.json({
      data: commissions,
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

    // Validar que la cita fue atendida
    if (!existing.appointment || existing.appointment.status !== 'attended') {
      throw new AppError('No se puede aprobar la comisión: la cita no ha sido atendida', 400);
    }

    // Aprobar
    const commission = await prisma.commission.update({
      where: { id },
      data: {
        status: 'approved',
        approvedAt: new Date(),
        approvedById: req.user!.id,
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
