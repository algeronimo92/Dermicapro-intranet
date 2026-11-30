import { Prisma } from '@prisma/client';
import { resolvePackagePricing, soldPackageSnapshot, touchesPricing } from '../servicePackagePricing';

/**
 * El precio por sesión sin descuento es con lo que se cobran las sesiones
 * hechas de un tratamiento que se deja a medias. Estas reglas evitan que el
 * catálogo guarde un valor con el que la devolución saldría mal.
 */
describe('resolvePackagePricing: crear un paquete', () => {
  it('x3 de S/ 400 con sesión suelta a S/ 180', () => {
    expect(resolvePackagePricing({ sessions: 3, price: 400, unitPrice: 180 }))
      .toEqual({ sessions: 3, price: 400, unitPrice: 180 });
  });

  it('en un paquete de 1 sesión el precio por sesión es su precio, se envíe lo que se envíe', () => {
    expect(resolvePackagePricing({ sessions: 1, price: 180 })).toEqual({ sessions: 1, price: 180, unitPrice: 180 });
    expect(resolvePackagePricing({ sessions: 1, price: 180, unitPrice: 999 })).toEqual({ sessions: 1, price: 180, unitPrice: 180 });
    expect(resolvePackagePricing({ price: 180 })).toEqual({ sessions: 1, price: 180, unitPrice: 180 });
  });

  it('un servicio gratuito (control a S/ 0) es válido', () => {
    expect(resolvePackagePricing({ sessions: 1, price: 0 })).toEqual({ sessions: 1, price: 0, unitPrice: 0 });
    expect(resolvePackagePricing({ sessions: 3, price: 0, unitPrice: 0 })).toEqual({ sessions: 3, price: 0, unitPrice: 0 });
  });

  it('un paquete de varias sesiones no se crea sin precio por sesión', () => {
    expect(() => resolvePackagePricing({ sessions: 3, price: 400 })).toThrow('El precio por sesión sin descuento es requerido');
    expect(() => resolvePackagePricing({ sessions: 3, price: 400, unitPrice: null })).toThrow('requerido');
    expect(() => resolvePackagePricing({ sessions: 3, price: 400, unitPrice: '' })).toThrow('requerido');
  });

  it('el paquete no puede costar más que sus sesiones sueltas, y lo dice con soles', () => {
    expect(() => resolvePackagePricing({ sessions: 3, price: 400, unitPrice: 100 })).toThrow(
      'El paquete (S/ 400.00) no puede costar más que sus 3 sesiones sueltas (3 × S/ 100.00 = S/ 300.00)',
    );
  });

  it('sin descuento (precio = sesiones × precio por sesión) es válido, al céntimo', () => {
    expect(resolvePackagePricing({ sessions: 3, price: 540, unitPrice: 180 }).unitPrice).toBe(180);
    // 100 / 3 no es exacto: 33.34 × 3 = 100.02 cubre los S/ 100; 33.33 × 3 = 99.99 no.
    expect(resolvePackagePricing({ sessions: 3, price: 100, unitPrice: 33.34 }).unitPrice).toBe(33.34);
    expect(() => resolvePackagePricing({ sessions: 3, price: 100, unitPrice: 33.33 })).toThrow('no puede costar más');
  });

  it('acepta los números como texto (así llegan de un formulario)', () => {
    expect(resolvePackagePricing({ sessions: '3', price: '400.00', unitPrice: '180.5' }))
      .toEqual({ sessions: 3, price: 400, unitPrice: 180.5 });
  });

  it.each([
    [{ sessions: 3, unitPrice: 180 }, 'El precio es requerido'],
    [{ sessions: 3, price: -1, unitPrice: 180 }, 'El precio debe ser mayor o igual a 0'],
    [{ sessions: 3, price: 'abc', unitPrice: 180 }, 'El precio debe ser mayor o igual a 0'],
    [{ sessions: 0, price: 100 }, 'El número de sesiones debe ser al menos 1'],
    [{ sessions: 2.5, price: 100, unitPrice: 50 }, 'El número de sesiones debe ser al menos 1'],
    [{ sessions: 3, price: 400, unitPrice: -5 }, 'El precio por sesión sin descuento debe ser mayor o igual a 0'],
    [{ sessions: 3, price: 400, unitPrice: Infinity }, 'El precio por sesión sin descuento debe ser mayor o igual a 0'],
  ])('rechaza %j', (input, message) => {
    expect(() => resolvePackagePricing(input)).toThrow(message);
  });

  it('los rechazos son errores 400', () => {
    expect(() => resolvePackagePricing({ sessions: 3, price: 400 })).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('resolvePackagePricing: editar un paquete', () => {
  const x3 = { sessions: 3, price: 400, unitPrice: 180 };
  const x1 = { sessions: 1, price: 180, unitPrice: 180 };

  it('lo que no se envía se conserva', () => {
    expect(resolvePackagePricing({ price: 450 }, x3)).toEqual({ sessions: 3, price: 450, unitPrice: 180 });
    expect(resolvePackagePricing({ unitPrice: 200 }, x3)).toEqual({ sessions: 3, price: 400, unitPrice: 200 });
  });

  it('subir el precio del paquete por encima de sus sesiones sueltas se rechaza', () => {
    expect(() => resolvePackagePricing({ price: 600 }, x3)).toThrow('no puede costar más que sus 3 sesiones sueltas');
  });

  it('agregar sesiones sin tocar el precio por sesión se revisa con el total nuevo', () => {
    expect(resolvePackagePricing({ sessions: 6 }, x3)).toEqual({ sessions: 6, price: 400, unitPrice: 180 });
    expect(() => resolvePackagePricing({ sessions: 2 }, x3)).toThrow('no puede costar más que sus 2 sesiones sueltas');
  });

  it('al cambiar el precio de un paquete de 1 sesión, su precio por sesión lo sigue', () => {
    expect(resolvePackagePricing({ price: 200 }, x1)).toEqual({ sessions: 1, price: 200, unitPrice: 200 });
  });

  it('pasar un paquete de 1 sesión a varias exige decir el precio por sesión', () => {
    expect(() => resolvePackagePricing({ sessions: 3, price: 400 }, x1)).toThrow('requerido');
    expect(resolvePackagePricing({ sessions: 3, price: 400, unitPrice: 180 }, x1)).toEqual(x3);
  });

  it('pasar un paquete de varias sesiones a 1 deja el precio por sesión igual al precio', () => {
    expect(resolvePackagePricing({ sessions: 1 }, x3)).toEqual({ sessions: 1, price: 400, unitPrice: 400 });
  });
});

describe('touchesPricing', () => {
  it('activar o renombrar un paquete no toca precios', () => {
    expect(touchesPricing({})).toBe(false);
    expect(touchesPricing({ isActive: false, label: 'x3' } as never)).toBe(false);
  });

  it.each(['sessions', 'price', 'unitPrice'])('%s sí', (field) => {
    expect(touchesPricing({ [field]: 1 })).toBe(true);
  });
});

describe('soldPackageSnapshot', () => {
  it('guarda el precio por sesión del catálogo y dice que es de la venta', () => {
    const unitPrice = new Prisma.Decimal('180.00');
    expect(soldPackageSnapshot({ unitPrice })).toEqual({ unitSessionPrice: unitPrice, unitSessionPriceSource: 'sale' });
  });
});
