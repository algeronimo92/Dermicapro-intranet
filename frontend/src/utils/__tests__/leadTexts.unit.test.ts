import { describe, expect, it } from '@jest/globals';
import { agoPhrase, countByTier, tierOf, tierRangeText, timeAgoText, treatmentLabel } from '../leadTexts';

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

  const tiers = { vip: 3000, high: 1000, medium: 300 };

  it('clasifica por gasto igual que el backend', () => {
    expect([0, 0.01, 299.99, 300, 1000, 2999.99, 3000].map((v) => tierOf(v, tiers)))
      .toEqual(['none', 'low', 'low', 'medium', 'high', 'high', 'vip']);
  });

  it('cuenta cuántos caen en cada categoría, con los que no gastaron', () => {
    expect(countByTier([5000, 1200, 400, 50], 10, tiers)).toEqual({ vip: 1, high: 1, medium: 1, low: 1, none: 6 });
  });

  it('describe el rango de cada categoría', () => {
    expect(tierRangeText('high', tiers).replace(/\s/g, ' ')).toMatch(/1,000\.00 a S\/ 2,999\.99/);
    expect(tierRangeText('none', tiers)).toBe('No gastó nada');
  });
});
