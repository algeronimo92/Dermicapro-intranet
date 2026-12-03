import { Request, Response } from 'express';
import fs from 'fs';
import { Prisma } from '@prisma/client';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { clinicDayRange } from '../utils/dateUtils';
import { parseAppointmentSchedule, parseListPaging, visibleSessions } from '../services/appointmentListing';
import { ROLES } from '../constants/roles';
import {
  ensurePackageCommission,
  lockPackageCommissions,
  releasePackageCommissions,
} from '../services/commission.service';
import { soldPackageSnapshot } from '../services/servicePackagePricing';
import {
  addAppointmentInterests,
  APPOINTMENT_INTERESTS_INCLUDE,
  isBookingEdit,
  removeAppointmentInterests,
  SALE_ORIGIN,
} from '../services/appointmentInterest.service';
import {
  cabinChangeAssignments,
  ensureInterestCommissions,
  findUnperformedInterests,
  sellerShareOfGoldenOffer,
} from '../services/interestCommission.service';
import { assertCanSellGoldenOffer, parseGoldenOfferSale, sellGoldenOffer } from '../services/goldenOffer.service';
import { ensureCommissionsAfterReservation } from '../services/lateReservationCommission.service';
import { setNegotiatedPrice } from '../services/serviceInstancePricing.service';
import {
  isReservationMethod,
  parseAppointmentStatus,
  parseNegotiatedPrice,
  parseReservation,
  RESERVATION_METHOD_MESSAGE,
} from '../services/appointmentInput';
import { lockPaymentOrder, recalculatePaymentOrder } from '../services/paymentOrderBalance.service';
import { parseChangeReason, recordReschedule, recordStatusChange } from '../services/appointmentChanges.service';
import { assertAppointmentAsExpected, parseExpectedAppointment } from '../services/appointmentExpectation';
import { parseRescheduleDate, rescheduleAppointment as rescheduleInTransaction } from '../services/appointmentReschedule.service';
import {
  APPOINTMENT_CANCELLED_REASON,
  assertCanRemove,
  assertCanSchedule,
  assertNoConcludedPackages,
  assertSessionNumbersFit,
  assertStatusChangeAllowed,
  loadPackageSchedules,
  lockAppointment,
  lockPackagesForScheduling,
  parseSessionNumber,
  restoreCancelledSessions,
} from '../services/appointmentSessions.service';

/** Nombre de un paquete del catálogo para los mensajes: «Hollywood Peel x3». */
function catalogLabel(servicePackage: { label: string | null; service: { name: string } }): string {
  return servicePackage.label ? `${servicePackage.service.name} ${servicePackage.label}` : servicePackage.service.name;
}

/**
 * Si una ServiceInstance se queda sin sesiones activas (en ninguna cita), intenta
 * cancelar su PaymentOrder cuando esta no tiene pagos registrados (o recalcula su
 * total si sigue cubriendo otras ServiceInstances). Si la orden de pago ya tiene
 * pagos, no se toca — queda para revisión manual vía cancelPaymentOrder. Tampoco
 * se toca la de un paquete concluido o con ajustes.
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
      _count: { select: { adjustments: true } },
    },
  });

  if (!order || order.appointmentServices.length > 0 || !order.paymentOrder) {
    return;
  }

  // Un paquete concluido o con un ajuste se queda en su orden: sobre esa orden
  // ya se calculó (o se va a calcular) lo que se le devuelve al paciente.
  if (order.concludedAt || order._count.adjustments > 0) {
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
/**
 * Un tratamiento que la cancelación dejó sin ninguna cita y que nunca empezó.
 * La pantalla pregunta por él: ¿el paciente va a reagendar o ya no lo quiere?
 * Si nadie lo decide, seguiría saliendo para siempre como sesión pendiente.
 */
export interface PackageWithoutAppointment {
  id: string;
  serviceName: string;
  packageLabel: string | null;
  totalSessions: number;
  finalPrice: number;
}

/** De los paquetes dados: los no concluidos, sin sesiones hechas y sin ninguna cita viva. */
async function packagesLeftWithoutAppointment(
  tx: Prisma.TransactionClient,
  serviceInstanceIds: string[],
): Promise<PackageWithoutAppointment[]> {
  if (serviceInstanceIds.length === 0) return [];
  const packages = await tx.serviceInstance.findMany({
    where: {
      id: { in: serviceInstanceIds },
      concludedAt: null,
      // Ni hecha ni agendada en ninguna cita; la de una cita a la que faltó
      // todavía espera que se reagende, así que tampoco se pregunta por él.
      appointmentServices: {
        none: { deletedAt: null, appointment: { status: { not: 'cancelled' } } },
      },
    },
    select: {
      id: true, totalSessions: true, finalPrice: true,
      service: { select: { name: true } },
      servicePackage: { select: { label: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return packages.map((pkg) => ({
    id: pkg.id,
    serviceName: pkg.service.name,
    packageLabel: pkg.servicePackage.label,
    totalSessions: pkg.totalSessions,
    finalPrice: Number(pkg.finalPrice),
  }));
}

async function cancelAppointmentSessions(
  tx: Prisma.TransactionClient,
  appointmentId: string,
  userId: string,
): Promise<PackageWithoutAppointment[]> {
  const activeSessions = await tx.session.findMany({
    where: { appointmentId, deletedAt: null },
    select: { id: true, serviceInstanceId: true },
  });

  if (activeSessions.length === 0) {
    return [];
  }

  // Dos cancelaciones de citas del mismo tratamiento pasan de a una: la
  // segunda ya ve dada de baja la sesión de la primera y avisa que quedó sin
  // cita. Mismo orden de bloqueos que el resto: orden de pago y luego paquete.
  await lockPackagesForScheduling(
    tx,
    activeSessions.map((s) => s.serviceInstanceId),
    { withPaymentOrders: true },
  );

  await tx.session.updateMany({
    where: { id: { in: activeSessions.map((s) => s.id) } },
    data: {
      deletedAt: new Date(),
      deletedById: userId,
      deleteReason: APPOINTMENT_CANCELLED_REASON,
    },
  });

  const affectedServiceInstanceIds = [...new Set(activeSessions.map((s) => s.serviceInstanceId))];
  for (const serviceInstanceId of affectedServiceInstanceIds) {
    await releaseOrphanedServiceInstanceDebt(tx, serviceInstanceId);
  }
  return packagesLeftWithoutAppointment(tx, affectedServiceInstanceIds);
}

export const getAllAppointments = async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, date, dateFrom, dateTo, userId, showCancelled, patientId } = req.query;

    const { page, take } = parseListPaging(req.query);
    const skip = (page - 1) * take;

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
    // Las fechas son días de la clínica (hora de Lima), no días UTC.
    const fromDay = (date ?? dateFrom) as string | undefined;
    const toDay = (date ?? dateTo) as string | undefined;
    if (fromDay || toDay) {
      const dateRange = clinicDayRange(fromDay, toDay);
      if (!dateRange) {
        throw new AppError('Las fechas del filtro no son válidas (use AAAA-MM-DD)', 400);
      }
      where.scheduledDate = dateRange;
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
              phone: true,
              photoUrl: true,
            },
          },
          // Cuántas veces se le cambió la fecha: el calendario lo señala.
          _count: { select: { changes: { where: { kind: 'rescheduled' } } } },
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
          // Quién atiende: el calendario lo muestra y filtra por persona.
          attendees: {
            select: { user: { select: { id: true, firstName: true, lastName: true } } },
            orderBy: { addedAt: 'asc' },
          },
          appointmentServices: {
            orderBy: { createdAt: 'asc' },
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
      // Sólo los tratamientos que siguen en la cita (ver visibleSessions).
      data: appointments.map(({ _count, ...appointment }) => withReservationPayment({
        ...appointment,
        rescheduleCount: _count.changes,
        appointmentServices: visibleSessions(appointment.status, appointment.appointmentServices),
      })),
      pagination: {
        page,
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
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
        // Con qué se separó la cita («vino por»), aunque después se haya hecho otra cosa.
        interests: APPOINTMENT_INTERESTS_INCLUDE,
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
    const { patientId, scheduledDate, reservationAmount, reservationPaymentMethod, services } = req.body;

    if (!patientId || !scheduledDate) {
      throw new AppError('Faltan campos requeridos: patientId y scheduledDate', 400);
    }

    if (!services || !Array.isArray(services) || services.length === 0) {
      throw new AppError('Se requiere al menos un servicio/sesión', 400);
    }

    // Fecha y duración con las mismas reglas que al editar la cita.
    const { scheduledDate: appointmentDate, durationMinutes: duration } = parseAppointmentSchedule(req.body);
    const reservation = parseReservation(reservationAmount, reservationPaymentMethod);

    // Validar que todas las sesiones tengan los campos requeridos
    for (const session of services) {
      if (!session.servicePackageId || session.sessionNumber === undefined) {
        throw new AppError('Cada sesión debe tener servicePackageId y sessionNumber', 400);
      }
      session.sessionNumber = parseSessionNumber(session.sessionNumber);
      if (!session.tempPackageId && !session.orderId) {
        throw new AppError('Se requiere orderId o tempPackageId para cada sesión', 400);
      }
    }

    // Ejecutar todas las operaciones dentro de una transacción
    const appointment = await prisma.$transaction(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: String(patientId) }, select: { id: true } });
      if (!patient) throw new AppError('Paciente no encontrado', 404);

      // ============================================
      // PASO 0: Las sesiones sobre paquetes que el paciente ya tiene caben en
      // ellos (paquete suyo, no concluido, número libre). Con los paquetes
      // bloqueados, dos citas no se quedan con la misma sesión.
      // ============================================
      const onExistingPackages = services
        .filter((session: any) => !session.tempPackageId)
        .map((session: any) => ({ serviceInstanceId: String(session.orderId), sessionNumber: session.sessionNumber }));
      if (onExistingPackages.length > 0) {
        const ids = onExistingPackages.map((s: { serviceInstanceId: string }) => s.serviceInstanceId);
        await lockPackagesForScheduling(tx, ids);
        assertCanSchedule(await loadPackageSchedules(tx, ids), patientId, onExistingPackages);
      }

      // ============================================
      // PASO 1: Crear el Appointment
      // ============================================
      const createdAppointment = await tx.appointment.create({
        data: {
          patientId,
          scheduledDate: appointmentDate!,
          durationMinutes: duration ?? 60,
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
          include: { service: { select: { name: true } } },
        });

        if (!servicePackage) {
          throw new AppError(`Paquete de servicio no encontrado: ${firstSession.servicePackageId}`, 404);
        }

        // El tamaño del paquete sale siempre del catálogo.
        assertSessionNumbersFit(
          { label: catalogLabel(servicePackage), totalSessions: servicePackage.sessions, occupied: [] },
          sessionsInPackage.map((s: any) => s.sessionNumber),
        );

        // Precio pactado (customPrice) o el de lista; nunca más que el de lista.
        const customPrice = firstSession.customPrice;
        const finalPrice = customPrice !== undefined && customPrice !== null && customPrice !== ''
          ? parseNegotiatedPrice(customPrice, servicePackage.price)
          : servicePackage.price;
        const discount = servicePackage.price.minus(finalPrice);

        // Crear el nuevo Order
        const createdOrder = await tx.serviceInstance.create({
          data: {
            patientId,
            serviceId: servicePackage.serviceId,
            servicePackageId: servicePackage.id,
            totalSessions: servicePackage.sessions,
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
      // PASO 3.5: Servicio de interés — con qué se separó la cita
      // ============================================
      // Queda anotado aunque después en cabina se cambie por otro tratamiento.
      await addAppointmentInterests(
        tx,
        createdAppointment.id,
        services.map((session: any) =>
          session.tempPackageId ? newOrdersMap.get(session.tempPackageId)! : String(session.orderId)),
      );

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
      if (reservation && fullAppointment) {
        await tx.payment.create({
          data: {
            patientId,
            appointmentId: fullAppointment.id,
            amountPaid: reservation.amount,
            paymentMethod: reservation.method,
            paymentType: 'reservation',
            createdById: req.user!.id,
          },
        });

        await tx.patient.update({
          where: { id: patientId },
          data: { accountBalance: { increment: reservation.amount } },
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
    const { sessionOperations } = req.body;
    // Nueva fecha y duración (opcionales), ya revisadas: 400 si no se pueden guardar.
    const { scheduledDate, durationMinutes } = parseAppointmentSchedule(req.body);
    const status = parseAppointmentStatus(req.body?.status);
    // Motivo del cambio de fecha o de estado (opcional): queda en el historial.
    const changeReason = parseChangeReason(req.body?.changeReason);
    // Cómo veía la cita quien la cambia (opcional): si ya no está así, 409.
    const expected = parseExpectedAppointment(req.body);

    const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
    const toDelete: string[] = list(sessionOperations?.toDelete).filter((v) => typeof v === 'string');
    const toCreate = list(sessionOperations?.toCreate).map((session) => ({
      ...session,
      sessionNumber: parseSessionNumber(session?.sessionNumber),
    }));
    const newOrders = list(sessionOperations?.newOrders);
    const priceUpdates = list(sessionOperations?.orderPriceUpdates);
    // «Cambiar por golden offer» / «Agregar golden offer»: sólo personal de cabina.
    const goldenOfferSale = parseGoldenOfferSale(sessionOperations?.goldenOffer);

    // Ejecutar todas las operaciones dentro de una transacción
    let packagesWithoutAppointment: PackageWithoutAppointment[] = [];
    const appointment = await prisma.$transaction(async (tx) => {
      const { status: currentStatus, patientId, scheduledDate: currentDate } = await lockAppointment(tx, id);
      assertAppointmentAsExpected({ status: currentStatus, scheduledDate: currentDate }, expected);

      // ¿Corrige la separación quien separó la cita, o es un cambio en cabina?
      // De eso depende si el servicio de interés se actualiza y si lo que se
      // agregue genera comisión sola (ver appointmentInterest.service.ts).
      const { createdById: appointmentCreatedById } = await tx.appointment.findUniqueOrThrow({
        where: { id },
        select: { createdById: true },
      });
      const bookingEdit = isBookingEdit({
        editorId: req.user!.id,
        editorIsAdmin: req.user!.roleName === ROLES.ADMIN,
        appointmentCreatedById,
        appointmentStatus: currentStatus,
      });

      if (goldenOfferSale) {
        assertCanSellGoldenOffer(req.user!.roleName, currentStatus);
        // La venta va sola: como mucho, con el tratamiento que reemplaza.
        if (toCreate.length > 0 || newOrders.length > 0 || priceUpdates.length > 0 || toDelete.length > 1) {
          throw new AppError('Venda la golden offer sin otros cambios de tratamientos en la misma operación', 400);
        }
        if (toDelete.length > 0 && !goldenOfferSale.scheduleToday) {
          throw new AppError('Si la golden offer reemplaza un tratamiento, lo que se cobra de ella queda en esta cita', 400);
        }
        if (typeof status === 'string' && status !== currentStatus) {
          throw new AppError('Venda la golden offer sin cambiar el estado de la cita en la misma operación', 400);
        }
      }

      // Marcar como atendida solo por /attend: es el camino que valida a los
      // profesionales y genera la comisión del paquete.
      if (status === 'attended' && currentStatus !== 'attended') {
        throw new AppError('Para marcar la cita como atendida use el botón Atender', 400);
      }

      // Lo que el cambio de estado exige de los tratamientos de la cita
      // (paquete concluido, número de sesión reagendado en otra cita).
      if (typeof status === 'string') {
        // Reactivar una cita cancelada le devuelve sus tratamientos; las
        // comprobaciones de abajo ya los ven (concluido, número en otra cita).
        if (currentStatus === 'cancelled' && (status === 'reserved' || status === 'in_progress')) {
          // Las comprobaciones de tratamientos nuevos leen la cita aún cancelada
          // y no verían las sesiones devueltas: primero reactivar, luego editar.
          if (toCreate.length > 0 || toDelete.length > 0 || newOrders.length > 0 || priceUpdates.length > 0) {
            throw new AppError('Reactive la cita primero y luego edite sus tratamientos', 400);
          }
          await restoreCancelledSessions(tx, id);
        }
        await assertStatusChangeAllowed(tx, id, currentStatus, status);
      }

      // ============================================
      // PASO 0: Comprobar los cambios de tratamientos antes de tocar nada
      // ============================================
      // Una cita atendida ya generó comisión: primero se deshace la atención
      // (único punto que la revisa) y recién después se quitan tratamientos.
      if (toDelete.length > 0 && currentStatus === 'attended') {
        throw new AppError(
          'No se pueden quitar tratamientos de una cita atendida. Primero deshaga la atención',
          400,
        );
      }

      // Los tratamientos que la cita tiene hoy: hacen falta para quitar alguno
      // y, si además se cancela, para saber qué órdenes se van a tocar.
      const changesSessions = toDelete.length > 0 || toCreate.length > 0;
      const activeSessions =
        toDelete.length > 0 || (changesSessions && status === 'cancelled')
          ? await tx.session.findMany({
              where: { appointmentId: id, deletedAt: null },
              select: { id: true, serviceInstanceId: true },
            })
          : [];
      const sessionsToDelete = activeSessions.filter((s) => toDelete.includes(s.id));

      // Una cita sin tratamientos no es una cita: si ya no se hará nada, se cancela.
      if (
        sessionsToDelete.length > 0 &&
        status !== 'cancelled' &&
        activeSessions.length - sessionsToDelete.length + toCreate.length
          // Lo que se cobra de la golden offer ocupa el lugar de lo que se quita.
          + (goldenOfferSale?.scheduleToday ? 1 : 0) < 1
      ) {
        throw new AppError(
          'La cita debe quedar con al menos un tratamiento. Si el paciente ya no vendrá, cancele la cita',
          400,
        );
      }

      // Paquetes nuevos que se venden en esta edición, con su tamaño de catálogo.
      const newPackages = new Map<string, Prisma.ServicePackageGetPayload<{ include: { service: { select: { name: true } } } }>>();
      for (const newOrder of newOrders) {
        if (typeof newOrder?.tempPackageId !== 'string' || newPackages.has(newOrder.tempPackageId)) {
          throw new AppError('Paquete nuevo inválido', 400);
        }
        const servicePackage = await tx.servicePackage.findUnique({
          where: { id: String(newOrder.servicePackageId) },
          include: { service: { select: { name: true } } },
        });
        if (!servicePackage) {
          throw new AppError(`Paquete de servicio no encontrado: ${newOrder.servicePackageId}`, 404);
        }
        newPackages.set(newOrder.tempPackageId, servicePackage);
      }

      const onExistingPackages: { serviceInstanceId: string; sessionNumber: number }[] = [];
      const onNewPackages = new Map<string, number[]>();
      for (const session of toCreate) {
        if (session.tempPackageId) {
          if (!newPackages.has(session.tempPackageId)) {
            throw new AppError('La sesión nueva apunta a un paquete que no viene en la petición', 400);
          }
          onNewPackages.set(session.tempPackageId, [...(onNewPackages.get(session.tempPackageId) ?? []), session.sessionNumber]);
        } else if (typeof session.orderId === 'string' && session.orderId) {
          onExistingPackages.push({ serviceInstanceId: session.orderId, sessionNumber: session.sessionNumber });
        } else {
          throw new AppError('Se requiere orderId para la nueva sesión', 400);
        }
      }
      for (const [tempPackageId, servicePackage] of newPackages) {
        const numbers = onNewPackages.get(tempPackageId);
        if (!numbers) {
          throw new AppError(`«${catalogLabel(servicePackage)}» no trae ninguna sesión para esta cita`, 400);
        }
        assertSessionNumbersFit(
          { label: catalogLabel(servicePackage), totalSessions: servicePackage.sessions, occupied: [] },
          numbers,
        );
      }

      if (sessionsToDelete.length > 0 || onExistingPackages.length > 0) {
        const involved = [
          ...sessionsToDelete.map((s) => s.serviceInstanceId),
          ...onExistingPackages.map((s) => s.serviceInstanceId),
        ];
        // Si más abajo se va a tocar alguna orden de pago (precio pactado,
        // liberar deuda al cancelar), sus órdenes se bloquean antes que los
        // paquetes: es el orden de bloqueos de todo el sistema.
        const touchesOrders = priceUpdates.length > 0 || status === 'cancelled';
        const alsoLocked = touchesOrders
          ? [
              ...priceUpdates.map((p) => p?.orderId).filter((v): v is string => typeof v === 'string'),
              ...activeSessions.map((s) => s.serviceInstanceId),
            ]
          : [];
        await lockPackagesForScheduling(tx, [...involved, ...alsoLocked], { withPaymentOrders: touchesOrders });

        const schedules = await loadPackageSchedules(tx, involved);
        assertCanSchedule(schedules, patientId, onExistingPackages, new Set(sessionsToDelete.map((s) => s.id)));
        assertCanRemove(schedules, {
          removed: sessionsToDelete,
          added: onExistingPackages,
          newPackageServiceIds: [...newPackages.values()].map((p) => p.serviceId),
        });
      }

      // ============================================
      // PASO 1: Soft delete de sesiones marcadas
      // ============================================
      if (sessionsToDelete.length > 0) {
        // Quien separó la cita corrige lo que separó: deja de ser el servicio de
        // interés. En un cambio en cabina la fila se queda: es lo que recuerda
        // por qué vino el paciente cuando su paquete se elimine más abajo.
        if (bookingEdit) {
          const kept = new Set(onExistingPackages.map((s) => s.serviceInstanceId));
          await removeAppointmentInterests(
            tx,
            id,
            sessionsToDelete.map((s) => s.serviceInstanceId).filter((instanceId) => !kept.has(instanceId)),
          );
        }

        await tx.session.updateMany({
          where: { id: { in: sessionsToDelete.map((s) => s.id) } },
          data: {
            deletedAt: new Date(),
            deletedById: req.user!.id,
            deleteReason: 'Eliminado por usuario desde simulación',
          },
        });

        // Si un paquete queda sin sesiones activas y no tiene nada que dependa
        // de él (orden de pago, comisión, ajuste), se elimina. Nunca si tiene
        // comisión: su FK es ON DELETE SET NULL y la comisión quedaría sin
        // paquete, fuera de la regla de una por paquete.
        const affectedOrderIds = [...new Set(sessionsToDelete.map((s) => s.serviceInstanceId))];
        const stillUsed = new Set(onExistingPackages.map((s) => s.serviceInstanceId));
        for (const orderId of affectedOrderIds) {
          if (stillUsed.has(orderId)) continue;
          const order = await tx.serviceInstance.findUnique({
            where: { id: orderId },
            include: {
              appointmentServices: { where: { deletedAt: null } },
              _count: { select: { commissions: true, adjustments: true } },
            },
          });
          if (
            order &&
            order.appointmentServices.length === 0 &&
            !order.paymentOrderId &&
            // Lo que salió de una golden offer no se borra: su regalo y su
            // separación siguen existiendo. Se cierra con «Ya no lo quiere».
            !order.goldenOfferSaleId &&
            !order.concludedAt &&
            order._count.commissions === 0 &&
            order._count.adjustments === 0
          ) {
            // Eliminar primero TODAS las sesiones (incluidas soft-deleted) para liberar el FK
            await tx.session.deleteMany({ where: { serviceInstanceId: orderId } });
            // Ahora eliminar el serviceInstance
            await tx.serviceInstance.delete({ where: { id: orderId } });
          }
        }
      }

      // ============================================
      // PASO 2: Crear nuevos paquetes (Orders)
      // ============================================
      const newOrdersMap = new Map<string, string>(); // tempPackageId → orderId real

      for (const [tempPackageId, servicePackage] of newPackages) {
        const createdOrder = await tx.serviceInstance.create({
          data: {
            patientId,
            serviceId: servicePackage.serviceId,
            servicePackageId: servicePackage.id,
            // El tamaño del paquete sale siempre del catálogo, no de la petición.
            totalSessions: servicePackage.sessions,
            originalPrice: servicePackage.price,
            discount: 0,
            finalPrice: servicePackage.price,
            ...soldPackageSnapshot(servicePackage),
            // Agregado por el personal de cabina a una cita ajena: venta en
            // cabina, sin comisión automática (se registra a mano).
            saleOrigin: bookingEdit ? SALE_ORIGIN.BOOKING : SALE_ORIGIN.UPSELL,
            // Una corrección de la separación (también la que hace
            // administración) sigue siendo venta de quien separó la cita: suya
            // es la comisión automática.
            createdById: bookingEdit ? appointmentCreatedById : req.user!.id,
          },
        });

        // Mapear tempPackageId → orderId real
        newOrdersMap.set(tempPackageId, createdOrder.id);
      }

      // ============================================
      // PASO 3: Crear nuevas sesiones
      // ============================================
      for (const newSession of toCreate) {
        const serviceInstanceId = newSession.tempPackageId
          ? newOrdersMap.get(newSession.tempPackageId)!
          : (newSession.orderId as string);

        await tx.session.create({
          data: {
            appointmentId: id,
            serviceInstanceId,
            sessionNumber: newSession.sessionNumber,
          },
        });
      }

      // ============================================
      // PASO 3.1: Golden offer (venta en cabina con su separación)
      // ============================================
      // Después de quitar lo que reemplaza: sus paquetes son siempre venta en
      // cabina de quien la vende, también si la cita la separó esa misma persona.
      if (goldenOfferSale) {
        await sellGoldenOffer(tx, { appointmentId: id, patientId, soldById: req.user!.id, request: goldenOfferSale });
      }

      // Lo que agrega quien separó la cita pasa a ser parte de su servicio de interés.
      if (bookingEdit && toCreate.length > 0) {
        await addAppointmentInterests(
          tx,
          id,
          toCreate.map((newSession) =>
            newSession.tempPackageId ? newOrdersMap.get(newSession.tempPackageId)! : (newSession.orderId as string)),
        );
      }

      // ============================================
      // PASO 3.5: Actualizar precios de paquetes existentes
      // ============================================
      // Precio pactado antes de empezar: sólo mientras el paquete no tenga
      // pagos, sesiones realizadas ni comisión, y siempre del mismo paciente.
      for (const priceUpdate of priceUpdates) {
        await setNegotiatedPrice(tx, {
          serviceInstanceId: priceUpdate?.orderId,
          patientId,
          finalPrice: priceUpdate?.finalPrice,
        });
      }
      // El precio pactado por quien separó la cita es el precio de su servicio
      // de interés: la fila se vuelve a anotar con el precio nuevo (borrar e
      // insertar; la tabla no se actualiza).
      const repriced = priceUpdates.map((p) => p?.orderId).filter((v): v is string => typeof v === 'string');
      if (bookingEdit && repriced.length > 0) {
        const noted = await tx.appointmentInterest.findMany({
          where: { appointmentId: id, serviceInstanceId: { in: repriced } },
          select: { serviceInstanceId: true },
        });
        const ids = noted.map((row) => row.serviceInstanceId!).filter(Boolean);
        await removeAppointmentInterests(tx, id, ids);
        await addAppointmentInterests(tx, id, ids);
      }

      // ============================================
      // PASO 3.6: Si la cita se está cancelando, liberar sesiones y deuda pendiente
      // ============================================
      if (status === 'cancelled') {
        packagesWithoutAppointment = await cancelAppointmentSessions(tx, id, req.user!.id);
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
          scheduledDate,
          durationMinutes,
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

      // ============================================
      // PASO 5: Historial de la cita (cambio de fecha y de estado)
      // ============================================
      // Sólo si de verdad cambió: guardar la cita con la misma fecha o el mismo
      // estado no deja fila.
      if (scheduledDate) {
        await recordReschedule(tx, {
          appointmentId: id,
          fromDate: currentDate,
          toDate: scheduledDate,
          reason: changeReason,
          userId: req.user!.id,
        });
      }
      if (typeof status === 'string') {
        await recordStatusChange(tx, {
          appointmentId: id,
          fromStatus: currentStatus,
          toStatus: status,
          reason: changeReason,
          userId: req.user!.id,
        });
      }

      return updatedAppointment;
    });

    // Al cancelar: los tratamientos que quedaron sin cita y nunca empezaron,
    // para que la pantalla pregunte qué pasa con ellos.
    res.json(status === 'cancelled' ? { ...appointment, packagesWithoutAppointment } : appointment);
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
    // DELETE suele llegar sin cuerpo: el motivo es opcional.
    const changeReason = parseChangeReason(req.body?.changeReason);

    // Soft delete: marca la cita como cancelada en lugar de eliminarla
    // Esto preserva el historial, comisiones y registros asociados
    const expected = parseExpectedAppointment(req.body ?? {});
    const packagesWithoutAppointment = await prisma.$transaction(async (tx) => {
      const { status: currentStatus, scheduledDate: currentDate } = await lockAppointment(tx, id);
      assertAppointmentAsExpected({ status: currentStatus, scheduledDate: currentDate }, expected);
      // Una atendida no se cancela, igual que desde Editar cita: primero se
      // deshace la atención (que es lo que revisa y suelta su comisión).
      if (currentStatus === 'attended') {
        throw new AppError('No se puede cancelar una cita atendida. Primero deshaga la atención', 409);
      }

      await tx.appointment.update({
        where: { id },
        data: { status: 'cancelled' },
      });

      const left = await cancelAppointmentSessions(tx, id, req.user!.id);

      await recordStatusChange(tx, {
        appointmentId: id,
        fromStatus: currentStatus,
        toStatus: 'cancelled',
        reason: changeReason,
        userId: req.user!.id,
      });
      return left;
    });

    res.json({ message: 'Cita cancelada correctamente', packagesWithoutAppointment });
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
  // Con qué se separó la cita («vino por»), aunque después se haya hecho otra cosa.
  interests: APPOINTMENT_INTERESTS_INCLUDE,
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
      await lockAppointment(tx, id);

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

      // Un tratamiento concluido ya no recibe sesiones.
      await assertNoConcludedPackages(tx, id);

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

      await recordStatusChange(tx, {
        appointmentId: id,
        fromStatus: existingAppointment.status,
        toStatus: 'attended',
        userId: req.user!.id,
      });

      // Una comisión por paquete vendido, al atender su primera sesión; las
      // sesiones siguientes no generan nada (ver ensurePackageCommission).
      const serviceInstances = new Map(
        existingAppointment.appointmentServices.map((as) => [as.serviceInstanceId, as.serviceInstance]),
      );
      const serviceInstanceIds = [...serviceInstances.keys()].sort();
      await lockPackageCommissions(tx, serviceInstanceIds);
      // Lo vendido en cabina que ocupó el lugar de un servicio de interés es un
      // «cambio»: al personal de cabina se le paga con ese cuadro del paquete.
      const attendedPackages = [...serviceInstances.values()];
      const unperformedInterests = await findUnperformedInterests(tx, id, attendedPackages);
      const cabinChanges = cabinChangeAssignments(attendedPackages, unperformedInterests);
      for (const serviceInstanceId of serviceInstanceIds) {
        const serviceInstance = serviceInstances.get(serviceInstanceId)!;
        const replaced = cabinChanges.get(serviceInstanceId);
        await ensurePackageCommission(tx, serviceInstance, id, {
          replacedInterest: replaced !== undefined,
          // Una golden offer reparte su comisión: se descuenta lo de quien separó la cita.
          ...(replaced && serviceInstance.goldenOfferSaleId
            ? { sellerInterestCommission: await sellerShareOfGoldenOffer(tx, replaced, unperformedInterests, cabinChanges) }
            : {}),
        });
      }

      // Y la de quien separó la cita por un servicio de interés que en cabina
      // se cambió por otro (su paquete ya no existe).
      await ensureInterestCommissions(tx, id, attendedPackages, unperformedInterests);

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

/**
 * POST /appointments/:id/reschedule — nueva fecha para una cita reservada o,
 * si el paciente no asistió, una cita nueva con los tratamientos que todavía
 * no tienen otra fecha.
 */
export const rescheduleAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const scheduledDate = parseRescheduleDate(req.body?.scheduledDate);
    const reason = parseChangeReason(req.body?.reason);
    const expected = parseExpectedAppointment(req.body);

    const result = await prisma.$transaction((tx) =>
      rescheduleInTransaction(tx, { appointmentId: id, scheduledDate, reason, userId: req.user!.id, expected }),
    );

    res.status(result.created ? 201 : 200).json(result);
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      logUnexpectedError(req, error);
      res.status(500).json({ error: 'Error al reagendar la cita' });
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
    const files = req.files as Express.Multer.File[] | undefined;

    if (!files || files.length === 0) {
      throw new AppError('No se subieron archivos', 400);
    }

    // Sin método se asume efectivo (como siempre); «con saldo» nunca.
    const paymentMethod = req.body.paymentMethod ?? 'cash';
    if (!isReservationMethod(paymentMethod)) throw new AppError(RESERVATION_METHOD_MESSAGE, 400);
    const reservation = parseReservation(req.body.amount, paymentMethod);
    const amount = reservation?.amount ?? 0;

    const receiptUrls = files.map(f => `/uploads/${f.filename}`);

    const appointment = await prisma.$transaction(async (tx) => {
      // Con la cita bloqueada, dos subidas a la vez no registran dos separaciones:
      // la segunda espera y encuentra la primera.
      const { patientId } = await lockAppointment(tx, id);
      const apt = { id, patientId };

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

          // Si el paciente ya se atendió, la comisión de cabina que esperaba
          // esta separación nace ahora (antes del saldo: el paciente va al final).
          await ensureCommissionsAfterReservation(tx, id);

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
