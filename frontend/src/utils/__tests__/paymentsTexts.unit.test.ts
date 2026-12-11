import { describe, expect, it } from '@jest/globals';
import { rangeText, signedSoles } from '../paymentsTexts';

const format = (value: number) => `S/ ${value.toFixed(2)}`;

describe('paymentsTexts', () => {
  it('pone el signo delante del monto', () => {
    expect(signedSoles(700, format)).toBe('+ S/ 700.00');
    expect(signedSoles(-700, format)).toBe('− S/ 700.00');
  });

  it('escribe el cero sin signo, también cuando llega como -0', () => {
    expect(signedSoles(0, format)).toBe('S/ 0.00');
    expect(signedSoles(-0, format)).toBe('S/ 0.00');
  });

  it('dice el rango que aplicó el servidor', () => {
    expect(rangeText({ dateFrom: '2026-11-10', dateTo: '2026-12-09' })).toBe('Del 10/11/2026 al 09/12/2026');
    expect(rangeText({ dateFrom: '2026-12-09', dateTo: '2026-12-09' })).toBe('Solo el 09/12/2026');
    expect(rangeText({ dateFrom: null, dateTo: null })).toBe('Todo el historial');
  });
});
