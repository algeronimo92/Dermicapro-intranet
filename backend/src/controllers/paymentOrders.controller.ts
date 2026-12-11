import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { PENDING_BILLING, paymentOrderService } from '../services/paymentOrder.service';
import { PaymentOrderFactory } from '../services/paymentOrder.factory';
import { parseStartOfDay } from '../utils/dateUtils';
import { getRefundedNetByOrder, orderBalance } from '../services/paymentOrderBalance.service';
import { countAttendedSessions, withAttendedSessions } from '../services/appointmentSessions.service';
import { getPackageEvents, groupByPackage } from '../services/packageHistory.service';

export const getAllPaymentOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = '1', limit = '10', patientId, status } = req.query;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const take = parseInt(limit as string);

    const where: any = {};

    if (patientId) {
      where.patientId = patientId;
    }

    if (status) {
      where.status = status;
    }

    const [paymentOrders, total] = await Promise.all([
      prisma.paymentOrder.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          patient: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              dni: true,
            },
          },
          orders: {
            include: {
              service: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
          payments: {
            orderBy: { paymentDate: 'desc' },
            select: {
              id: true,
              amountPaid: true,
              paymentMethod: true,
              paymentType: true,
              paymentDate: true,
              voidedAt: true,
            },
          },
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
      prisma.paymentOrder.count({ where }),
    ]);

    // Pagado y saldo pendiente de cada orden, con la cuenta única.
    const refunded = await getRefundedNetByOrder(prisma, paymentOrders.map((po) => po.id));
    const paymentOrdersWithBalance = paymentOrders.map((paymentOrder) => ({
      ...paymentOrder,
      ...orderBalance(paymentOrder.totalAmount, paymentOrder.payments, refunded.get(paymentOrder.id)),
    }));

    res.json({
      data: paymentOrdersWithBalance,
      pagination: {
        page: parseInt(page as string),
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener órdenes de pago' });
  }
};

export const getPaymentOrderById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const paymentOrder = await paymentOrderService.getPaymentOrderById(id);
    const refunded = await getRefundedNetByOrder(prisma, [id]);
    const orders = await withAttendedSessions(prisma, paymentOrder.orders ?? []);
    // Por qué cada tratamiento vale lo que vale: cambio de paquete, conclusión, conclusión deshecha.
    // Un paquete pudo estar antes en otra orden (cancelada después): los totales
    // de aquella orden no se muestran como si fueran de esta.
    const packageEvents = groupByPackage(
      (await getPackageEvents(prisma, { serviceInstanceId: { in: orders.map((o) => o.id) } })).map((event) =>
        event.paymentOrderId === id ? event : { ...event, orderTotalBefore: null, orderTotalAfter: null },
      ),
    );

    res.json({
      ...paymentOrder,
      // Sesiones realizadas de cada paquete, contadas de sus citas atendidas.
      orders: orders.map((o) => ({ ...o, packageEvents: packageEvents.get(o.id) ?? [] })),
      ...orderBalance(paymentOrder.totalAmount, paymentOrder.payments ?? [], refunded.get(id)),
    });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al obtener orden de pago' });
    }
  }
};

/**
 * PUT /payment-orders/:id/status (solo admin). El estado de una orden ya no se
 * fija a mano: sale de sus paquetes y de lo pagado. Esta ruta lo vuelve a
 * calcular; si el estado pedido no es el que corresponde, lo dice y no cambia
 * nada. Para cancelar una orden están /cancel y /void.
 */
export const updatePaymentOrderStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status || !['pending', 'partial', 'paid', 'cancelled'].includes(status)) {
      throw new AppError('Estado inválido. Debe ser uno de: pending, partial, paid, cancelled', 400);
    }

    const paymentOrder = await paymentOrderService.updatePaymentOrderStatus(id);
    if (paymentOrder.status !== status) {
      throw new AppError(
        `El estado de una orden se calcula de sus pagos: a esta le corresponde «${paymentOrder.status}». ` +
        'Para cancelarla use cancelar o anular la orden',
        409,
      );
    }

    res.json(paymentOrder);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al actualizar estado de orden de pago' });
    }
  }
};

export const getPaymentOrdersByPatient = async (req: Request, res: Response): Promise<void> => {
  try {
    const { patientId } = req.params;

    const paymentOrders = await paymentOrderService.getPatientPaymentOrders(patientId);

    // Pagado y saldo pendiente de cada orden, con la cuenta única.
    const refunded = await getRefundedNetByOrder(prisma, paymentOrders.map((po) => po.id));
    const paymentOrdersWithBalance = paymentOrders.map((paymentOrder) => ({
      ...paymentOrder,
      ...orderBalance(paymentOrder.totalAmount, paymentOrder.payments ?? [], refunded.get(paymentOrder.id)),
    }));

    res.json(paymentOrdersWithBalance);
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener órdenes de pago del paciente' });
  }
};

export const getPaymentOrderSummary = async (req: Request, res: Response): Promise<void> => {
  try {
    const { patientId } = req.params;

    const [paymentOrders, patient, ordersWithoutPaymentOrder] = await Promise.all([
      prisma.paymentOrder.findMany({
        where: { patientId, status: { not: 'cancelled' } },
        include: {
          payments: { where: { voidedAt: null } },
          orders: { include: { service: { select: { id: true, name: true } } } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.patient.findUnique({
        where: { id: patientId },
        select: { accountBalance: true },
      }),
      prisma.serviceInstance.findMany({
        where: { patientId, ...PENDING_BILLING },
        include: { service: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    if (!patient) {
      res.status(404).json({ error: 'Paciente no encontrado' });
      return;
    }

    // Pagado y saldo pendiente de cada orden, con la cuenta única. El saldo de
    // una orden nunca es negativo: una orden pagada de más no le resta deuda a otra.
    const refunded = await getRefundedNetByOrder(prisma, paymentOrders.map((po) => po.id));
    const figures = new Map(
      paymentOrders.map((po) => [po.id, orderBalance(po.totalAmount, po.payments, refunded.get(po.id))]),
    );

    const summary = paymentOrders.reduce(
      (acc, po) => {
        const { totalPaid: paid, balance } = figures.get(po.id)!;

        acc.totalBilled += parseFloat(po.totalAmount.toString());
        acc.totalPaid += paid;
        acc.totalBalance += balance;

        if (po.status === 'pending') acc.pendingCount++;
        if (po.status === 'partial') acc.partialCount++;
        if (po.status === 'paid') acc.paidCount++;

        return acc;
      },
      { totalBilled: 0, totalPaid: 0, totalBalance: 0, pendingCount: 0, partialCount: 0, paidCount: 0 }
    );

    // Sesiones realizadas de cada paquete, contadas de sus citas atendidas (la
    // columna completed_sessions nunca se escribe).
    const attended = await countAttendedSessions(prisma, [
      ...paymentOrders.flatMap((po) => po.orders.map((o) => o.id)),
      ...ordersWithoutPaymentOrder.map((o) => o.id),
    ]);

    const ordersWithoutPOTotal = ordersWithoutPaymentOrder.reduce(
      (sum, o) => sum + parseFloat(o.finalPrice.toString()),
      0
    );

    const pendingPaymentOrders = paymentOrders
      .filter((po) => po.status === 'pending' || po.status === 'partial')
      .map((po) => {
        const { totalPaid, balance } = figures.get(po.id)!;
        return {
          id: po.id,
          totalAmount: parseFloat(po.totalAmount.toString()),
          totalPaid,
          balance,
          status: po.status,
          createdAt: po.createdAt,
          orders: po.orders.map((o) => ({
            id: o.id,
            service: o.service,
            finalPrice: parseFloat(o.finalPrice.toString()),
            totalSessions: o.totalSessions,
            attendedSessions: attended.get(o.id) ?? 0,
          })),
        };
      });

    res.json({
      ...summary,
      totalPaymentOrders: paymentOrders.length,
      totalPending: summary.totalBalance + ordersWithoutPOTotal,
      accountBalance: parseFloat(patient.accountBalance.toString()),
      pendingPaymentOrders,
      ordersWithoutPaymentOrder: ordersWithoutPaymentOrder.map((o) => ({
        id: o.id,
        service: o.service,
        finalPrice: parseFloat(o.finalPrice.toString()),
        totalSessions: o.totalSessions,
        attendedSessions: attended.get(o.id) ?? 0,
        createdAt: o.createdAt,
      })),
    });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener resumen de orden de pago' });
  }
};

// ========== NUEVOS ENDPOINTS PARA N:1 RELATIONSHIP ==========

/**
 * Crea una orden de pago para una o múltiples órdenes
 */
export const createPaymentOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { serviceInstanceIds, patientId, dueDate, priceOverrides } = req.body;

    if (!serviceInstanceIds || !Array.isArray(serviceInstanceIds) || serviceInstanceIds.length === 0) {
      throw new AppError('serviceInstanceIds es requerido y debe ser un array no vacío', 400);
    }

    if (!patientId) {
      throw new AppError('patientId es requerido', 400);
    }

    if (priceOverrides !== undefined && !Array.isArray(priceOverrides)) {
      throw new AppError('priceOverrides debe ser una lista', 400);
    }

    const paymentOrderDto = PaymentOrderFactory.createFromServiceInstanceIds(
      serviceInstanceIds,
      patientId,
      req.user!.id,
      dueDate ? parseStartOfDay(dueDate) : undefined
    );

    // Los precios que el usuario cambió al generar la orden se guardan en la
    // misma transacción que la orden, con sus candados (setNegotiatedPrice).
    const paymentOrder = await paymentOrderService.createPaymentOrder({
      ...paymentOrderDto,
      priceOverrides: (priceOverrides ?? []) as { id: string; finalPrice: unknown }[],
    });

    res.status(201).json(paymentOrder);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al crear orden de pago' });
    }
  }
};

/**
 * Obtiene las órdenes sin orden de pago de un paciente
 */
export const getOrdersWithoutPaymentOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { patientId } = req.params;

    const orders = await paymentOrderService.getOrdersWithoutPaymentOrder(patientId);

    res.json(await withAttendedSessions(prisma, orders));
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener órdenes sin orden de pago' });
  }
};

/**
 * Cancela una orden de pago (solo si no tiene pagos)
 */
export const cancelPaymentOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const paymentOrder = await paymentOrderService.cancelPaymentOrder(id);

    res.json(paymentOrder);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al cancelar orden de pago' });
    }
  }
};

/**
 * Anula una orden de pago con pagos asociados (solo admins). Anula en cascada
 * los pagos registrados, revierte saldo a favor cuando corresponde, desasocia
 * las órdenes y marca la orden de pago como cancelada con auditoría.
 */
export const voidPaymentOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    if (!reason || !String(reason).trim()) {
      throw new AppError('Debe indicar un motivo de anulación', 400);
    }

    const paymentOrder = await paymentOrderService.voidPaymentOrderWithPayments(
      id,
      req.user!.id,
      String(reason).trim()
    );

    res.json(paymentOrder);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al anular orden de pago' });
    }
  }
};

/**
 * Actualiza automáticamente el estado de una orden de pago basándose en pagos
 */
export const autoUpdatePaymentOrderStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const paymentOrder = await paymentOrderService.getPaymentOrderById(
      (await paymentOrderService.updatePaymentOrderStatus(id)).id,
    );
    const refunded = await getRefundedNetByOrder(prisma, [id]);

    res.json({
      ...paymentOrder,
      ...orderBalance(paymentOrder.totalAmount, paymentOrder.payments ?? [], refunded.get(id)),
    });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al actualizar estado de orden de pago' });
    }
  }
};
