import { bestProductMatch, similarity, tokens } from '../productMatch';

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
