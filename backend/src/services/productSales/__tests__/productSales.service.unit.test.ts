import { AppError } from '../../../middlewares/errorHandler';
import {
  StockShortageError,
  assertPaymentsCoverTotal,
  buildCommissionListWhere,
  buildSaleListWhere,
  formatSaleNumber,
  parseSaleInput,
  priceLines,
  toCents,
} from '../productSales.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));

/** Lo que se acepta al vender, sin base de datos. Lo demás: productSales.integration.test.ts. */

const valid = {
  items: [{ productId: 'p1', quantity: 2 }],
  payments: [{ method: 'cash', amount: 90 }],
  clientRequestId: 'req-12345678',
};

const rejection = (run: () => unknown) => {
  try {
    run();
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { status: error.statusCode, message: error.message };
  }
};

describe('lo que llega al vender', () => {
  it('acepta productos, pagos y cliente opcional', () => {
    expect(parseSaleInput({ ...valid, customerName: '  Rosa  ' })).toEqual({
      items: [{ productId: 'p1', quantity: 2 }],
      payments: [{ method: 'cash', cents: 9000 }],
      patientId: null,
      customerName: 'Rosa',
      note: null,
      sellerId: null,
      clientRequestId: 'req-12345678',
    });
  });

  it('no acepta descuentos ni precios de la pantalla', () => {
    expect(rejection(() => parseSaleInput({ ...valid, discount: 5 }))?.status).toBe(400);
    expect(rejection(() => parseSaleInput({ ...valid, items: [{ productId: 'p1', quantity: 1, unitPrice: 10 }] }))?.status).toBe(400);
    expect(rejection(() => parseSaleInput({ ...valid, items: [{ productId: 'p1', quantity: 1, discount: 2 }] }))?.status).toBe(400);
  });

  it('no acepta pagar con saldo a favor ni métodos desconocidos', () => {
    expect(rejection(() => parseSaleInput({ ...valid, payments: [{ method: 'account_credit', amount: 90 }] }))?.message)
      .toMatch(/saldo a favor/);
    expect(rejection(() => parseSaleInput({ ...valid, payments: [{ method: 'bitcoin', amount: 90 }] }))?.status).toBe(400);
    expect(rejection(() => parseSaleInput({ ...valid, payments: [] }))?.status).toBe(400);
  });

  it('rechaza cantidades raras y productos repetidos', () => {
    for (const quantity of [0, -1, 1.5, 'x', 1000]) {
      expect(rejection(() => parseSaleInput({ ...valid, items: [{ productId: 'p1', quantity }] }))?.status).toBe(400);
    }
    expect(rejection(() => parseSaleInput({ ...valid, items: [{ productId: 'p1', quantity: 1 }, { productId: 'p1', quantity: 1 }] }))?.message)
      .toMatch(/repetido/);
  });

  it('montos en céntimos, con hasta 2 decimales', () => {
    expect(toCents('45.50', 'Pago')).toBe(4550);
    expect(toCents(0.1 + 0.2, 'Pago')).toBe(30);
    expect(() => toCents(1.234, 'Pago')).toThrow(/2 decimales/);
    expect(() => toCents(0, 'Pago')).toThrow(/mayor que 0/);
  });
});

describe('precio, stock y pagos', () => {
  const row = (id: string, extra: Partial<{ kind: string; is_active: boolean; sale_price: string | null; stock: number }> = {}) => ({
    id, name: `Producto ${id}`, kind: 'retail', is_active: true, sale_price: '45.00', stock: 10, ...extra,
  });

  it('el precio sale del catálogo', () => {
    const lines = priceLines([{ productId: 'a', quantity: 3 }], [row('a', { sale_price: '12.90' }) as never]);
    expect(lines).toEqual([{ productId: 'a', quantity: 3, unitCents: 1290, lineCents: 3870 }]);
  });

  it('junta todos los productos que no alcanzan', () => {
    let error: unknown;
    try {
      priceLines(
        [{ productId: 'a', quantity: 3 }, { productId: 'b', quantity: 1 }, { productId: 'c', quantity: 9 }],
        [row('a', { stock: 2 }), row('b'), row('c', { stock: 0 })] as never,
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(StockShortageError);
    expect((error as StockShortageError).shortages.map(s => s.productId)).toEqual(['a', 'c']);
    expect((error as StockShortageError).statusCode).toBe(409);
  });

  it('insumos, desactivados y sin precio no se venden', () => {
    expect(() => priceLines([{ productId: 'a', quantity: 1 }], [row('a', { kind: 'supply' })] as never)).toThrow(/insumo/);
    expect(() => priceLines([{ productId: 'a', quantity: 1 }], [row('a', { is_active: false })] as never)).toThrow(/desactivado/);
    expect(() => priceLines([{ productId: 'a', quantity: 1 }], [row('a', { sale_price: null })] as never)).toThrow(/precio/);
  });

  it('sin fiado: los pagos deben sumar exactamente el total', () => {
    expect(() => assertPaymentsCoverTotal([{ method: 'cash', cents: 5000 }, { method: 'yape', cents: 4000 }], 9000)).not.toThrow();
    expect(() => assertPaymentsCoverTotal([{ method: 'cash', cents: 5000 }], 9000)).toThrow(/Falta cobrar S\/ 40.00/);
    expect(() => assertPaymentsCoverTotal([{ method: 'cash', cents: 9001 }], 9000)).toThrow(/superan/);
  });
});

describe('listas', () => {
  it('número de venta legible', () => {
    expect(formatSaleNumber(123)).toBe('V-000123');
  });

  it('busca por número de venta con o sin «V-»', () => {
    const where = buildSaleListWhere({ search: 'V-000123' }) as { AND: { OR: unknown[] }[] };
    expect(where.AND[0].OR).toContainEqual({ saleNumber: 123 });
  });

  it('valida fechas, método y estado', () => {
    expect(() => buildSaleListWhere({ from: '2026-13-01' })).toThrow(AppError);
    expect(() => buildSaleListWhere({ from: '2026-12-05', to: '2026-12-01' })).toThrow(/posterior/);
    expect(() => buildSaleListWhere({ method: 'account_credit' })).toThrow(/Método/);
    expect(() => buildSaleListWhere({ status: 'x' })).toThrow(/estado/);
  });

  it('quien no es admin sólo ve sus comisiones, aunque pida las de otro', () => {
    const where = buildCommissionListWhere({ sellerId: 'otro' }, { id: 'yo', roleName: 'assistant' }) as { AND: unknown[] };
    expect(where.AND).toEqual([{ sellerId: 'yo' }]);
    const asAdmin = buildCommissionListWhere({ sellerId: 'otro' }, { id: 'yo', roleName: 'admin' }) as { AND: unknown[] };
    expect(asAdmin.AND).toEqual([{ sellerId: 'otro' }]);
  });
});
