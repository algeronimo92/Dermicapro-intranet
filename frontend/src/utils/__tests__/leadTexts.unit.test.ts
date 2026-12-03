import { describe, expect, it } from '@jest/globals';
import { agoPhrase, timeAgoText, treatmentLabel } from '../leadTexts';

describe('leadTexts', () => {
  it('dice hace cuánto con las mismas palabras que el Excel y el PDF', () => {
    expect([0, 1, 12, 45, 400, 730].map(timeAgoText)).toEqual(['Hoy', '1 día', '12 días', '1 mes', '1 año y 1 mes', '2 años']);
    expect(timeAgoText(null)).toBe('');
    expect(agoPhrase(0)).toBe('hoy');
    expect(agoPhrase(60)).toBe('hace 2 meses');
  });

  it('nombra el tratamiento con su paquete si tiene', () => {
    expect(treatmentLabel({ serviceName: 'HIFU facial', packageLabel: 'x6' })).toBe('HIFU facial x6');
    expect(treatmentLabel({ serviceName: 'Láser', packageLabel: null })).toBe('Láser');
  });
});
