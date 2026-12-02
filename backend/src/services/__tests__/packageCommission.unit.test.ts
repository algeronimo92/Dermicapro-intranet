import { Prisma } from '@prisma/client';
import {
  calculateCommissionAmount,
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
