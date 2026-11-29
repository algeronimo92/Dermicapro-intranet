import { describe, expect, it } from '@jest/globals';
import {
  bestProductMatch,
  matchProduct,
  missingNumbers,
  presentationMismatch,
  rankProductMatches,
  similarProducts,
  similarity,
  tokens,
} from '../productMatch';

const product = (id: string, name: string, brand: string | null = null, presentation: string | null = null, barcode: string | null = null) =>
  ({ id, name, brand, presentation, barcode });

const catalog = [
  product('p1', 'Protector solar FPS 50+', 'ISDIN', '50 ml', '7750000000017'),
  product('p2', 'Protector solar color', 'ISDIN', '50 ml'),
  product('p3', 'Gel limpiador', 'CeraVe', '200 ml'),
  product('p4', 'Guantes de nitrilo talla M', null, 'Caja x100'),
];

describe('tokens', () => {
  it('quita tildes, signos y palabras vacías, y separa números de unidades', () => {
    expect(tokens('Sérum de Ácido Hialurónico 30ML')).toEqual(['serum', 'acido', 'hialuronico', '30', 'ml']);
  });
});

describe('bestProductMatch', () => {
  it('el código de barras manda, aunque el nombre no se parezca', () => {
    expect(bestProductMatch({ description: 'ITEM 001', code: '7750000000017' }, catalog)?.id).toBe('p1');
  });

  it('reconoce el producto aunque el proveedor lo escriba a su manera', () => {
    expect(bestProductMatch({ description: 'GEL LIMPIADOR CERAVE X 200ML', code: null }, catalog)?.id).toBe('p3');
    expect(bestProductMatch({ description: 'Guantes nitrilo talla M caja x100 unidades', code: null }, catalog)?.id).toBe('p4');
  });

  it('si nada se parece lo suficiente no propone ninguno', () => {
    expect(bestProductMatch({ description: 'Alcohol en gel 1 L', code: null }, catalog)).toBeUndefined();
  });

  it('entre dos productos igual de parecidos no adivina', () => {
    const twins = [product('a', 'Crema hidratante', 'Eucerin'), product('b', 'Crema hidratante', 'Eucerin')];
    expect(bestProductMatch({ description: 'Crema hidratante Eucerin', code: null }, twins)).toBeUndefined();
  });
});

describe('similarity', () => {
  it('mide qué parte de las palabras del producto aparece en la línea', () => {
    expect(similarity('gel limpiador cerave 200 ml', catalog[2])).toBe(1);
    expect(similarity('otra cosa', catalog[2])).toBe(0);
  });
});

describe('aviso de presentación', () => {
  it('detecta los números de la línea que el producto no tiene', () => {
    expect(missingNumbers('PROTECTOR SOLAR FPS 50 X 200 ML', catalog[0])).toEqual(['200']);
    expect(missingNumbers('Protector solar FPS 50 x 50ml', catalog[0])).toEqual([]);
    // «050» es 50, y un código largo no es un tamaño.
    expect(missingNumbers('PROTECTOR FPS 050 COD 7750000000099', catalog[0])).toEqual([]);
  });

  it('propone el producto pero avisa que revise la presentación', () => {
    const match = matchProduct({ description: 'PROTECTOR SOLAR FPS 50 X 200 ML ISDIN', code: null }, catalog);
    expect(match?.product.id).toBe('p1');
    expect(match?.presentationWarning).toBe(true);
    expect(presentationMismatch('PROTECTOR SOLAR FPS 50 ISDIN 50ML', catalog[0])).toBe(false);
  });

  it('entre variantes gana la que tiene el número leído (FPS 30 frente a FPS 50)', () => {
    const withFps30 = [...catalog, product('p5', 'Protector solar FPS 30', 'ISDIN', '50 ml')];
    const match = matchProduct({ description: 'PROTECTOR SOLAR FPS 30 ISDIN 50ML', code: null }, withFps30);
    expect(match?.product.id).toBe('p5');
    expect(match?.presentationWarning).toBe(false);
  });

  it('si sólo existe la otra variante la propone con aviso, no como coincidencia limpia', () => {
    const match = matchProduct({ description: 'PROTECTOR SOLAR FPS 30 ISDIN 50ML', code: null }, catalog);
    expect(match?.product.id).toBe('p1');
    expect(match?.presentationWarning).toBe(true);
    expect(match!.score).toBeLessThan(1);
  });
});

describe('rankProductMatches', () => {
  it('ordena los candidatos del más al menos parecido y respeta el límite', () => {
    const ranked = rankProductMatches({ description: 'Protector solar ISDIN 50 ml', code: null }, catalog, 2);
    expect(ranked).toHaveLength(2);
    expect(ranked.map(r => r.product.id).sort()).toEqual(['p1', 'p2']);
    expect(ranked[0].score).toBeGreaterThanOrEqual(ranked[1].score);
  });

  it('el código de barras va primero', () => {
    const ranked = rankProductMatches({ description: 'Gel limpiador CeraVe 200 ml', code: '7750000000017' }, catalog);
    expect(ranked[0]).toMatchObject({ byCode: true, product: { id: 'p1' } });
    expect(ranked[1].product.id).toBe('p3');
  });

  it('no devuelve productos sin ninguna palabra en común', () => {
    expect(rankProductMatches({ description: 'Alcohol medicinal', code: null }, catalog)).toEqual([]);
  });
});

describe('similarProducts', () => {
  it('encuentra parecidos con plurales, tildes o palabras sueltas antes de crear uno nuevo', () => {
    expect(similarProducts('protectores solares', catalog).map(p => p.id).sort()).toEqual(['p1', 'p2']);
    expect(similarProducts('limpiador', catalog).map(p => p.id)).toEqual(['p3']);
    expect(similarProducts('guante nitrilo', catalog).map(p => p.id)).toEqual(['p4']);
  });

  it('no inventa parecidos', () => {
    expect(similarProducts('jeringa 5 ml', catalog)).toEqual([]);
    expect(similarProducts('', catalog)).toEqual([]);
  });
});
