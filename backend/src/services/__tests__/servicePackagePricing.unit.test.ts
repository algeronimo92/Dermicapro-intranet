import { Prisma } from '@prisma/client';
import {
  assertPackagesFitUnitPrice,
  parseServiceUnitPrice,
  resolvePackagePricing,
  soldPackageSnapshot,
  touchesPricing,
} from '../servicePackagePricing';

/**
 * El precio de una sesión suelta es del servicio; cada paquete tiene su precio
 * y no puede costar más que sus sesiones sueltas. Con el precio por sesión se
 * valoran las sesiones hechas al concluir un tratamiento antes de tiempo.
 */

describe('parseServiceUnitPrice: el precio por sesión del servicio', () => {
  it('lo acepta como número o como texto de formulario, al céntimo', () => {
    expect(parseServiceUnitPrice(180)).toBe(180);
    expect(parseServiceUnitPrice('180.5')).toBe(180.5);
    expect(parseServiceUnitPrice(0)).toBe(0);
  });

  it.each([undefined, null, ''])('es obligatorio (%p)', (value) => {
    expect(() => parseServiceUnitPrice(value)).toThrow('El precio por sesión sin descuento es requerido');
  });

  it.each([-1, 'abc', NaN, Infinity])('rechaza %p', (value) => {
    expect(() => parseServiceUnitPrice(value)).toThrow('El precio por sesión sin descuento debe ser mayor o igual a 0');
  });

  it('los rechazos son errores 400', () => {
    expect(() => parseServiceUnitPrice(undefined)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('resolvePackagePricing: crear un paquete', () => {
  it('guarda sesiones y precio, con la copia del precio por sesión del servicio', () => {
    expect(resolvePackagePricing({ sessions: 3, price: 400 }, 180))
      .toEqual({ sessions: 3, price: 400, unitPrice: 180 });
  });

  it('el precio por sesión no se toma de la petición: es el del servicio', () => {
    const input = { sessions: 3, price: 400, unitPrice: 999 } as Parameters<typeof resolvePackagePricing>[0];
    expect(resolvePackagePricing(input, 180).unitPrice).toBe(180);
  });

  it('sin sesiones es un paquete de 1', () => {
    expect(resolvePackagePricing({ price: 180 }, 180)).toEqual({ sessions: 1, price: 180, unitPrice: 180 });
  });

  it('el de 1 sesión puede costar menos que la sesión suelta (promoción), no más', () => {
    expect(resolvePackagePricing({ sessions: 1, price: 150 }, 180)).toEqual({ sessions: 1, price: 150, unitPrice: 180 });
    expect(() => resolvePackagePricing({ sessions: 1, price: 200 }, 180)).toThrow(
      'El paquete (S/ 200.00) no puede costar más que una sesión suelta (1 × S/ 180.00 = S/ 180.00). ' +
      'Baje el precio del paquete o suba el precio por sesión en el servicio',
    );
  });

  it('un servicio gratuito (S/ 0.00) es válido', () => {
    expect(resolvePackagePricing({ sessions: 1, price: 0 }, 0)).toEqual({ sessions: 1, price: 0, unitPrice: 0 });
    expect(resolvePackagePricing({ sessions: 3, price: 0 }, 0)).toEqual({ sessions: 3, price: 0, unitPrice: 0 });
  });

  it('no deja que el paquete cueste más que sus sesiones sueltas, y dice cuánto', () => {
    expect(() => resolvePackagePricing({ sessions: 3, price: 400 }, 100)).toThrow(
      'El paquete (S/ 400.00) no puede costar más que sus 3 sesiones sueltas (3 × S/ 100.00 = S/ 300.00). ' +
      'Baje el precio del paquete o suba el precio por sesión en el servicio',
    );
  });

  it('acepta el paquete sin descuento y compara en céntimos', () => {
    expect(resolvePackagePricing({ sessions: 3, price: 540 }, 180).price).toBe(540);
    // 33.33 × 3 = 99.99 no cubre S/ 100; 33.34 × 3 = 100.02 sí.
    expect(resolvePackagePricing({ sessions: 3, price: 100 }, 33.34).price).toBe(100);
    expect(() => resolvePackagePricing({ sessions: 3, price: 100 }, 33.33)).toThrow('no puede costar más que');
  });

  it('acepta los valores como texto de formulario', () => {
    expect(resolvePackagePricing({ sessions: '3', price: '400.00' }, 180.5))
      .toEqual({ sessions: 3, price: 400, unitPrice: 180.5 });
  });

  it('un servicio sin precio por sesión no admite paquetes', () => {
    expect(() => resolvePackagePricing({ sessions: 3, price: 400 }, null))
      .toThrow('El servicio todavía no tiene precio por sesión sin descuento');
  });

  it.each([
    [{ sessions: 0, price: 100 }, 'El número de sesiones debe ser al menos 1'],
    [{ sessions: 1.5, price: 100 }, 'El número de sesiones debe ser al menos 1'],
    [{ sessions: 'abc', price: 100 }, 'El número de sesiones debe ser al menos 1'],
    [{ sessions: 1 }, 'El precio es requerido'],
    [{ sessions: 1, price: -1 }, 'El precio debe ser mayor o igual a 0'],
    [{ sessions: 1, price: 'abc' }, 'El precio debe ser mayor o igual a 0'],
  ])('rechaza %j', (input, message) => {
    expect(() => resolvePackagePricing(input, 180)).toThrow(message);
  });

  it('los rechazos son errores 400', () => {
    expect(() => resolvePackagePricing({ sessions: 1 }, 180)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('resolvePackagePricing: editar un paquete', () => {
  const x3 = { sessions: 3, price: 400 };

  it('lo que no viene se toma del paquete guardado', () => {
    expect(resolvePackagePricing({ price: 450 }, 180, x3)).toEqual({ sessions: 3, price: 450, unitPrice: 180 });
    expect(resolvePackagePricing({ sessions: 6 }, 180, x3)).toEqual({ sessions: 6, price: 400, unitPrice: 180 });
  });

  it('subir sólo el precio del paquete por encima de sus sesiones sueltas se rechaza', () => {
    expect(() => resolvePackagePricing({ price: 600 }, 180, x3)).toThrow('no puede costar más que sus 3 sesiones sueltas');
  });

  it('bajar las sesiones se revisa con el precio guardado', () => {
    expect(() => resolvePackagePricing({ sessions: 2 }, 180, x3)).toThrow('no puede costar más que sus 2 sesiones sueltas');
  });

  it('siempre vuelve con el precio por sesión que el servicio tiene hoy', () => {
    expect(resolvePackagePricing({}, 200, x3)).toEqual({ sessions: 3, price: 400, unitPrice: 200 });
  });
});

describe('assertPackagesFitUnitPrice: cambiar el precio por sesión del servicio', () => {
  const packages = [
    { label: 'Individual', sessions: 1, price: 180 },
    { label: 'x3', sessions: 3, price: 400 },
    { label: null, sessions: 6, price: 720 },
  ];

  it('subirlo siempre cabe', () => {
    expect(() => assertPackagesFitUnitPrice(250, packages)).not.toThrow();
    expect(() => assertPackagesFitUnitPrice(180, packages)).not.toThrow();
  });

  it('bajarlo se rechaza si algún paquete quedaría más caro que sus sesiones sueltas, y dice cuál', () => {
    expect(() => assertPackagesFitUnitPrice(150, packages)).toThrow(
      'Con S/ 150.00 por sesión, el paquete «Individual» (S/ 180.00) costaría más que una sesión suelta ' +
      '(1 × S/ 150.00 = S/ 150.00). Baje primero el precio de ese paquete',
    );
  });

  it('un paquete sin etiqueta se nombra por sus sesiones', () => {
    expect(() => assertPackagesFitUnitPrice(100, [{ label: null, sessions: 6, price: 720 }]))
      .toThrow('el paquete «x6» (S/ 720.00) costaría más que sus 6 sesiones sueltas');
  });

  it('un servicio sin paquetes acepta cualquier precio', () => {
    expect(() => assertPackagesFitUnitPrice(0, [])).not.toThrow();
  });
});

describe('touchesPricing', () => {
  it('distingue una edición de precios de una que sólo activa o renombra', () => {
    expect(touchesPricing({ price: 10 })).toBe(true);
    expect(touchesPricing({ sessions: 2 })).toBe(true);
    expect(touchesPricing({})).toBe(false);
    // El precio por sesión ya no es del paquete: mandarlo no cuenta.
    expect(touchesPricing({ unitPrice: 5 } as Parameters<typeof touchesPricing>[0])).toBe(false);
  });
});

describe('soldPackageSnapshot', () => {
  it('guarda en el paquete vendido el precio por sesión del catálogo y dice que es de la venta', () => {
    const unitPrice = new Prisma.Decimal('180.00');
    expect(soldPackageSnapshot({ unitPrice })).toEqual({ unitSessionPrice: unitPrice, unitSessionPriceSource: 'sale' });
  });
});
