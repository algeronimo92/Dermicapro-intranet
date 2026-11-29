import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  addSupplierReturnFollowup,
  createSupplierReturn,
  getSupplierReturn,
  listSupplierReturns,
} from '../supplierReturns.controller';
import { registerSupplierReturn } from '../../services/inventory/supplierReturns.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {
  supplierReturn: { findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  supplierReturnFollowup: { create: jest.fn() },
  $transaction: jest.fn(),
} }));

jest.mock('../../services/inventory/supplierReturns.service', () => {
  const actual = jest.requireActual('../../services/inventory/supplierReturns.service');
  return { ...actual, registerSupplierReturn: jest.fn() };
});

const db = prisma as unknown as {
  supplierReturn: Record<string, jest.Mock>;
  supplierReturnFollowup: Record<string, jest.Mock>;
  $transaction: jest.Mock;
};
const register = registerSupplierReturn as jest.Mock;

function request(body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) {
  return { body, params, query, user: { id: 'user-1' } } as unknown as Request;
}
function response() {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
}

const KEY = '0b6a1c4e-5f7d-4c38-9a1e-2f3b4c5d6e7f';
const body = { clientRequestId: KEY, reason: 'expired', returnDate: '2026-11-20', items: [{ productId: 'p1', quantity: 2 }] };
/** La devolución guardada con ese identificador (motivo general 'expired'). */
const savedReturn = (lines = [{ productId: 'p1', quantity: 2, reason: null as string | null }]) => ({ id: 'r1', reason: 'expired', items: lines });
const p2002 = () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
  code: 'P2002', clientVersion: 'test', meta: { target: ['created_by_id', 'client_request_id'] },
});

beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
});

describe('createSupplierReturn: reintentos', () => {
  it('registra la devolución con el identificador del intento', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(null);
    register.mockResolvedValue({ id: 'r1' });
    const res = response();
    await createSupplierReturn(request(body), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(db.supplierReturn.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdById_clientRequestId: { createdById: 'user-1', clientRequestId: KEY } },
    }));
    expect(register).toHaveBeenCalledWith(prisma, expect.objectContaining({ clientRequestId: KEY }), 'user-1');
  });

  it('un reintento devuelve la ya registrada sin restar stock otra vez', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(savedReturn());
    const res = response();
    await createSupplierReturn(request(body), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ id: 'r1' }), replayed: true }));
    expect(register).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('un «reintento» con otra cantidad o motivo responde 409 con la devolución que sí quedó', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(savedReturn([{ productId: 'p1', quantity: 1, reason: null }]));
    const res = response();
    await createSupplierReturn(request(body), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ existingId: 'r1', replayMismatch: true }));

    db.supplierReturn.findUnique.mockResolvedValue(savedReturn([{ productId: 'p1', quantity: 2, reason: 'damaged' }]));
    const res2 = response();
    await createSupplierReturn(request(body), res2);
    expect(res2.status).toHaveBeenCalledWith(409);
    expect(register).not.toHaveBeenCalled();
  });

  it('dos envíos a la vez: el que choca con el índice único responde con el primero', async () => {
    db.supplierReturn.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(savedReturn());
    register.mockRejectedValue(p2002());
    const res = response();
    await createSupplierReturn(request(body), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ id: 'r1' }), replayed: true }));
  });

  it('un P2002 que no es de esta persona y clave no se disfraza de reintento', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(null);
    register.mockRejectedValue(p2002());
    const res = response();
    await createSupplierReturn(request(body), res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('sin identificador (pantalla antigua) registra como antes', async () => {
    register.mockResolvedValue({ id: 'r2' });
    const res = response();
    await createSupplierReturn(request({ ...body, clientRequestId: undefined }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(db.supplierReturn.findUnique).not.toHaveBeenCalled();
  });

  it('rechaza un identificador inválido antes de tocar nada', async () => {
    const res = response();
    await createSupplierReturn(request({ ...body, clientRequestId: 'x' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(register).not.toHaveBeenCalled();
  });
});

describe('estado y seguimiento', () => {
  const row = (followups: { outcome: string }[]) => ({ id: 'r1', followups, items: [], createdBy: {} });

  it('la lista trae el estado de cada devolución', async () => {
    db.supplierReturn.findMany.mockResolvedValue([row([]), row([{ outcome: 'credit_note' }, { outcome: 'rejected' }])]);
    db.supplierReturn.count.mockResolvedValue(2);
    const res = response();
    await listSupplierReturns(request({}, {}, { status: 'closed' }), res);
    const { data } = res.json.mock.calls[0][0];
    expect(data.map((r: { status: string }) => r.status)).toEqual(['pending', 'credit_note']);
    const args = db.supplierReturn.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ AND: [{ followups: { some: {} } }] });
    expect(args.include.followups.orderBy).toEqual({ createdAt: 'desc' });
  });

  it('un filtro inválido responde 400', async () => {
    const res = response();
    await listSupplierReturns(request({}, {}, { reason: 'venta' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('el detalle trae estado y respuestas', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(row([{ outcome: 'replaced' }]));
    const res = response();
    await getSupplierReturn(request({}, { id: 'r1' }), res);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ status: 'replaced', followups: [{ outcome: 'replaced' }] });
  });

  it('anota la respuesta del proveedor sin tocar la devolución', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(savedReturn());
    db.supplierReturnFollowup.create.mockResolvedValue({ id: 'f1', outcome: 'replaced' });
    const res = response();
    await addSupplierReturnFollowup(request({ outcome: 'replaced', followupDate: '2026-11-20', note: 'llegó' }, { id: 'r1' }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(db.supplierReturnFollowup.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { returnId: 'r1', outcome: 'replaced', followupDate: new Date('2026-11-20T00:00:00.000Z'), note: 'llegó', createdById: 'user-1' },
    }));
  });

  it('404 si la devolución no existe', async () => {
    db.supplierReturn.findUnique.mockResolvedValue(null);
    const res = response();
    await addSupplierReturnFollowup(request({ outcome: 'replaced', followupDate: '2026-11-20' }, { id: 'x' }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(db.supplierReturnFollowup.create).not.toHaveBeenCalled();
  });

  it('400 con una respuesta inválida', async () => {
    const res = response();
    await addSupplierReturnFollowup(request({ outcome: 'devolvió dinero', followupDate: '2026-11-20' }, { id: 'r1' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
