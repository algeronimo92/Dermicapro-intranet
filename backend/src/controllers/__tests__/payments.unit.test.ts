import { Request, Response } from 'express';
import prisma from '../../config/database';
import { correctPayment, voidPayment } from '../payments.controller';
import * as paymentsService from '../../services/payments.service';

/**
 * Anular y corregir un pago por la API: el motivo es obligatorio (400 antes de
 * tocar la base) y la corrección responde con el pago nuevo.
 */

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: jest.fn(),
    payment: { findUniqueOrThrow: jest.fn() },
  },
}));

// Se conserva el servicio real (parseVoidReason) y sólo se simula lo que escribe.
jest.mock('../../services/payments.service', () => ({
  ...jest.requireActual('../../services/payments.service'),
  voidPayment: jest.fn(),
  correctPayment: jest.fn(),
}));

const db = prisma as unknown as { $transaction: jest.Mock; payment: { findUniqueOrThrow: jest.Mock } };
const service = paymentsService as unknown as { voidPayment: jest.Mock; correctPayment: jest.Mock };

function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: jest.Mock; json: jest.Mock };
}

const call = async (handler: (req: Request, res: Response) => Promise<void>, body: unknown) => {
  const res = response();
  await handler({ params: { id: 'pay-1' }, body, headers: {}, user: { id: 'admin-1' } } as unknown as Request, res);
  return res;
};

beforeEach(() => {
  jest.clearAllMocks();
  db.$transaction.mockImplementation((run: (tx: unknown) => unknown) => run('tx'));
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('POST /payments/:id/void', () => {
  it.each([undefined, {}, { reason: '' }, { reason: '   ' }, { reason: 5 }, { reason: null }])(
    'sin motivo responde 400 y no anula nada: %p',
    async (body) => {
      const res = await call(voidPayment, body);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Indique por qué se anula el pago' });
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(service.voidPayment).not.toHaveBeenCalled();
    },
  );

  it('con motivo anula y guarda el motivo sin espacios sobrantes', async () => {
    const res = await call(voidPayment, { reason: '  Se cobró dos veces  ' });
    expect(service.voidPayment).toHaveBeenCalledWith('tx', 'pay-1', 'admin-1', 'Se cobró dos veces');
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ message: 'Pago anulado correctamente' });
  });
});

describe('POST /payments/:id/correct', () => {
  it('sin motivo responde 400 y no cambia nada', async () => {
    const res = await call(correctPayment, { amountPaid: 50, paymentMethod: 'yape' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Indique por qué se corrige el pago' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('responde 201 con el pago nuevo y el id del anulado', async () => {
    service.correctPayment.mockResolvedValue({ paymentId: 'pay-2', voidedPaymentId: 'pay-1' });
    db.payment.findUniqueOrThrow.mockResolvedValue({ id: 'pay-2', amountPaid: 50 });

    const res = await call(correctPayment, { reason: ' Monto mal digitado ', amountPaid: 50, paymentMethod: 'yape', notes: '' });

    expect(service.correctPayment).toHaveBeenCalledWith('tx', 'pay-1', 'admin-1', {
      reason: 'Monto mal digitado', amountPaid: 50, paymentMethod: 'yape', notes: '',
    });
    expect(db.payment.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'pay-2' } }));
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ payment: { id: 'pay-2', amountPaid: 50 }, voidedPaymentId: 'pay-1' });
  });
});
