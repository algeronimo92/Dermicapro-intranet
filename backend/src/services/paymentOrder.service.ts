import { PaymentOrder, PaymentOrderStatus, Prisma, ServiceInstance } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';
import prisma from '../config/database';
import { lockPaymentOrder, recalculatePaymentOrder } from './paymentOrderBalance.service';
import { assertOrderHasNoRefund, voidPaymentInTx } from './payments.service';
import { setNegotiatedPrice } from './serviceInstancePricing.service';

/**
 * Paquetes vendidos que todavía no están en ninguna orden de pago y hay que
 * cobrar: los que siguen abiertos y los concluidos con sesiones hechas (lo ya
 * realizado se sigue debiendo, al precio que dejó la conclusión). Un
 * tratamiento cancelado sin sesiones queda en S/ 0 y no se cobra. Los
 * concluidos antes de que la conclusión ajustara el precio (sin registro en el
 * historial de ajustes) siguen fuera, como estaban.
 */
export const PENDING_BILLING = {
  paymentOrderId: null,
  OR: [
    { concludedAt: null },
    {
      finalPrice: { gt: 0 },
      adjustments: { some: { kind: 'early_conclusion', revertedBy: { is: null } } },
    },
  ],
} satisfies Prisma.ServiceInstanceWhereInput;

interface CreatePaymentOrderDto {
  serviceInstanceIds: string[];
  patientId: string;
  createdById: string;
  dueDate?: Date;
  /** Precios pactados al generar la orden (sólo los que cambian). */
  priceOverrides?: { id: string; finalPrice: unknown }[];
}

interface PaymentOrderWithServiceInstances extends PaymentOrder {
  orders?: (ServiceInstance & { service?: any })[];
  payments?: any[];
}

export class PaymentOrderService {
  /**
   * Crea una orden de pago para una o múltiples órdenes
   * @param dto Datos para crear la orden de pago
   * @returns La orden de pago creada con sus órdenes asociadas
   */
  async createPaymentOrder(dto: CreatePaymentOrderDto): Promise<PaymentOrderWithServiceInstances> {
    const { serviceInstanceIds, patientId, createdById, dueDate, priceOverrides = [] } = dto;

    // Validar que se proporcionaron órdenes
    if (!serviceInstanceIds || serviceInstanceIds.length === 0) {
      throw new AppError('Debe seleccionar al menos una orden para generar la orden de pago', 400);
    }
    const ids = [...new Set(serviceInstanceIds)];
    if (priceOverrides.some((override) => !ids.includes(override.id))) {
      throw new AppError('Sólo se puede cambiar el precio de los tratamientos incluidos en la orden de pago', 400);
    }

    // Todo en una transacción: los precios pactados, la orden y su vínculo con
    // los paquetes se guardan juntos o no se guarda nada.
    const paymentOrder = await prisma.$transaction(async (tx) => {
      const orders = await tx.serviceInstance.findMany({
        where: { id: { in: ids } },
        include: { service: true },
      });

      // Validar que todas las órdenes existen
      if (orders.length !== ids.length) {
        throw new AppError('Una o más órdenes no existen', 404);
      }

      // Validar que todas las órdenes pertenecen al mismo paciente
      if (orders.some((order) => order.patientId !== patientId)) {
        throw new AppError('Todas las órdenes deben pertenecer al mismo paciente', 400);
      }

      // Validar que ninguna orden ya tiene orden de pago
      const alreadyBilled = orders.filter((order) => order.paymentOrderId !== null);
      if (alreadyBilled.length > 0) {
        const billedServiceNames = alreadyBilled
          .map((o) => o.service?.name || `Orden ${o.id.slice(0, 8)}`)
          .join(', ');
        throw new AppError(`Las siguientes órdenes ya tienen orden de pago: ${billedServiceNames}`, 400);
      }

      // Precio pactado antes de empezar: con sus candados (ver setNegotiatedPrice).
      for (const override of priceOverrides) {
        await setNegotiatedPrice(tx, { serviceInstanceId: override.id, patientId, finalPrice: override.finalPrice });
      }

      const newPaymentOrder = await tx.paymentOrder.create({
        data: {
          patientId,
          totalAmount: 0, // lo fija el recálculo, con los precios ya guardados
          status: PaymentOrderStatus.pending,
          dueDate: dueDate || null,
          createdById,
        },
      });

      // Sólo se vinculan los paquetes que siguen sin orden: si otra persona
      // generó una orden con alguno a la vez, no se factura dos veces.
      const linked = await tx.serviceInstance.updateMany({
        where: { id: { in: ids }, paymentOrderId: null },
        data: { paymentOrderId: newPaymentOrder.id },
      });
      if (linked.count !== ids.length) {
        throw new AppError('Alguno de los tratamientos ya tiene orden de pago. Actualice la página', 409);
      }

      await recalculatePaymentOrder(tx, newPaymentOrder.id);

      // Retornar la orden de pago con sus órdenes
      return await tx.paymentOrder.findUnique({
        where: { id: newPaymentOrder.id },
        include: {
          orders: {
            include: {
              service: true,
            },
          },
          patient: true,
          payments: true,
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      });
    });

    if (!paymentOrder) {
      throw new AppError('Error al crear la orden de pago', 500);
    }

    return paymentOrder;
  }

  /**
   * Obtiene una orden de pago por ID con todas sus órdenes y pagos
   */
  async getPaymentOrderById(paymentOrderId: string): Promise<PaymentOrderWithServiceInstances> {
    const paymentOrder = await prisma.paymentOrder.findUnique({
      where: { id: paymentOrderId },
      include: {
        orders: {
          include: {
            service: true,
          },
        },
        patient: true,
        payments: {
          include: {
            createdBy: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
            // Quién anuló el pago: se muestra junto al motivo.
            voidedBy: { select: { id: true, firstName: true, lastName: true } },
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
        cancelledBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    if (!paymentOrder) {
      throw new AppError('Orden de pago no encontrada', 404);
    }

    return paymentOrder;
  }

  /**
   * Obtiene todas las órdenes de pago de un paciente
   */
  async getPatientPaymentOrders(patientId: string): Promise<PaymentOrderWithServiceInstances[]> {
    const paymentOrders = await prisma.paymentOrder.findMany({
      where: { patientId },
      include: {
        orders: {
          include: {
            service: true,
          },
        },
        payments: {
          include: {
            createdBy: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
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
      orderBy: {
        createdAt: 'desc',
      },
    });

    return paymentOrders;
  }

  /**
   * Deja el total y el estado de la orden como corresponde a sus paquetes y a
   * lo pagado (recálculo único) y la devuelve completa.
   */
  async updatePaymentOrderStatus(paymentOrderId: string): Promise<PaymentOrder> {
    await prisma.$transaction((tx) => recalculatePaymentOrder(tx, paymentOrderId));
    return this.getPaymentOrderById(paymentOrderId);
  }

  /**
   * Obtiene las órdenes sin orden de pago de un paciente
   */
  async getOrdersWithoutPaymentOrder(patientId: string): Promise<ServiceInstance[]> {
    const orders = await prisma.serviceInstance.findMany({
      where: { patientId, ...PENDING_BILLING },
      include: {
        service: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return orders;
  }

  /**
   * Cancela una orden de pago (solo si no tiene pagos registrados)
   */
  async cancelPaymentOrder(paymentOrderId: string): Promise<PaymentOrder> {
    return await prisma.$transaction(async (tx) => {
      // Con la orden bloqueada: no puede entrarle un pago entre la comprobación
      // y la cancelación.
      const order = await lockPaymentOrder(tx, paymentOrderId);
      if (order.status === PaymentOrderStatus.cancelled) {
        throw new AppError('La orden de pago ya está cancelada', 400);
      }
      if ((await tx.payment.count({ where: { paymentOrderId } })) > 0) {
        throw new AppError('No se puede cancelar una orden de pago con pagos registrados', 400);
      }

      // Desasociar las órdenes de la orden de pago
      await tx.serviceInstance.updateMany({
        where: { paymentOrderId },
        data: { paymentOrderId: null },
      });

      // Marcar la orden de pago como cancelada
      return await tx.paymentOrder.update({
        where: { id: paymentOrderId },
        data: { status: PaymentOrderStatus.cancelled },
      });
    });
  }

  /**
   * Anula una orden de pago que ya tiene pagos registrados (solo admins).
   * Anula en cascada cada pago activo (revirtiendo saldo a favor cuando corresponde),
   * desasocia las órdenes y marca la orden de pago como cancelada con auditoría.
   */
  async voidPaymentOrderWithPayments(
    paymentOrderId: string,
    adminUserId: string,
    reason: string
  ): Promise<PaymentOrder> {
    return await prisma.$transaction(async (tx) => {
      // Todo se lee con la orden ya bloqueada: un pago o una devolución a saldo
      // simultáneos esperan y no quedan a medias.
      const order = await lockPaymentOrder(tx, paymentOrderId);
      if (order.status === PaymentOrderStatus.cancelled) {
        throw new AppError('La orden de pago ya está cancelada', 400);
      }
      await assertOrderHasNoRefund(tx, paymentOrderId);

      const payments = await tx.payment.findMany({
        where: { paymentOrderId, voidedAt: null },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      for (const payment of payments) {
        await voidPaymentInTx(tx, payment.id, adminUserId, reason);
      }

      await tx.serviceInstance.updateMany({
        where: { paymentOrderId },
        data: { paymentOrderId: null },
      });

      return await tx.paymentOrder.update({
        where: { id: paymentOrderId },
        data: {
          status: PaymentOrderStatus.cancelled,
          cancelledAt: new Date(),
          cancelledById: adminUserId,
          cancelReason: reason,
        },
      });
    });
  }
}

export const paymentOrderService = new PaymentOrderService();
