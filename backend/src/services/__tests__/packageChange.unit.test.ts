import { Prisma } from '@prisma/client';
import { AppError } from '../../middlewares/errorHandler';
import { calculatePackageChange, parseChangeInput, planSessions } from '../packageChange.service';

/**
 * Cambio de paquete, sin base de datos: la cuenta y qué sesiones se quedan.
 * Lo que depende de bloqueos y de lo guardado se prueba en
 * __integration__/packageChange.integration.test.ts.
 */

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

const d = (value: number) => new Prisma.Decimal(value);
const order = (paidNet: number, totalBefore = 400, otherPackagesTotal = 0, statusBefore = 'paid') =>
  ({ totalBefore: d(totalBefore), statusBefore, otherPackagesTotal: d(otherPackagesTotal), paidNet: d(paidNet) });

const figures = (newPrice: number, input: ReturnType<typeof order> | null) => {
  const result = calculatePackageChange(d(newPrice), input);
  return {
    total: result.order?.totalAfter.toNumber() ?? null,
    status: result.order?.statusAfter ?? null,
    debt: result.order ? [result.order.debtBefore.toNumber(), result.order.debtAfter.toNumber()] : null,
    credit: result.creditAmount.toNumber(),
  };
};

describe('calculatePackageChange: x3 de S/ 400 a x1 de S/ 180', () => {
  it('sin orden de pago no se mueve dinero', () => {
    expect(figures(180, null)).toEqual({ total: null, status: null, debt: null, credit: 0 });
  });

  it('orden pendiente: el total baja y sigue pendiente', () => {
    expect(figures(180, order(0, 400, 0, 'pending'))).toEqual({ total: 180, status: 'pending', debt: [400, 180], credit: 0 });
  });

  it('pagó 250: queda pagada y vuelven 70', () => {
    expect(figures(180, order(250, 400, 0, 'partial'))).toEqual({ total: 180, status: 'paid', debt: [150, 0], credit: 70 });
  });

  it('pagada: vuelven 220', () => {
    expect(figures(180, order(400))).toEqual({ total: 180, status: 'paid', debt: [0, 0], credit: 220 });
  });

  it('con otro tratamiento en la orden, lo pagado lo cubre primero', () => {
    expect(figures(180, order(500, 700, 300, 'partial'))).toEqual({ total: 480, status: 'paid', debt: [200, 0], credit: 20 });
  });

  it('a un paquete más caro sólo sube la deuda', () => {
    expect(figures(900, order(400))).toEqual({ total: 900, status: 'partial', debt: [0, 500], credit: 0 });
  });

  it('una orden ya cancelada no se toca', () => {
    expect(figures(180, order(0, 400, 0, 'cancelled'))).toEqual({ total: 400, status: 'cancelled', debt: [0, 0], credit: 0 });
  });
});

describe('planSessions: qué sesiones se quedan', () => {
  const session = (appointmentId: string, day: number, status = 'reserved', sessionNumber: number | null = day) =>
    ({ appointmentId, status, sessionNumber, scheduledDate: new Date(Date.UTC(2026, 11, day)) });
  const ids = (list: { appointmentId: string }[]) => list.map((s) => s.appointmentId);

  it('a x1: sólo la de la cita desde la que se pide', () => {
    const plan = planSessions([session('a', 1), session('b', 2), session('c', 3)], 'b', 1);
    expect(ids(plan.kept)).toEqual(['b']);
    expect(ids(plan.removed)).toEqual(['a', 'c']);
  });

  it('se completa con las más próximas y quedan en orden de fecha', () => {
    const plan = planSessions([session('a', 1), session('b', 2), session('c', 3), session('d', 4)], 'd', 3);
    expect(ids(plan.kept)).toEqual(['a', 'b', 'd']);
    expect(ids(plan.removed)).toEqual(['c']);
  });

  it('las de citas «no asistió» se dan de baja siempre, aunque quepan', () => {
    const plan = planSessions([session('a', 1, 'no_show'), session('b', 2), session('c', 3)], 'b', 6);
    expect(ids(plan.kept)).toEqual(['b', 'c']);
    expect(ids(plan.removed)).toEqual(['a']);
  });

  it('a un paquete más grande no se quita ninguna', () => {
    const plan = planSessions([session('a', 1, 'in_progress')], 'a', 3);
    expect(ids(plan.kept)).toEqual(['a']);
    expect(plan.removed).toEqual([]);
  });
});

describe('lo que llega al cambiar de paquete', () => {
  const valid = { appointmentId: 'apt1', newServicePackageId: 'pkg1', clientRequestId: 'req-12345678', expectedCreditAmount: 220 };
  const status = (body: unknown) => {
    try {
      parseChangeInput(body);
      return 200;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return error.statusCode;
    }
  };

  it('acepta la cita, el paquete nuevo, el identificador y el monto del resumen', () => {
    expect(parseChangeInput({ ...valid, reason: '  prefiere una sola  ' })).toMatchObject({
      appointmentId: 'apt1', newServicePackageId: 'pkg1', reason: 'prefiere una sola', clientRequestId: 'req-12345678',
    });
    expect(parseChangeInput(valid).reason).toBeNull();
  });

  it.each(['appointmentId', 'newServicePackageId', 'clientRequestId', 'expectedCreditAmount'])('exige %s', (field) => {
    expect(status({ ...valid, [field]: undefined })).toBe(400);
  });
});
