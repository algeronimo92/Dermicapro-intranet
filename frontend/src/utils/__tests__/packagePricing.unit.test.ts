import { commissionLabel, commissionTableLabels, packageName, packagePriceError, packageSavings, savingsSummary } from '../packagePricing';

describe('packageSavings', () => {
  it('x3 de S/ 400 con sesión suelta a S/ 180: ahorro de S/ 140', () => {
    expect(packageSavings(3, 400, 180)).toEqual({ looseTotal: 540, savings: 140 });
  });

  it('un paquete de 1 sesión se compara con la sesión suelta del servicio', () => {
    expect(packageSavings(1, 180, 180)).toEqual({ looseTotal: 180, savings: 0 });
    expect(packageSavings(1, 150, 180)).toEqual({ looseTotal: 180, savings: 30 });
  });

  it('sin datos completos no calcula', () => {
    expect(packageSavings(3, NaN, 180)).toBeNull();
    expect(packageSavings(3, 400, NaN)).toBeNull();
    expect(packageSavings(NaN, 400, 180)).toBeNull();
    expect(packageSavings(0, 400, 180)).toBeNull();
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
    expect(savingsSummary(1, 180, 180)).toBe('1 sesión suelta S/ 180.00 · paquete S/ 180.00 · sin descuento');
  });

  it('no muestra nada si el paquete costaría más que sus sesiones (eso es un error)', () => {
    expect(savingsSummary(3, 400, 100)).toBeNull();
  });
});

describe('packagePriceError', () => {
  it('sin precio por sesión en el servicio no se guarda ningún paquete', () => {
    expect(packagePriceError(3, 400, null)).toContain('El servicio todavía no tiene precio por sesión');
    expect(packagePriceError(1, 180, undefined)).toContain('El servicio todavía no tiene precio por sesión');
  });

  it('explica con soles por qué el paquete no puede costar más que sus sesiones', () => {
    expect(packagePriceError(3, 400, 100)).toBe(
      'El paquete (S/ 400.00) no puede costar más que sus 3 sesiones sueltas (3 × S/ 100.00 = S/ 300.00). ' +
      'Baje el precio del paquete o suba el precio por sesión en el servicio',
    );
  });

  it('el paquete de 1 sesión tampoco puede costar más que la sesión suelta', () => {
    expect(packagePriceError(1, 200, 180)).toBe(
      'El paquete (S/ 200.00) no puede costar más que una sesión suelta (1 × S/ 180.00 = S/ 180.00). ' +
      'Baje el precio del paquete o suba el precio por sesión en el servicio',
    );
    expect(packagePriceError(1, 150, 180)).toBeNull();
  });

  it('acepta un precio que cabe en sus sesiones sueltas', () => {
    expect(packagePriceError(3, 400, 180)).toBeNull();
    expect(packagePriceError(3, 540, 180)).toBeNull();
    expect(packagePriceError(3, 0, 0)).toBeNull();
  });
});

describe('commissionTableLabels', () => {
  it('cada cuadro con su valor: vendedores, cabina por cambio y cabina por venta', () => {
    expect(commissionTableLabels({
      commissionType: 'percentage', commissionRate: 0.1,
      cabinChangeCommissionType: 'fixed', cabinChangeCommissionFixedAmount: 30,
      cabinSaleCommissionType: 'fixed', cabinSaleCommissionFixedAmount: '50',
    })).toEqual({ sales: '10%', cabinChange: 'S/ 30.00', cabinSale: 'S/ 50.00' });
  });

  it('un paquete sin cuadros de cabina no paga en cabina', () => {
    expect(commissionTableLabels({ commissionType: 'fixed', commissionFixedAmount: 18 }))
      .toEqual({ sales: 'S/ 18.00', cabinChange: 'Sin comisión', cabinSale: 'Sin comisión' });
  });
});

describe('commissionLabel', () => {
  it('porcentaje sin ceros de relleno', () => {
    expect(commissionLabel({ commissionType: 'percentage', commissionRate: 0.1 })).toBe('10%');
    expect(commissionLabel({ commissionType: 'percentage', commissionRate: '0.0750' })).toBe('7.5%');
  });

  it('monto fijo en soles', () => {
    expect(commissionLabel({ commissionType: 'fixed', commissionFixedAmount: 18 })).toBe('S/ 18.00');
  });

  it('0 o sin definir es «Sin comisión»', () => {
    expect(commissionLabel({ commissionType: 'percentage', commissionRate: 0 })).toBe('Sin comisión');
    expect(commissionLabel({ commissionType: 'fixed', commissionFixedAmount: 0 })).toBe('Sin comisión');
    expect(commissionLabel({ commissionType: null })).toBe('Sin comisión');
  });
});

describe('packageName', () => {
  it('usa la etiqueta si la tiene', () => {
    expect(packageName({ label: 'Promo verano', sessions: 3 })).toBe('Promo verano');
  });

  it('sin etiqueta: «Individual» el de 1 sesión y «xN» los demás', () => {
    expect(packageName({ label: null, sessions: 1 })).toBe('Individual');
    expect(packageName({ label: '', sessions: 4 })).toBe('x4');
  });
});
