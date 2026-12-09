import { Request, Response } from 'express';
import fs from 'fs';
import prisma from '../config/database';
import { AppError, logUnexpectedError } from '../middlewares/errorHandler';
import { parseStartOfDay } from '../utils/dateUtils';
import {
  correctPayment as correctPaymentInTransaction,
  createPaymentInTx,
  lockOrderForPayment,
  parseVoidReason,
  settleNewPayment,
  validateNewPayment,
  voidPayment as voidPaymentInTransaction,
} from '../services/payments.service';
import { getAppointmentSalesSummary } from '../services/appointmentSales.service';
import { getPaymentTotals, parsePaymentListQuery, paymentListWhere } from '../services/paymentListing';

export const getAllPayments = async (req: Request, res: Response): Promise<void> => {
  try {
    const filters = parsePaymentListQuery(req.query);
    const skip = (filters.page - 1) * filters.limit;
    const take = filters.limit;

    // Por defecto excluye anulados; pasar includeVoided=true para verlos todos
    const where = { ...paymentListWhere(filters), ...(filters.includeVoided ? {} : { voidedAt: null }) };

    const [payments, total, totals, appointmentSales] = await Promise.all([
      prisma.payment.findMany({
        where,
        skip,
        take,
        orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
        include: {
          patient: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              dni: true,
            },
          },
          paymentOrder: {
            select: {
              id: true,
              totalAmount: true,
              status: true,
              orders: {
                select: {
                  service: {
                    select: {
                      name: true,
                    },
                  },
                },
              },
            },
          },
          appointment: {
            select: {
              id: true,
              scheduledDate: true,
              status: true,
            },
          },
          createdBy: {
            select: { id: true, firstName: true, lastName: true },
          },
          voidedBy: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
      }),
      prisma.payment.count({ where }),
      // De todo lo que cumple los filtros, no sólo de la página.
      getPaymentTotals(prisma, filters),
      // Lo separado en las citas del periodo y lo vendido en cabina (sólo por fechas).
      getAppointmentSalesSummary(prisma, filters),
    ]);

    res.json({
      data: payments,
      pagination: {
        page: filters.page,
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
      totals,
      appointmentSales,
      range: { dateFrom: filters.dateFrom, dateTo: filters.dateTo },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al obtener pagos' });
  }
};

export const getPaymentById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const payment = await prisma.payment.findUnique({
      where: { id },
      include: {
        patient: true,
        paymentOrder: {
          include: {
            orders: {
              include: {
                service: true,
              },
            },
            payments: {
              orderBy: { paymentDate: 'desc' },
            },
          },
        },
        appointment: true,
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

    if (!payment) {
      throw new AppError('Pago no encontrado', 404);
    }

    res.json(payment);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al obtener pago' });
    }
  }
};

export const createPayment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { paymentDate, receiptUrl, notes } = req.body;
    // Qué tipos y combinaciones se aceptan: ver validateNewPayment.
    const payment = validateNewPayment(req.body);

    const result = await prisma.$transaction(async (tx) => {
      // Bloqueos siempre en este orden: orden de pago -> paciente.
      await lockOrderForPayment(tx, payment);

      if (!payment.paymentOrderId) {
        const patient = await tx.patient.findUnique({ where: { id: payment.patientId }, select: { id: true } });
        if (!patient) throw new AppError('Paciente no encontrado', 404);
      }

      const created = await createPaymentInTx(tx, payment, {
        paymentDate: paymentDate ? parseStartOfDay(paymentDate) : new Date(),
        receiptUrl,
        notes,
        createdById: req.user!.id,
      });

      // Descuenta el saldo si se pagó con saldo a favor (409 si no alcanza) y
      // recalcula la orden con el recálculo único.
      await settleNewPayment(tx, payment);

      return tx.payment.findUniqueOrThrow({
        where: { id: created.id },
        include: {
          patient: true,
          paymentOrder: true,
          appointment: true,
          createdBy: { select: { id: true, firstName: true, lastName: true } },
        },
      });
    });

    res.status(201).json(result);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error creating payment:', error);
      res.status(500).json({ error: 'Error al crear pago' });
    }
  }
};

export const addCredit = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id: patientId } = req.params;
    const { amount, paymentMethod, notes, receiptUrl } = req.body;

    if (!amount || !paymentMethod) {
      throw new AppError('amount y paymentMethod son requeridos', 400);
    }
    const parsed = parseFloat(amount);
    if (isNaN(parsed) || parsed <= 0) throw new AppError('El monto debe ser mayor a 0', 400);
    if (paymentMethod === 'account_credit') {
      throw new AppError('No se puede usar saldo a favor para cargar saldo a favor', 400);
    }

    const patient = await prisma.patient.findUnique({ where: { id: patientId } });
    if (!patient) throw new AppError('Paciente no encontrado', 404);

    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          patientId,
          amountPaid: parsed,
          paymentMethod,
          paymentType: 'account_credit',
          paymentDate: new Date(),
          notes,
          receiptUrl,
          createdById: req.user!.id,
        },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true } },
        },
      });

      const updatedPatient = await tx.patient.update({
        where: { id: patientId },
        data: { accountBalance: { increment: parsed } },
        select: { id: true, accountBalance: true },
      });

      return { payment, accountBalance: updatedPatient.accountBalance };
    });

    res.status(201).json(result);
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error adding credit:', error);
      res.status(500).json({ error: 'Error al agregar crédito' });
    }
  }
};

export const updatePayment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { notes, receiptUrl } = req.body;

    const payment = await prisma.payment.update({
      where: { id },
      data: {
        notes,
        receiptUrl,
      },
      include: {
        patient: true,
        paymentOrder: true,
        appointment: true,
      },
    });

    res.json(payment);
  } catch (error) {
    logUnexpectedError(req, error);
    res.status(500).json({ error: 'Error al actualizar pago' });
  }
};

export const voidPayment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const reason = parseVoidReason(req.body?.reason);

    // Todo dentro de la transacción y con la orden y el pago bloqueados: la
    // comprobación de "ya anulado" y el ajuste de saldo no se pueden cruzar con
    // otra anulación ni con una devolución a saldo de la misma orden.
    await prisma.$transaction((tx) => voidPaymentInTransaction(tx, id, req.user!.id, reason));

    res.json({ message: 'Pago anulado correctamente' });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Error al anular pago' });
    }
  }
};

/**
 * Corrige el monto o el método de un pago de una orden: anula el original y
 * registra el correcto en una sola transacción (ver correctPayment).
 */
export const correctPayment = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { amountPaid, paymentMethod, notes } = req.body ?? {};
    const reason = parseVoidReason(req.body?.reason, 'Indique por qué se corrige el pago');

    const corrected = await prisma.$transaction((tx) =>
      correctPaymentInTransaction(tx, id, req.user!.id, { reason, amountPaid, paymentMethod, notes }));

    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: corrected.paymentId },
      include: {
        patient: true,
        paymentOrder: true,
        appointment: true,
        createdBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    res.status(201).json({ payment, voidedPaymentId: corrected.voidedPaymentId });
  } catch (error) {
    logUnexpectedError(req, error);
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error correcting payment:', error);
      res.status(500).json({ error: 'Error al corregir pago' });
    }
  }
};

export const uploadReceipt = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const files = req.files as Express.Multer.File[] | undefined;

    if (!files || files.length === 0) {
      throw new AppError('No se subieron archivos', 400);
    }

    const existing = await prisma.payment.findUnique({
      where: { id },
      select: { receiptUrls: true },
    });
    if (!existing) throw new AppError('Pago no encontrado', 404);

    const currentUrls = existing.receiptUrls || [];
    if (currentUrls.length + files.length > 3) {
      files.forEach(f => { try { fs.unlinkSync(f.path); } catch {} });
      throw new AppError(`Solo se permiten 3 comprobantes. Ya tiene ${currentUrls.length}.`, 400);
    }

    const newUrls = files.map(f => `/uploads/${f.filename}`);

    const payment = await prisma.payment.update({
      where: { id },
      data: {
        receiptUrls: { push: newUrls },
        receiptUrl: currentUrls.length === 0 ? newUrls[0] : undefined,
      },
      include: {
        patient: true,
        paymentOrder: true,
        appointment: true,
        createdBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    res.json(payment);
  } catch (error) {
    logUnexpectedError(req, error);
    const files = req.files as Express.Multer.File[] | undefined;
    if (files) files.forEach(f => { try { fs.unlinkSync(f.path); } catch {} });
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
    } else {
      console.error('Error uploading receipt:', error);
      res.status(500).json({ error: 'Error al subir comprobante' });
    }
  }
};
