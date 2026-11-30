import { packageSavings, savingsSummary, unitPriceError } from '../packagePricing';

describe('packageSavings', () => {
  it('x3 de S/ 400 con sesión suelta a S/ 180: ahorro de S/ 140', () => {
    expect(packageSavings(3, 400, 180)).toEqual({ looseTotal: 540, savings: 140 });
  });

  it('un paquete de 1 sesión no tiene ahorro que mostrar', () => {
    expect(packageSavings(1, 180, 180)).toBeNull();
  });

  it('sin datos completos no calcula', () => {
    expect(packageSavings(3, NaN, 180)).toBeNull();
    expect(packageSavings(3, 400, NaN)).toBeNull();
    expect(packageSavings(NaN, 400, 180)).toBeNull();
  });

  it('calcula en céntimos (33.34 × 3 = 100.02)', () => {
    expect(packageSavings(3, 100, 33.34)).toEqual({ looseTotal: 100.02, savings: 0.02 });
  });
});

describe('savingsSummary', () => {
  it('muestra sesiones sueltas, paquete y ahorro', () => {
    expect(savingsSummary(3, 400, 180)).toBe('3 sesiones sueltas S/ 540.00 · paquete S/ 400.00 · ahorro S/ 140.00');
  });

  it('dice «sin descuento» cuando el paquete cuesta lo mismo que sus sesiones', () => {
    expect(savingsSummary(3, 540, 180)).toBe('3 sesiones sueltas S/ 540.00 · paquete S/ 540.00 · sin descuento');
  });

  it('no muestra nada si el paquete costaría más que sus sesiones (eso es un error)', () => {
    expect(savingsSummary(3, 400, 100)).toBeNull();
  });
});

describe('unitPriceError', () => {
  it('en un paquete de 1 sesión no se pide', () => {
    expect(unitPriceError(1, 180, NaN)).toBeNull();
  });

  it('en un paquete de varias sesiones es obligatorio', () => {
    expect(unitPriceError(3, 400, NaN)).toBe('Indique el precio por sesión sin descuento');
    expect(unitPriceError(3, 400, -1)).toBe('Indique el precio por sesión sin descuento');
  });

  it('explica con soles por qué el paquete no puede costar más que sus sesiones', () => {
    expect(unitPriceError(3, 400, 100)).toBe(
      'El paquete (S/ 400.00) no puede costar más que sus 3 sesiones sueltas (3 × S/ 100.00 = S/ 300.00). ' +
      'Suba el precio por sesión o baje el precio del paquete',
    );
  });

  it('acepta un precio por sesión válido', () => {
    expect(unitPriceError(3, 400, 180)).toBeNull();
    expect(unitPriceError(3, 0, 0)).toBeNull();
  });
});
