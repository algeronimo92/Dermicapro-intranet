import { Request, Response } from 'express';
import fs from 'fs';
import { Prisma } from '@prisma/client';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { prepareDateRange } from '../utils/dateUtils';
import { ROLES } from '../constants/roles';
import {
  ensurePackageCommission,
  lockPackageCommissions,
  releasePackageCommissions,
} from '../services/commission.service';
import { soldPackageSnapshot } from '../services/servicePackagePricing';
import { setNegotiatedPrice } from '../services/serviceInstancePricing.service';
import { lockPaymentOrder, recalculatePaymentOrder } from '../services/paymentOrderBalance.service';

/**
 * Bloquea la cita (FOR UPDATE) y devuelve su estado actual, leído de la base.
 * Atender, deshacer la atención y cancelar pasan así de a uno por cita.
 */
async function lockAppointmentStatus(tx: Prisma.TransactionClient, appointmentId: string): Promise<string> {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status::text AS status FROM appointments WHERE id = ${appointmentId} FOR UPDATE`;
  if (rows.length === 0) {
    throw new AppError('Cita no encontrada', 404);
  }
  return rows[0].status;
}

/**
 * Si una ServiceInstance se queda sin sesiones activas (en ninguna cita), intenta
 * cancelar su PaymentOrder cuando esta no tiene pagos registrados (o recalcula su
 * total si sigue cubriendo otras ServiceInstances). Si la orden de pago ya tiene
 * pagos, no se toca — queda para revisión manual vía cancelPaymentOrder.
 */
async function releaseOrphanedServiceInstanceDebt(
  tx: Prisma.TransactionClient,
  serviceInstanceId: string,
): Promise<void> {
  const order = await tx.serviceInstance.findUnique({
    where: { id: serviceInstanceId },
    include: {
      appointmentServices: { where: { deletedAt: null } },
      paymentOrder: { include: { payments: true, orders: true } },
    },
  });

  if (!order || order.appointmentServices.length > 0 || !order.paymentOrder) {
    return;
  }

  if (order.paymentOrder.payments.length > 0) {
    return;
  }

  // Orden de bloqueos de todo el sistema: primero la orden de pago, después el
  // paquete. Con la orden bloqueada se vuelve a mirar que nadie le haya
  // registrado un pago entre la lectura de arriba y este punto.
  await lockPaymentOrder(tx, order.paymentOrder.id);
  if ((await tx.payment.count({ where: { paymentOrderId: order.paymentOrder.id } })) > 0) {
    return;
  }

  await tx.serviceInstance.update({
    where: { id: order.id },
    data: { paymentOrderId: null },
  });

  const remainingOrders = order.paymentOrder.orders.filter((o) => o.id !== order.id);

  if (remainingOrders.length === 0) {
    await tx.paymentOrder.update({
      where: { id: order.paymentOrder.id },
      data: { status: 'cancelled' },
    });
  } else {
    // El paquete ya se desvinculó: el recálculo único deja el total con los que quedan.
    await recalculatePaymentOrder(tx, order.paymentOrder.id);
  }
}

/**
 * Al cancelar una cita: da de baja (soft delete) sus sesiones activas y, para
 * cada ServiceInstance que quede sin sesiones activas en ninguna cita, libera
 * la deuda pendiente asociada (ver releaseOrphanedServiceInstanceDebt).
 */
async function cancelAppointmentSessions(
  tx: Prisma.TransactionClient,
  appointmentId: string,
  userId: string,
): Promise<void> {
  const activeSessions = await tx.session.findMany({
    where: { appointmentId, deletedAt: null },
    select: { id: true, serviceInstanceId: true },
  });

  if (activeSessions.length === 0) {
    return;
  }

  await tx.session.updateMany({
    where: { id: { in: activeSessions.map((s) => s.id) } },
    data: {
      deletedAt: new Date(),
      deletedById: userId,
      deleteReason: 'Cita cancelada',
    },
  });

  const affectedServiceInstanceIds = [...new Set(activeSessions.map((s) => s.serviceInstanceId))];
  for (const serviceInstanceId of affectedServiceInstanceIds) {
    await releaseOrphanedServiceInstanceDebt(tx, serviceInstanceId);
  }
}

export const getAllAppointments = async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = '1', limit = '10', status, date, dateFrom, dateTo, userId, showCancelled, patientId } = req.query;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const take = parseInt(limit as string);

    const where: any = {};

    if (status) {
      where.status = status;
    } else if (showCancelled !== 'true') {
      // Si showCancelled no es explícitamente 'true', excluir las citas canceladas por defecto
      where.status = {
        not: 'cancelled'
      };
    }

    // ✅ Soporte para fecha única (date) o rango de fechas (dateFrom/dateTo)
    if (date) {
      const dateRange = prepareDateRange(date as string, date as string);
      where.scheduledDate = dateRange;
    } else if (dateFrom || dateTo) {
      const dateRange = prepareDateRange(dateFrom as string | undefined, dateTo as string | undefined);
      if (dateRange.gte || dateRange.lte) {
        where.scheduledDate = dateRange;
      }
    }

    if (patientId) {
      where.patientId = patientId;
    }

    if (userId && req.user?.roleName === ROLES.ADMIN) {
      where.createdById = userId;
    }

    const [appointments, total] = await Promise.all([
      prisma.appointment.findMany({
        where,
        skip,
        take,
        orderBy: { scheduledDate: 'desc' },
        include: {
          patient: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              dni: true,
              photoUrl: true,
            },
          },
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },
          attendedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },
          appointmentServices: {
            include: {
              serviceInstance: {
                include: {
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
                },
              },
            },
          },
          payments: {
            where: { paymentType: 'reservation', voidedAt: null },
            select: { id: true, receiptUrl: true, receiptUrls: true, amountPaid: true, paymentMethod: true },
            take: 1,
          },
        },
      }),
      prisma.appointment.count({ where }),
    ]);

    res.json({
      data: appointments.map(withReservationPayment),
      pagination: {
        page: parseInt(page as string),
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener citas' });
  }
};

export const getAppointmentById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patient: true,
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true, photoUrl: true },
        },
        attendedBy: {
          select: { id: true, firstName: true, lastName: true, email: true, photoUrl: true },
        },
        attendees: {
          include: {
            user: {
              select: { id: true, firstName: true, lastName: true, email: true, photoUrl: true },
            },
            addedBy: {
              select: { id: true, firstName: true, lastName: true },
            },
          },
          orderBy: { addedAt: 'asc' },
        },
        patientRecords: {
          orderBy: { createdAt: 'desc' },
        },
        appointmentServices: {
          where: { deletedAt: null },
          include: {
            serviceInstance: {
              include: {
                service: true,
                servicePackage: true,
              },
            },
          },
        },
        appointmentNotes: {
          orderBy: { createdAt: 'desc' },
          include: {
            createdBy: {
              select: { id: true, firstName: true, lastName: true, email: true },
            },
          },
        },
        payments: {
          where: { paymentType: 'reservation', voidedAt: null },
          select: { id: true, receiptUrl: true, receiptUrls: true, amountPaid: true, paymentMethod: true },
          take: 1,
        },
      },
    });

    if (!appointment) {
      throw new AppError('Cita no encontrada', 404);
    }

    res.json(withReservationPayment(appointment));
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al obtener cita' });
    }
  }
};

export const createAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { patientId, scheduledDate, durationMinutes, reservationAmount, reservationPaymentMethod, services } = req.body;

    if (!patientId || !scheduledDate) {
      throw new AppError('Faltan campos requeridos: patientId y scheduledDate', 400);
    }

    if (!services || !Array.isArray(services) || services.length === 0) {
      throw new AppError('Se requiere al menos un servicio/sesión', 400);
    }

    // Validar que todas las sesiones tengan los campos requeridos
    for (const session of services) {
      if (!session.servicePackageId || session.sessionNumber === undefined) {
        throw new AppError('Cada sesión debe tener servicePackageId y sessionNumber', 400);
      }
    }

    // Ejecutar todas las operaciones dentro de una transacción
    const appointment = await prisma.$transaction(async (tx) => {
      // ============================================
      // PASO 1: Crear el Appointment
      // ============================================
      const createdAppointment = await tx.appointment.create({
        data: {
          patientId,
          scheduledDate: new Date(scheduledDate),
          durationMinutes: durationMinutes ? parseInt(durationMinutes) : 60,
          createdById: req.user!.id,
          status: 'reserved',
        },
      });

      // ============================================
      // PASO 2: Crear nuevos paquetes (Orders) para tempPackageIds
      // ============================================
      const tempPackageGroups = new Map<string, typeof services>();
      const newOrdersMap = new Map<string, string>(); // tempPackageId → orderId real

      services.forEach((session: any) => {
        if (session.tempPackageId) {
          if (!tempPackageGroups.has(session.tempPackageId)) {
            tempPackageGroups.set(session.tempPackageId, []);
          }
          tempPackageGroups.get(session.tempPackageId)!.push(session);
        }
      });

      for (const [tempPackageId, sessionsInPackage] of tempPackageGroups.entries()) {
        const firstSession = sessionsInPackage[0];
        const servicePackage = await tx.servicePackage.findUnique({
          where: { id: firstSession.servicePackageId },
        });

        if (!servicePackage) {
          throw new AppError(`Paquete de servicio no encontrado: ${firstSession.servicePackageId}`, 404);
        }

        // Determinar precio final: usar customPrice si está disponible, sino el precio del paquete
        const customPrice = firstSession.customPrice;
        const finalPrice = customPrice !== undefined && customPrice !== null
          ? parseFloat(customPrice.toString())
          : Number(servicePackage.price);

        // Calcular descuento si hay precio personalizado
        const discount = customPrice !== undefined && customPrice !== null
          ? Number(servicePackage.price) - finalPrice
          : 0;

        // Crear el nuevo Order
        const createdOrder = await tx.serviceInstance.create({
          data: {
            patientId,
            serviceId: servicePackage.serviceId,
            servicePackageId: servicePackage.id,
            totalSessions: servicePackage.sessions || sessionsInPackage.length,
            originalPrice: servicePackage.price,
            discount,
            finalPrice,
            ...soldPackageSnapshot(servicePackage),
            createdById: req.user!.id,
          },
        });

        // Mapear tempPackageId → orderId real
        newOrdersMap.set(tempPackageId, createdOrder.id);
      }

      // ============================================
      // PASO 3: Crear todas las sesiones (AppointmentServices)
      // ============================================
      for (const session of services) {
        let finalOrderId = session.orderId;

        // Si tiene tempPackageId, usar el orderId real recién creado
        if (session.tempPackageId) {
          finalOrderId = newOrdersMap.get(session.tempPackageId);

          if (!finalOrderId) {
            throw new AppError(
              `Orden no encontrada para tempPackageId: ${session.tempPackageId}`,
              500
            );
          }
        }

        if (!finalOrderId) {
          throw new AppError('Se requiere orderId o tempPackageId para cada sesión', 400);
        }

        // Crear AppointmentService
        await tx.session.create({
          data: {
            appointmentId: createdAppointment.id,
            serviceInstanceId: finalOrderId,
            sessionNumber: session.sessionNumber,
          },
        });
      }

      // ============================================
      // PASO 4: Crear comisiones por cada paquete/servicio vendido
      // ============================================
      // Nota: Las comisiones se generan cuando se marca la cita como "attended"

      // ============================================
      // PASO 5: Retornar appointment con todas las relaciones
      // ============================================
      const fullAppointment = await tx.appointment.findUnique({
        where: { id: createdAppointment.id },
        include: {
          patient: true,
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          appointmentServices: {
            include: {
              serviceInstance: {
                include: {
                  service: true,
                  servicePackage: true,
                },
              },
            },
          },
        },
      });

      // ============================================
      // PASO FINAL: Registrar pago de reserva y acreditar al paciente
      // ============================================
      const parsedReservation = reservationAmount ? parseFloat(reservationAmount) : 0;
      if (parsedReservation > 0 && reservationPaymentMethod && fullAppointment) {
        await tx.payment.create({
          data: {
            patientId,
            appointmentId: fullAppointment.id,
            amountPaid: parsedReservation,
            paymentMethod: reservationPaymentMethod,
            paymentType: 'reservation',
            createdById: req.user!.id,
          },
        });

        await tx.patient.update({
          where: { id: patientId },
          data: { accountBalance: { increment: parsedReservation } },
        });
      }

      return fullAppointment;
    });

    res.status(201).json(appointment);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error creating appointment:', error);
      res.status(500).json({ error: 'Error al crear cita' });
    }
  }
};

export const updateAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { scheduledDate, durationMinutes, status, sessionOperations } = req.body;

    console.log('🔍 BACKEND DEBUG: Received sessionOperations =', JSON.stringify(sessionOperations, null, 2));
    console.log('🔍 BACKEND DEBUG: Full body =', JSON.stringify(req.body, null, 2));

    // Ejecutar todas las operaciones dentro de una transacción
    const appointment = await prisma.$transaction(async (tx) => {
      const currentStatus = await lockAppointmentStatus(tx, id);

      // Marcar como atendida solo por /attend: es el camino que valida a los
      // profesionales y genera la comisión del paquete.
      if (status === 'attended' && currentStatus !== 'attended') {
        throw new AppError('Para marcar la cita como atendida use el botón Atender', 400);
      }

      // ============================================
      // PASO 1: Soft delete de sesiones marcadas
      // ============================================
      if (sessionOperations?.toDelete && sessionOperations.toDelete.length > 0) {
        // Una cita atendida ya generó comisión: primero se deshace la atención
        // (único punto que la revisa) y recién después se quitan tratamientos.
        if (currentStatus === 'attended') {
          throw new AppError(
            'No se pueden quitar tratamientos de una cita atendida. Primero deshaga la atención',
            400,
          );
        }

        // Obtener las sesiones a eliminar para saber a qué orders pertenecen
        const sessionsToDelete = await tx.session.findMany({
          where: { id: { in: sessionOperations.toDelete }, appointmentId: id },
          select: { id: true, serviceInstanceId: true },
        });

        await tx.session.updateMany({
          where: {
            id: { in: sessionOperations.toDelete },
            appointmentId: id,
          },
          data: {
            deletedAt: new Date(),
            deletedById: req.user!.id,
            deleteReason: 'Eliminado por usuario desde simulación',
          },
        });

        // Si un serviceInstance queda sin sesiones activas Y sin orden de pago → eliminarlo.
        // Nunca si tiene comisión: su FK es ON DELETE SET NULL y la comisión
        // quedaría sin paquete, fuera de la regla de una por paquete.
        const affectedOrderIds = [...new Set(sessionsToDelete.map(s => s.serviceInstanceId).filter(Boolean))];
        for (const orderId of affectedOrderIds) {
          const order = await tx.serviceInstance.findUnique({
            where: { id: orderId! },
            include: {
              appointmentServices: { where: { deletedAt: null } },
              _count: { select: { commissions: true } },
            },
          });
          if (
            order &&
            order.appointmentServices.length === 0 &&
            !order.paymentOrderId &&
            order._count.commissions === 0
          ) {
            // Eliminar primero TODAS las sesiones (incluidas soft-deleted) para liberar el FK
            await tx.session.deleteMany({ where: { serviceInstanceId: orderId! } });
            // Ahora eliminar el serviceInstance
            await tx.serviceInstance.delete({ where: { id: orderId! } });
          }
        }
      }

      // ============================================
      // PASO 2: Crear nuevos paquetes (Orders)
      // ============================================
      const newOrdersMap = new Map<string, string>(); // tempPackageId → orderId real

      if (sessionOperations?.newOrders && sessionOperations.newOrders.length > 0) {
        for (const newOrder of sessionOperations.newOrders) {
          const servicePackage = await tx.servicePackage.findUnique({
            where: { id: newOrder.servicePackageId },
          });

          if (!servicePackage) {
            throw new AppError(`Paquete de servicio no encontrado: ${newOrder.servicePackageId}`, 404);
          }

          // Obtener el paciente de la cita
          const apt = await tx.appointment.findUnique({
            where: { id },
            select: { patientId: true },
          });

          if (!apt) {
            throw new AppError('Cita no encontrada', 404);
          }

          // Crear el nuevo Order
          const createdOrder = await tx.serviceInstance.create({
            data: {
              patientId: apt.patientId,
              serviceId: servicePackage.serviceId,
              servicePackageId: servicePackage.id,
              totalSessions: newOrder.totalSessions,
              originalPrice: servicePackage.price,
              discount: 0,
              finalPrice: servicePackage.price,
              ...soldPackageSnapshot(servicePackage),
              createdById: req.user!.id,
            },
          });

          // Mapear tempPackageId → orderId real
          newOrdersMap.set(newOrder.tempPackageId, createdOrder.id);
        }
      }

      // ============================================
      // PASO 3: Crear nuevas sesiones
      // ============================================
      if (sessionOperations?.toCreate && sessionOperations.toCreate.length > 0) {
        for (const newSession of sessionOperations.toCreate) {
          let finalOrderId = newSession.orderId;

          // Si tiene tempPackageId, usar el orderId real recién creado
          if (newSession.tempPackageId) {
            finalOrderId = newOrdersMap.get(newSession.tempPackageId);

            if (!finalOrderId) {
              throw new AppError(
                `Orden no encontrada para tempPackageId: ${newSession.tempPackageId}`,
                500
              );
            }
          }

          if (!finalOrderId) {
            throw new AppError('Se requiere orderId para la nueva sesión', 400);
          }

          // Crear AppointmentService
          await tx.session.create({
            data: {
              appointmentId: id,
              serviceInstanceId: finalOrderId,
              sessionNumber: newSession.sessionNumber,
            },
          });
        }
      }

      // ============================================
      // PASO 3.5: Actualizar precios de paquetes existentes
      // ============================================
      if (sessionOperations?.orderPriceUpdates && sessionOperations.orderPriceUpdates.length > 0) {
        // Precio pactado antes de empezar: sólo mientras el paquete no tenga
        // pagos, sesiones realizadas ni comisión, y siempre del mismo paciente.
        const priced = await tx.appointment.findUnique({ where: { id }, select: { patientId: true } });
        if (!priced) {
          throw new AppError('Cita no encontrada', 404);
        }
        for (const priceUpdate of sessionOperations.orderPriceUpdates) {
          await setNegotiatedPrice(tx, {
            serviceInstanceId: priceUpdate.orderId,
            patientId: priced.patientId,
            finalPrice: priceUpdate.finalPrice,
          });
        }
      }

      // ============================================
      // PASO 3.6: Si la cita se está cancelando, liberar sesiones y deuda pendiente
      // ============================================
      if (status === 'cancelled') {
        await cancelAppointmentSessions(tx, id, req.user!.id);
      }

      // ============================================
      // PASO 3.7: Si se deshace la atención, soltar la comisión que nació en esta cita
      // ============================================
      if (currentStatus === 'attended' && status !== undefined && status !== 'attended') {
        await releasePackageCommissions(tx, id);
      }

      // ============================================
      // PASO 4: Actualizar datos básicos del Appointment
      // ============================================
      const updatedAppointment = await tx.appointment.update({
        where: { id },
        data: {
          scheduledDate: scheduledDate ? new Date(scheduledDate) : undefined,
          durationMinutes: durationMinutes ? parseInt(durationMinutes) : undefined,
          status,
        },
        include: {
          patient: true,
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          attendedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          patientRecords: {
            orderBy: { createdAt: 'desc' },
          },
          appointmentServices: {
            where: {
              deletedAt: null,  // Solo sesiones activas (no eliminadas)
            },
            include: {
              serviceInstance: {
                include: {
                  service: true,
                  servicePackage: true,
                },
              },
            },
          },
        },
      });

      return updatedAppointment;
    });

    res.json(appointment);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error updating appointment:', error);
      res.status(500).json({ error: 'Error al actualizar cita' });
    }
  }
};

export const deleteAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    // Soft delete: marca la cita como cancelada en lugar de eliminarla
    // Esto preserva el historial, comisiones y registros asociados
    await prisma.$transaction(async (tx) => {
      const currentStatus = await lockAppointmentStatus(tx, id);
      if (currentStatus === 'attended') {
        await releasePackageCommissions(tx, id);
      }

      await tx.appointment.update({
        where: { id },
        data: { status: 'cancelled' },
      });

      await cancelAppointmentSessions(tx, id, req.user!.id);
    });

    res.json({ message: 'Cita cancelada correctamente' });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al cancelar cita' });
    }
  }
};

const APPOINTMENT_INCLUDE_WITH_ATTENDEES = {
  patient: true,
  createdBy: {
    select: { id: true, firstName: true, lastName: true, email: true, photoUrl: true },
  },
  attendedBy: {
    select: { id: true, firstName: true, lastName: true, email: true, photoUrl: true },
  },
  attendees: {
    include: {
      user: {
        select: { id: true, firstName: true, lastName: true, email: true, photoUrl: true },
      },
      addedBy: {
        select: { id: true, firstName: true, lastName: true },
      },
    },
    orderBy: { addedAt: 'asc' as const },
  },
  patientRecords: { orderBy: { createdAt: 'desc' as const } },
  appointmentServices: {
    where: { deletedAt: null },
    include: { serviceInstance: { include: { service: true, servicePackage: true } } },
  },
  payments: {
    where: { paymentType: 'reservation' as const, voidedAt: null },
    select: { id: true, receiptUrl: true, receiptUrls: true, amountPaid: true, paymentMethod: true },
    take: 1,
  },
};

const withReservationPayment = (apt: any) => {
  if (!apt) return apt;
  const { payments, ...rest } = apt;
  return { ...rest, reservationPayment: payments?.[0] ?? null };
};

export const markAsAttended = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const appointment = await prisma.$transaction(async (tx) => {
      // Dos "Atender" a la vez sobre la misma cita: el segundo espera aquí y
      // después la encuentra ya atendida.
      await lockAppointmentStatus(tx, id);

      const existingAppointment = await tx.appointment.findUnique({
        where: { id },
        include: {
          appointmentServices: {
            where: { deletedAt: null },
            include: { serviceInstance: { include: { service: true, servicePackage: true } } },
          },
        },
      });

      if (!existingAppointment) {
        throw new AppError('Cita no encontrada', 404);
      }

      if (existingAppointment.status === 'attended') {
        throw new AppError('La cita ya fue atendida', 400);
      }

      // Exigir al menos un asistente registrado antes de marcar como attended
      const attendeeCount = await tx.appointmentAttendee.count({
        where: { appointmentId: id },
      });
      if (attendeeCount === 0) {
        throw new AppError('Debe agregar al menos un profesional antes de marcar como atendida', 400);
      }

      // Marcar como attended — attendedById es audit trail inmutable de quién presionó el botón
      const updatedAppointment = await tx.appointment.update({
        where: { id },
        data: {
          status: 'attended',
          attendedById: req.user!.id,
          attendedAt: new Date(),
        },
        include: APPOINTMENT_INCLUDE_WITH_ATTENDEES,
      });

      // Una comisión por paquete vendido, al atender su primera sesión; las
      // sesiones siguientes no generan nada (ver ensurePackageCommission).
      const serviceInstances = new Map(
        existingAppointment.appointmentServices.map((as) => [as.serviceInstanceId, as.serviceInstance]),
      );
      const serviceInstanceIds = [...serviceInstances.keys()].sort();
      await lockPackageCommissions(tx, serviceInstanceIds);
      for (const serviceInstanceId of serviceInstanceIds) {
        await ensurePackageCommission(tx, serviceInstances.get(serviceInstanceId)!, id);
      }

      return updatedAppointment;
    });

    res.json(withReservationPayment(appointment));
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error marking appointment as attended:', error);
      res.status(500).json({ error: 'Error al marcar cita como atendida' });
    }
  }
};

export const addAttendee = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { userId } = req.body;

    if (!userId) {
      res.status(400).json({ error: 'Se requiere userId' });
      return;
    }

    const appointment = await prisma.appointment.findUnique({ where: { id } });
    if (!appointment) {
      res.status(404).json({ error: 'Cita no encontrada' });
      return;
    }

    const canManagePostAttended = ['admin', 'sales'].includes(req.user!.roleName ?? '');
    if (appointment.status === 'attended' && !canManagePostAttended) {
      res.status(403).json({ error: 'Solo administradores o vendedores pueden modificar los asistentes de una cita ya atendida' });
      return;
    }

    const userExists = await prisma.user.findUnique({ where: { id: userId } });
    if (!userExists) {
      res.status(404).json({ error: 'Usuario no encontrado' });
      return;
    }

    await prisma.appointmentAttendee.upsert({
      where: { appointmentId_userId: { appointmentId: id, userId } },
      create: { appointmentId: id, userId, addedById: req.user!.id },
      update: {},
    });

    const updated = await prisma.appointment.findUnique({
      where: { id },
      include: APPOINTMENT_INCLUDE_WITH_ATTENDEES,
    });

    res.json(withReservationPayment(updated));
  } catch (error) {
    logUnexpectedError(req, error);
    console.error('Error adding attendee:', error);
    res.status(500).json({ error: 'Error al agregar asistente' });
  }
};

export const removeAttendee = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id, userId } = req.params;

    const appointment = await prisma.appointment.findUnique({ where: { id } });
    if (!appointment) {
      res.status(404).json({ error: 'Cita no encontrada' });
      return;
    }

    const canManagePostAttended = ['admin', 'sales'].includes(req.user!.roleName ?? '');
    if (appointment.status === 'attended' && !canManagePostAttended) {
      res.status(403).json({ error: 'Solo administradores o vendedores pueden modificar los asistentes de una cita ya atendida' });
      return;
    }

    const attendee = await prisma.appointmentAttendee.findUnique({
      where: { appointmentId_userId: { appointmentId: id, userId } },
    });

    if (!attendee) {
      res.status(404).json({ error: 'Asistente no encontrado' });
      return;
    }

    await prisma.appointmentAttendee.delete({
      where: { appointmentId_userId: { appointmentId: id, userId } },
    });

    const updated = await prisma.appointment.findUnique({
      where: { id },
      include: APPOINTMENT_INCLUDE_WITH_ATTENDEES,
    });

    res.json(withReservationPayment(updated));
  } catch (error) {
    logUnexpectedError(req, error);
    console.error('Error removing attendee:', error);
    res.status(500).json({ error: 'Error al eliminar asistente' });
  }
};

export const uploadReceipt = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const amount = req.body.amount ? parseFloat(req.body.amount) : 0;
    const paymentMethod = req.body.paymentMethod ?? 'cash';
    const files = req.files as Express.Multer.File[] | undefined;

    if (!files || files.length === 0) {
      throw new AppError('No se subieron archivos', 400);
    }

    const receiptUrls = files.map(f => `/uploads/${f.filename}`);

    const appointment = await prisma.$transaction(async (tx) => {
      const apt = await tx.appointment.findUnique({
        where: { id },
        select: { id: true, patientId: true },
      });
      if (!apt) throw new AppError('Cita no encontrada', 404);

      if (amount > 0) {
        const existing = await tx.payment.findFirst({
          where: { appointmentId: id, paymentType: 'reservation', voidedAt: null },
        });

        if (!existing) {
          await tx.payment.create({
            data: {
              patientId: apt.patientId,
              appointmentId: id,
              amountPaid: amount,
              paymentMethod,
              paymentType: 'reservation',
              receiptUrl: receiptUrls[0],
              receiptUrls,
              createdById: req.user!.id,
            },
          });

          await tx.patient.update({
            where: { id: apt.patientId },
            data: { accountBalance: { increment: amount } },
          });
        } else {
          const currentUrls = existing.receiptUrls || [];
          const mergedUrls = [...currentUrls, ...receiptUrls].slice(0, 3);
          await tx.payment.update({
            where: { id: existing.id },
            data: {
              receiptUrl: mergedUrls[0],
              receiptUrls: mergedUrls,
            },
          });
        }
      }

      return apt;
    });

    const fresh = await prisma.appointment.findUnique({
      where: { id },
      include: {
        payments: {
          where: { paymentType: 'reservation', voidedAt: null },
          select: { id: true, receiptUrl: true, receiptUrls: true, amountPaid: true, paymentMethod: true },
          take: 1,
        },
      },
    });

    res.json({ urls: receiptUrls, appointment: withReservationPayment(fresh ?? appointment) });
  } catch (error) {
    logUnexpectedError(req, error);
    const files = req.files as Express.Multer.File[] | undefined;
    if (files) files.forEach(f => { try { fs.unlinkSync(f.path); } catch {} });
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al subir comprobante' });
    }
  }
};

export const uploadTreatmentPhotos = async (req: Request, res: Response): Promise<void> => {
  try {
    const files = req.files as Express.Multer.File[];

    if (!files || files.length === 0) {
      throw new AppError('No se subieron archivos', 400);
    }

    const urls = files.map(file => `/uploads/${file.filename}`);
    res.json({ urls });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al subir fotos' });
    }
  }
};

export const addPhotosToAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { photoUrls, type } = req.body;

    if (!photoUrls || !Array.isArray(photoUrls) || photoUrls.length === 0) {
      throw new AppError('No se proporcionaron URLs de fotos', 400);
    }

    if (type !== 'before' && type !== 'after') {
      throw new AppError('Tipo de foto inválido. Debe ser "before" o "after"', 400);
    }

    // Get the appointment
    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patientRecords: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!appointment) {
      throw new AppError('Cita no encontrada', 404);
    }

    // Get or create patient record for this appointment
    let patientRecord = appointment.patientRecords[0];

    if (!patientRecord) {
      // Create a new patient record if none exists
      patientRecord = await prisma.patientRecord.create({
        data: {
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          createdById: req.user!.id,
          beforePhotoUrls: type === 'before' ? photoUrls : [],
          afterPhotoUrls: type === 'after' ? photoUrls : [],
        },
      });
    } else {
      // Update existing patient record
      const currentBeforePhotos = (patientRecord.beforePhotoUrls as string[]) || [];
      const currentAfterPhotos = (patientRecord.afterPhotoUrls as string[]) || [];

      patientRecord = await prisma.patientRecord.update({
        where: { id: patientRecord.id },
        data: {
          beforePhotoUrls: type === 'before'
            ? [...currentBeforePhotos, ...photoUrls]
            : currentBeforePhotos,
          afterPhotoUrls: type === 'after'
            ? [...currentAfterPhotos, ...photoUrls]
            : currentAfterPhotos,
        },
      });
    }

    // Return updated appointment with patient records
    const updatedAppointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patient: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        attendedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        patientRecords: {
          orderBy: { createdAt: 'desc' },
        },
        appointmentServices: {
          include: {
            serviceInstance: {
              include: {
                service: true,
                servicePackage: true,
              },
            },
          },
        },
      },
    });

    res.json(updatedAppointment);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al agregar fotos a la cita' });
    }
  }
};

export const removePhotoFromAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { type, photoUrl } = req.body;

    if (!photoUrl || typeof photoUrl !== 'string') {
      throw new AppError('Se requiere photoUrl', 400);
    }
    if (type !== 'before' && type !== 'after') {
      throw new AppError('El tipo debe ser "before" o "after"', 400);
    }

    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patientRecords: {
          orderBy: { createdAt: 'desc' as const },
          take: 1,
        },
      },
    });

    if (!appointment) throw new AppError('Cita no encontrada', 404);

    const patientRecord = appointment.patientRecords[0];
    if (!patientRecord) throw new AppError('No se encontró registro del paciente', 404);

    const currentBefore = (patientRecord.beforePhotoUrls as string[]) || [];
    const currentAfter  = (patientRecord.afterPhotoUrls  as string[]) || [];

    await prisma.patientRecord.update({
      where: { id: patientRecord.id },
      data: {
        beforePhotoUrls: type === 'before' ? currentBefore.filter(u => u !== photoUrl) : currentBefore,
        afterPhotoUrls:  type === 'after'  ? currentAfter.filter(u => u !== photoUrl)  : currentAfter,
      },
    });

    // Delete file from disk (best-effort)
    const filename = photoUrl.replace(/^\/uploads\//, '');
    const filePath = `${process.env.UPLOAD_DIR || './uploads'}/${filename}`;
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* ignore */ }

    const updatedAppointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patient: true,
        createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        attendedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        patientRecords: { orderBy: { createdAt: 'desc' as const } },
        appointmentServices: {
          include: { serviceInstance: { include: { service: true, servicePackage: true } } },
        },
      },
    });

    res.json(updatedAppointment);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al eliminar foto' });
    }
  }
};

export const updateBodyMeasurements = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { weight, bodyMeasurement, healthNotes } = req.body;

    // Get the appointment
    const appointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patientRecords: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!appointment) {
      throw new AppError('Cita no encontrada', 404);
    }

    // Get or create patient record for this appointment
    let patientRecord = appointment.patientRecords[0];

    if (!patientRecord) {
      // Create a new patient record if none exists
      patientRecord = await prisma.patientRecord.create({
        data: {
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          createdById: req.user!.id,
          weight: weight ? parseFloat(weight) : null,
          bodyMeasurement: bodyMeasurement || null,
          healthNotes: healthNotes || null,
        },
      });
    } else {
      // Update existing patient record
      patientRecord = await prisma.patientRecord.update({
        where: { id: patientRecord.id },
        data: {
          weight: weight !== undefined ? (weight ? parseFloat(weight) : null) : undefined,
          bodyMeasurement: bodyMeasurement !== undefined ? bodyMeasurement : undefined,
          healthNotes: healthNotes !== undefined ? healthNotes : undefined,
        },
      });
    }

    // Return updated appointment with patient records
    const updatedAppointment = await prisma.appointment.findUnique({
      where: { id },
      include: {
        patient: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        attendedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        patientRecords: {
          orderBy: { createdAt: 'desc' },
        },
        appointmentServices: {
          include: {
            serviceInstance: {
              include: {
                service: true,
                servicePackage: true,
              },
            },
          },
        },
        appointmentNotes: {
          orderBy: { createdAt: 'desc' },
          include: {
            createdBy: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                role: true,
              },
            },
          },
        },
      },
    });

    res.json(updatedAppointment);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al actualizar medidas corporales' });
    }
  }
};

export const createAppointmentNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { note } = req.body;

    if (!note || note.trim() === '') {
      throw new AppError('El contenido de la nota es requerido', 400);
    }

    // Verify appointment exists
    const appointment = await prisma.appointment.findUnique({
      where: { id },
    });

    if (!appointment) {
      throw new AppError('Cita no encontrada', 404);
    }

    // Create the note
    const appointmentNote = await prisma.appointmentNote.create({
      data: {
        appointmentId: id,
        note: note.trim(),
        createdById: req.user!.id,
      },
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
    });

    res.status(201).json(appointmentNote);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al crear nota de cita' });
    }
  }
};
