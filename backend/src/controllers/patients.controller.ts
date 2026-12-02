import { Request, Response } from 'express';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { parseStartOfDay } from '../utils/dateUtils';
import { hashPassword } from '../utils/password';
import { BALANCE_PAYMENTS, getBalanceMovements } from '../services/patientBalanceHistory.service';
import { getRefundedNetByOrder, orderBalance } from '../services/paymentOrderBalance.service';
import { getPackageEvents, groupByPackage } from '../services/packageHistory.service';
import { APPOINTMENT_CANCELLED_REASON, OCCUPYING_STATUSES } from '../services/appointmentSessions.service';
import { cancelledSessionNumber } from '../services/debts.service';

export const getAllPatients = async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = '1', limit = '10', search = '', sex = '' } = req.query;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const take = parseInt(limit as string);

    // Construir condiciones de búsqueda
    const conditions: any = {};

    // Filtro de búsqueda por texto
    if (search) {
      conditions.OR = [
        { firstName: { contains: search as string, mode: 'insensitive' as const } },
        { lastName: { contains: search as string, mode: 'insensitive' as const } },
        { dni: { contains: search as string } },
        { phone: { contains: search as string } },
        { email: { contains: search as string, mode: 'insensitive' as const } },
      ];
    }

    // Filtro por sexo
    if (sex) {
      conditions.sex = sex as string;
    }

    const where = Object.keys(conditions).length > 0 ? conditions : {};

    const [patients, total] = await Promise.all([
      prisma.patient.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          dni: true,
          dateOfBirth: true,
          sex: true,
          phone: true,
          email: true,
          photoUrl: true,
          createdAt: true,
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },
          appointments: {
            where: {
              status: 'attended',
              attendedAt: {
                not: null,
              },
            },
            orderBy: {
              attendedAt: 'desc',
            },
            take: 1,
            select: {
              attendedAt: true,
              attendedBy: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
          },
        },
      }),
      prisma.patient.count({ where }),
    ]);

    // Transformar los datos para incluir lastAttendedDate y lastAttendedBy
    const patientsWithLastAttended = patients.map(patient => {
      const lastAppointment = patient.appointments[0];
      return {
        id: patient.id,
        firstName: patient.firstName,
        lastName: patient.lastName,
        photoUrl: patient.photoUrl ?? null,
        dni: patient.dni,
        dateOfBirth: patient.dateOfBirth,
        sex: patient.sex,
        phone: patient.phone,
        email: patient.email,
        createdAt: patient.createdAt,
        createdBy: patient.createdBy,
        lastAttendedDate: lastAppointment?.attendedAt || null,
        lastAttendedBy: lastAppointment?.attendedBy || null,
      };
    });

    res.json({
      data: patientsWithLastAttended,
      pagination: {
        page: parseInt(page as string),
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener pacientes' });
  }
};

export const getPatientById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const patient = await prisma.patient.findUnique({
      where: { id },
      include: {
        appointments: {
          include: {
            appointmentServices: {
              where: { deletedAt: null },
              include: {
                serviceInstance: {
                  include: {
                    service: true,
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
          },
          orderBy: { scheduledDate: 'desc' },
        },
        orders: {
          include: {
            service: true,
            servicePackage: { select: { id: true, label: true, sessions: true } },
            appointmentServices: {
              where: { deletedAt: null },   // excluir sesiones soft-deleted
              include: {
                appointment: {
                  select: {
                    id: true,
                    scheduledDate: true,
                    status: true,
                  },
                },
              },
              orderBy: { sessionNumber: 'asc' },
            },
            paymentOrder: {
              include: {
                payments: {
                  select: {
                    id: true,
                    amountPaid: true,
                    paymentMethod: true,
                    paymentDate: true,
                    // Con estos dos se sabe si el pago cuenta como pagado de la orden.
                    paymentType: true,
                    voidedAt: true,
                  },
                },
              },
            },
            concludedBy: {
              select: { id: true, firstName: true, lastName: true },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!patient) {
      throw new AppError('Paciente no encontrado', 404);
    }

    // Lo pagado y lo que falta de cada orden con la cuenta única (sin pagos
    // anulados y descontando lo que la orden ya devolvió a saldo), y la
    // historia de cada paquete (cambio de paquete, conclusión, deshecha).
    const paymentOrderIds = [...new Set(patient.orders.flatMap((o) => (o.paymentOrder ? [o.paymentOrder.id] : [])))];
    const refunded = await getRefundedNetByOrder(prisma, paymentOrderIds);
    const packageEvents = groupByPackage(await getPackageEvents(prisma, { patientId: id }));

    // La última cita cancelada de cada tratamiento que sigue sin nueva fecha.
    // Cancelar una cita quita sus sesiones, así que arriba no llegan: sin esto
    // la pantalla no puede decir «su cita del 7 dic se canceló el 2 dic» de un
    // tratamiento que quedó sin cita. Misma regla que «sin nueva fecha» en
    // Deudas: si ese número de sesión ya tiene otra cita (agendada o hecha), la
    // cancelación es historia; y una anterior al último cambio de paquete tiene
    // la numeración vieja, así que no se puede saber y no se muestra.
    const orderIds = patient.orders.map((o) => o.id);
    const cancelledSessions = await prisma.session.findMany({
      where: {
        serviceInstanceId: { in: orderIds },
        deleteReason: APPOINTMENT_CANCELLED_REASON,
        deletedAt: { not: null },
        appointment: { status: 'cancelled' },
      },
      select: {
        serviceInstanceId: true, sessionNumber: true, deletedAt: true,
        appointment: { select: { id: true, scheduledDate: true } },
      },
      orderBy: { deletedAt: 'desc' },
    });
    const packageChanges = cancelledSessions.length === 0 ? [] : await prisma.serviceInstanceAdjustment.groupBy({
      by: ['serviceInstanceId'],
      where: { serviceInstanceId: { in: orderIds }, kind: 'package_change' },
      _max: { createdAt: true },
    });
    const lastPackageChange = new Map(packageChanges.map((row) => [row.serviceInstanceId, row._max.createdAt]));
    const occupied = new Set(patient.orders.flatMap((order) => order.appointmentServices
      .filter((s) => (OCCUPYING_STATUSES as readonly string[]).includes(s.appointment.status))
      .map((s) => `${order.id}:${s.sessionNumber}`)));
    const lastCancelled = new Map<string, { appointmentId: string; scheduledDate: Date; cancelledAt: Date }>();
    for (const session of cancelledSessions) {
      if (lastCancelled.has(session.serviceInstanceId)) continue;
      const number = cancelledSessionNumber(session.sessionNumber, session.deletedAt, lastPackageChange.get(session.serviceInstanceId));
      if (number === null || occupied.has(`${session.serviceInstanceId}:${number}`)) continue;
      lastCancelled.set(session.serviceInstanceId, {
        appointmentId: session.appointment.id,
        scheduledDate: session.appointment.scheduledDate,
        cancelledAt: session.deletedAt!,
      });
    }

    res.json({
      ...patient,
      orders: patient.orders.map((order) => ({
        ...order,
        packageEvents: packageEvents.get(order.id) ?? [],
        lastCancelledAppointment: lastCancelled.get(order.id) ?? null,
        paymentOrder: order.paymentOrder && {
          ...order.paymentOrder,
          ...orderBalance(order.paymentOrder.totalAmount, order.paymentOrder.payments, refunded.get(order.paymentOrder.id)),
        },
      })),
    });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al obtener paciente' });
    }
  }
};

export const createPatient = async (req: Request, res: Response): Promise<void> => {
  try {
    const { firstName, lastName, dni, dateOfBirth, sex, phone, email, address, photoUrl } = req.body;

    if (!firstName || !lastName || !dni || !dateOfBirth || !sex) {
      throw new AppError('Faltan campos requeridos', 400);
    }

    const existingPatient = await prisma.patient.findUnique({
      where: { dni },
    });

    if (existingPatient) {
      throw new AppError('Ya existe un paciente con este DNI', 409);
    }

    // Hash del DNI para usarlo como contraseña inicial
    const passwordHash = await hashPassword(dni);

    const patient = await prisma.patient.create({
      data: {
        firstName,
        lastName,
        dni,
        dateOfBirth: parseStartOfDay(dateOfBirth),
        sex,
        phone,
        email: email || null,
        address,
        photoUrl: photoUrl || null,
        createdById: req.user!.id,
        passwordHash,
        hasPortalAccess: true,
        passwordSetByStaffId: req.user!.id,
        passwordSetAt: new Date(),
      },
    });

    res.status(201).json(patient);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al crear paciente' });
    }
  }
};

export const updatePatient = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { firstName, lastName, dni, dateOfBirth, sex, phone, email, address, photoUrl } = req.body;

    if (dni) {
      const existing = await prisma.patient.findFirst({ where: { dni, NOT: { id } } });
      if (existing) throw new AppError('Ya existe un paciente con este DNI', 409);
    }

    const patient = await prisma.patient.update({
      where: { id },
      data: {
        firstName,
        lastName,
        ...(dni && { dni }),
        dateOfBirth: dateOfBirth ? parseStartOfDay(dateOfBirth) : undefined,
        sex,
        phone,
        email,
        address,
        ...(photoUrl !== undefined && { photoUrl }),
      },
    });

    res.json(patient);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al actualizar paciente' });
    }
  }
};

export const resetPatientPassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) {
      throw new AppError('La nueva contraseña debe tener al menos 6 caracteres', 400);
    }

    const patient = await prisma.patient.findUnique({ where: { id } });
    if (!patient) throw new AppError('Paciente no encontrado', 404);

    const passwordHash = await hashPassword(newPassword);

    await prisma.patient.update({
      where: { id },
      data: {
        passwordHash,
        passwordSetByStaffId: req.user!.id,
        passwordSetAt: new Date(),
      },
    });

    res.json({ message: 'Contraseña del paciente actualizada correctamente' });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al restablecer contraseña del paciente' });
    }
  }
};

export const deletePatient = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    await prisma.patient.delete({
      where: { id },
    });

    res.json({ message: 'Paciente eliminado correctamente' });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al eliminar paciente' });
  }
};

export const getPatientHistory = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    // Obtener información del paciente
    const patient = await prisma.patient.findUnique({
      where: { id },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        photoUrl: true,
        email: true,
        phone: true,
        createdAt: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    if (!patient) {
      res.status(404).json({ error: 'Paciente no encontrado' });
      return;
    }

    // Obtener todas las citas del paciente
    const appointments = await prisma.appointment.findMany({
      where: { patientId: id },
      include: {
        appointmentServices: {
          where: { deletedAt: null },
          include: {
            serviceInstance: {
              select: {
                id: true,
                totalSessions: true,
                service: true,
              },
            },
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
        patientRecords: {
          include: {
            createdBy: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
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
              },
            },
          },
        },
      },
      orderBy: { scheduledDate: 'desc' },
    });

    // Calcular estadísticas
    const totalAppointments = appointments.length;
    const attendedAppointments = appointments.filter(a => a.status === 'attended').length;
    const cancelledAppointments = appointments.filter(a => a.status === 'cancelled').length;
    const noShowAppointments = appointments.filter(a => a.status === 'no_show').length;

    const lastAttended = appointments.find(a => a.status === 'attended' && a.attendedAt);
    const lastAppointment = appointments[0];

    // Tratamientos concluidos anticipadamente
    const concludedOrders = await prisma.serviceInstance.findMany({
      where: { patientId: id, concludedAt: { not: null } },
      include: {
        service: { select: { id: true, name: true } },
        concludedBy: { select: { id: true, firstName: true, lastName: true } },
        appointmentServices: {
          where: { deletedAt: null },
          include: { appointment: { select: { status: true } } },
        },
        // La conclusión vigente (la que no se ha deshecho): lo que se cobró y lo devuelto a saldo.
        adjustments: {
          where: { kind: 'early_conclusion', revertedBy: { is: null } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            attendedSessions: true, unitPriceUsed: true,
            finalPriceBefore: true, finalPriceAfter: true, balanceDelta: true,
          },
        },
      },
      orderBy: { concludedAt: 'desc' },
    });

    const history = {
      patient,
      statistics: {
        totalAppointments,
        attendedAppointments,
        cancelledAppointments,
        noShowAppointments,
        registrationDate: patient.createdAt,
        lastAttendedDate: lastAttended?.attendedAt || null,
        lastAppointmentDate: lastAppointment?.scheduledDate || null,
      },
      appointments,
      concludedOrders,
      // Cambios de paquete, conclusiones y conclusiones deshechas, con su antes y después.
      packageEvents: await getPackageEvents(prisma, { patientId: id }),
    };

    res.json(history);
  } catch (error) {
    logUnexpectedError(req, error);
    console.error('Error fetching patient history:', error);
    res.status(500).json({ error: 'Error al obtener historial del paciente' });
  }
};

export const getCreditHistory = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const patient = await prisma.patient.findUnique({
      where: { id },
      select: { id: true, accountBalance: true },
    });
    if (!patient) { res.status(404).json({ error: 'Paciente no encontrado' }); return; }

    const credits = await prisma.payment.findMany({
      where: { patientId: id, ...BALANCE_PAYMENTS },
      orderBy: { paymentDate: 'desc' },
      include: {
        createdBy: { select: { id: true, firstName: true, lastName: true } },
        paymentOrder: { select: { id: true } },
      },
    });
    // `movements` es la lista que pintan las pantallas: incluye lo que mueve el
    // saldo sin ser un pago (devoluciones por tratamiento concluido) y ya trae
    // el sentido. `credits` se conserva para quien todavía lo lea.
    const movements = await getBalanceMovements(prisma, id);

    res.json({ accountBalance: patient.accountBalance, credits, movements });
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener historial de crédito' });
  }
};
