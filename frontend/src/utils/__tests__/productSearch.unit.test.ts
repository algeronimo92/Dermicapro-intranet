import { descriptionKey, matchesProductQuery, normalizeText } from '../productSearch';

const crema = { name: 'Cicalfate+ Crema reparadora', brand: 'Avène', presentation: '40 ml', barcode: '3282770204681' };

describe('matchesProductQuery', () => {
  it('ignora tildes y mayúsculas', () => {
    expect(matchesProductQuery(crema, 'avene')).toBe(true);
    expect(matchesProductQuery(crema, 'CICALFATE')).toBe(true);
  });

  it('cada palabra puede estar en un campo distinto', () => {
    expect(matchesProductQuery(crema, 'crema avene')).toBe(true);
    expect(matchesProductQuery(crema, 'crema 40 ml')).toBe(true);
    expect(matchesProductQuery(crema, 'crema vichy')).toBe(false);
  });

  it('el código de barras exacto coincide', () => {
    expect(matchesProductQuery(crema, '3282770204681')).toBe(true);
  });

  it('vacío coincide con todo', () => {
    expect(matchesProductQuery(crema, '   ')).toBe(true);
  });
});

describe('descriptionKey', () => {
  it('normaliza igual que el servidor', () => {
    expect(descriptionKey('  PROT. SOLAR  FPS50+ (50ML) ')).toBe('prot solar fps50 50ml');
    expect(normalizeText('Sérum Ácido')).toBe('serum acido');
  });
});
