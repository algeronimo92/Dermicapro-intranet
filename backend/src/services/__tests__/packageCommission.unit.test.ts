import { Prisma } from '@prisma/client';
import {
  calculateCommissionAmount,
  commissionSchemeFor,
  commissionSettingsOf,
  parseCabinCommissions,
  parsePackageCommission,
  resolveEffectiveCommission,
  touchesCommission,
} from '../commission.service';

/**
 * La comisión es de cada paquete del catálogo (no es lo mismo vender 1 sesión
 * que un paquete de 3): se guarda completa y no se hereda del servicio.
 */

describe('parsePackageCommission', () => {
  it('porcentaje: guarda la tasa y deja vacío el monto fijo', () => {
    expect(parsePackageCommission({ commissionType: 'percentage', commissionRate: 0.1, commissionFixedAmount: 50 }))
      .toEqual({ commissionType: 'percentage', commissionRate: 0.1, commissionFixedAmount: null });
  });

  it('monto fijo: guarda el monto y deja vacía la tasa', () => {
    expect(parsePackageCommission({ commissionType: 'fixed', commissionFixedAmount: '18', commissionRate: 0.1 }))
      .toEqual({ commissionType: 'fixed', commissionRate: null, commissionFixedAmount: 18 });
  });

  it('0 es «no paga comisión» y es válido', () => {
    expect(parsePackageCommission({ commissionType: 'percentage', commissionRate: 0 }).commissionRate).toBe(0);
    expect(parsePackageCommission({ commissionType: 'fixed', commissionFixedAmount: 0 }).commissionFixedAmount).toBe(0);
  });

  it.each([
    [{}, 'Indique la comisión del paquete: porcentaje o monto fijo'],
    // Antes, null era «hereda la del servicio»: ya no hay de quién heredar.
    [{ commissionType: null }, 'Indique la comisión del paquete: porcentaje o monto fijo'],
    [{ commissionType: 'otra' }, 'Indique la comisión del paquete: porcentaje o monto fijo'],
    [{ commissionType: 'percentage' }, 'Indique el porcentaje de comisión del paquete (0 si no paga comisión)'],
    [{ commissionType: 'percentage', commissionRate: null }, 'Indique el porcentaje de comisión del paquete (0 si no paga comisión)'],
    [{ commissionType: 'percentage', commissionRate: 1.5 }, 'La tasa de comisión debe estar entre 0 y 1 (0% - 100%)'],
    [{ commissionType: 'percentage', commissionRate: -0.1 }, 'La tasa de comisión debe estar entre 0 y 1 (0% - 100%)'],
    [{ commissionType: 'percentage', commissionRate: 'abc' }, 'La tasa de comisión debe estar entre 0 y 1 (0% - 100%)'],
    [{ commissionType: 'fixed' }, 'Indique el monto de comisión del paquete (0 si no paga comisión)'],
    [{ commissionType: 'fixed', commissionFixedAmount: '' }, 'Indique el monto de comisión del paquete (0 si no paga comisión)'],
    [{ commissionType: 'fixed', commissionFixedAmount: -5 }, 'El monto fijo de comisión debe ser mayor o igual a 0'],
  ])('rechaza %j', (body, message) => {
    expect(() => parsePackageCommission(body)).toThrow(message);
    expect(() => parsePackageCommission(body)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('touchesCommission', () => {
  it('distingue una edición de comisión de una que sólo activa, renombra o cambia el precio', () => {
    expect(touchesCommission({ commissionType: 'fixed' })).toBe(true);
    expect(touchesCommission({ commissionRate: 0.1 })).toBe(true);
    expect(touchesCommission({ commissionType: null })).toBe(true);
    expect(touchesCommission({ isActive: false, label: 'x3', price: 400 })).toBe(false);
  });
});

describe('comisión de un paquete vendido', () => {
  const settings = (type: string | null, rate: string | null, fixed: string | null) => ({
    commissionType: type,
    commissionRate: rate === null ? null : new Prisma.Decimal(rate),
    commissionFixedAmount: fixed === null ? null : new Prisma.Decimal(fixed),
  });

  it('porcentaje: sobre el precio final del paquete vendido', () => {
    const commission = resolveEffectiveCommission(settings('percentage', '0.1000', null));
    expect(calculateCommissionAmount(400, commission)).toEqual({ commissionRate: 0.1, commissionAmount: 40 });
  });

  it('monto fijo: el mismo sea cual sea el precio final', () => {
    const commission = resolveEffectiveCommission(settings('fixed', null, '18.00'));
    expect(calculateCommissionAmount(400, commission)).toEqual({ commissionRate: 0, commissionAmount: 18 });
    expect(calculateCommissionAmount(300, commission)).toEqual({ commissionRate: 0, commissionAmount: 18 });
  });

  it('un paquete sin comisión definida no paga nada (ya no hay un 5 % escondido)', () => {
    expect(calculateCommissionAmount(400, resolveEffectiveCommission(settings(null, null, null))))
      .toEqual({ commissionRate: 0, commissionAmount: 0 });
    expect(calculateCommissionAmount(400, resolveEffectiveCommission(settings('percentage', null, null))))
      .toEqual({ commissionRate: 0, commissionAmount: 0 });
    expect(calculateCommissionAmount(400, resolveEffectiveCommission(settings('fixed', null, null))))
      .toEqual({ commissionRate: 0, commissionAmount: 0 });
  });
});

describe('cuadros de comisión por rol', () => {
  it('el vendedor cobra con el cuadro de vendedores, haya cambio o no', () => {
    expect(commissionSchemeFor('sales', false)).toBe('sales');
    expect(commissionSchemeFor('sales', true)).toBe('sales');
  });

  it('personal médico, asistentes y administración son personal de cabina', () => {
    for (const role of ['medical_staff', 'assistant', 'admin']) {
      expect(commissionSchemeFor(role, false)).toBe('cabin_sale');
      expect(commissionSchemeFor(role, true)).toBe('cabin_change');
    }
  });

  it('cada cuadro lee sus propias columnas del paquete', () => {
    const servicePackage = {
      commissionType: 'percentage', commissionRate: new Prisma.Decimal('0.1'), commissionFixedAmount: null,
      cabinChangeCommissionType: 'fixed', cabinChangeCommissionRate: null,
      cabinChangeCommissionFixedAmount: new Prisma.Decimal(30),
      cabinSaleCommissionType: 'fixed', cabinSaleCommissionRate: null,
      cabinSaleCommissionFixedAmount: new Prisma.Decimal(50),
    };
    const amount = (scheme: 'sales' | 'cabin_change' | 'cabin_sale') =>
      calculateCommissionAmount(400, resolveEffectiveCommission(commissionSettingsOf(servicePackage, scheme)))
        .commissionAmount;

    expect(amount('sales')).toBe(40);
    expect(amount('cabin_change')).toBe(30);
    expect(amount('cabin_sale')).toBe(50);
  });

  it('un paquete sin cuadros de cabina (creado por la versión anterior) no paga en cabina', () => {
    const servicePackage = { commissionType: 'fixed', commissionRate: null, commissionFixedAmount: new Prisma.Decimal(18) };
    const { commissionAmount } = calculateCommissionAmount(
      400, resolveEffectiveCommission(commissionSettingsOf(servicePackage, 'cabin_sale')));
    expect(commissionAmount).toBe(0);
  });
});

describe('parseCabinCommissions', () => {
  it('sin campos de cabina no toca nada (la pantalla anterior no los envía)', () => {
    expect(parseCabinCommissions({ commissionType: 'fixed', commissionFixedAmount: 10 })).toEqual({});
  });

  it('guarda cada cuadro que llega, completo', () => {
    expect(parseCabinCommissions({
      cabinChangeCommissionType: 'fixed', cabinChangeCommissionFixedAmount: '30',
      cabinSaleCommissionType: 'percentage', cabinSaleCommissionRate: 0.05,
    })).toEqual({
      cabinChangeCommissionType: 'fixed', cabinChangeCommissionRate: null, cabinChangeCommissionFixedAmount: 30,
      cabinSaleCommissionType: 'percentage', cabinSaleCommissionRate: 0.05, cabinSaleCommissionFixedAmount: null,
    });
  });

  it('sólo uno de los dos: el otro queda como estaba', () => {
    expect(parseCabinCommissions({ cabinSaleCommissionType: 'fixed', cabinSaleCommissionFixedAmount: 50 })).toEqual({
      cabinSaleCommissionType: 'fixed', cabinSaleCommissionRate: null, cabinSaleCommissionFixedAmount: 50,
    });
  });

  it('un cuadro a medias se rechaza diciendo cuál es', () => {
    expect(() => parseCabinCommissions({ cabinChangeCommissionType: 'fixed' }))
      .toThrow('Indique el monto de comisión de cabina por cambio del paquete (0 si no paga comisión)');
    expect(() => parseCabinCommissions({ cabinSaleCommissionRate: 0.1 }))
      .toThrow('Indique la comisión de cabina por venta del paquete: porcentaje o monto fijo');
    expect(() => parseCabinCommissions({ cabinSaleCommissionType: 'percentage', cabinSaleCommissionRate: 1.5 }))
      .toThrow('La tasa de comisión de cabina por venta debe estar entre 0 y 1 (0% - 100%)');
  });
});
