import {
  cartTotalCents,
  centsToInput,
  clampQuantity,
  parseAmountCents,
  paymentBalance,
  sanitizeAmountText,
  settleRowAmount,
  toCents,
} from '../productSaleMath';

describe('productSaleMath', () => {
  it('suma el carrito en céntimos sin errores de decimales', () => {
    expect(cartTotalCents([{ unitPrice: 0.1, quantity: 1 }, { unitPrice: 0.2, quantity: 1 }])).toBe(30);
    expect(cartTotalCents([{ unitPrice: 45.9, quantity: 3 }])).toBe(13770);
    expect(toCents('12.345')).toBe(1235);
  });

  it('lee montos escritos con punto o coma y hasta 2 decimales', () => {
    expect(parseAmountCents('12')).toBe(1200);
    expect(parseAmountCents('12,5')).toBe(1250);
    expect(parseAmountCents('12.')).toBe(1200);
    expect(parseAmountCents('')).toBeNull();
    expect(parseAmountCents('0')).toBeNull();
    expect(parseAmountCents('1.234')).toBeNull();
    expect(parseAmountCents('abc')).toBeNull();
  });

  it('limpia lo que se escribe en un monto', () => {
    expect(sanitizeAmountText('S/ 1,5')).toBe('1.5');
    expect(sanitizeAmountText('10.999')).toBe('10.99');
    expect(sanitizeAmountText('1.2.3')).toBe('1.23');
    expect(centsToInput(1250)).toBe('12.50');
  });

  it('dice cuánto falta, sobra o si cuadra', () => {
    expect(paymentBalance(5000, ['30', '20'])).toMatchObject({ status: 'exact', remainingCents: 0, invalidRows: [] });
    expect(paymentBalance(5000, ['30'])).toMatchObject({ status: 'missing', remainingCents: 2000 });
    expect(paymentBalance(5000, ['60'])).toMatchObject({ status: 'over', remainingCents: -1000 });
    expect(paymentBalance(5000, ['50', ''])).toMatchObject({ status: 'exact', invalidRows: [1] });
    expect(paymentBalance(0, ['']).status).toBe('empty');
  });

  it('«Cobrar todo» completa el pago con lo que falta o quita lo que sobra', () => {
    expect(settleRowAmount(5000, [''], 0)).toBe('50.00');
    expect(settleRowAmount(5000, ['30', ''], 1)).toBe('20.00');
    expect(settleRowAmount(5000, ['30', '40'], 1)).toBe('20.00');
    expect(settleRowAmount(5000, ['60', ''], 1)).toBe('');
  });

  it('la cantidad queda entre 1 y el stock (y el máximo)', () => {
    expect(clampQuantity(5, 3, 999)).toBe(3);
    expect(clampQuantity(0, 3, 999)).toBe(1);
    expect(clampQuantity(2000, 5000, 999)).toBe(999);
    expect(clampQuantity(1, 0, 999)).toBe(0);
  });
});
