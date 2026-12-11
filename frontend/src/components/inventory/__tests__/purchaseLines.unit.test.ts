import { describe, expect, it } from '@jest/globals';
import {
  asksPackChoice,
  disproportionReason,
  initialLoadWarning,
  initialQuantityText,
  isDisproportionate,
  isInitialLoadNote,
  isLooseUnit,
  isProposed,
  quantityForPackChoice,
  readItemProblem,
  toReadItems,
  toggleInitialLoadNote,
  type ReadItem,
} from '../purchaseLines';

const item = (patch: Partial<ReadItem> = {}): ReadItem => ({
  key: 'k', description: 'GUANTES NITRILO M', quantity: 2, unit: 'CJA', code: null, unitsPerPackage: null,
  productId: 'p1', source: 'chosen', presentationWarning: false, quantityText: '2', packChoice: null, ...patch,
});

describe('toReadItems', () => {
  it('propone el producto, marca el origen y no llena la cantidad cuando hay empaque', () => {
    const items = toReadItems([
      { description: 'GEL X 200ML', quantity: 3, unit: 'NIU', code: null, unitsPerPackage: null },
      { description: 'GUANTES CJA X 100', quantity: 2, unit: 'CJA', code: null, unitsPerPackage: 100 },
      { description: 'ALGO RARO', quantity: 1.5, unit: null, code: null },
    ], line => (line.description.startsWith('GEL') ? { productId: 'p3', presentationWarning: true } : undefined), 'b1');

    expect(items[0]).toMatchObject({ key: 'b1-0', productId: 'p3', source: 'match', presentationWarning: true, quantityText: '3' });
    expect(items[1]).toMatchObject({ productId: '', source: 'none', unitsPerPackage: 100, quantityText: '', packChoice: null });
    expect(items[2]).toMatchObject({ quantityText: '2', unitsPerPackage: null });
  });
});

describe('unidad o empaque', () => {
  it('reconoce las unidades sueltas de la factura electrónica (NIU, C62, UND)', () => {
    for (const unit of ['NIU', 'c62', 'UND', 'Unidad', 'und.', null, '']) expect(isLooseUnit(unit)).toBe(true);
    for (const unit of ['CJA', 'PQT', 'BOL', 'CAJA']) expect(isLooseUnit(unit)).toBe(false);
  });

  it('pregunta sólo si la factura dice cuántas trae cada empaque', () => {
    expect(asksPackChoice({ unitsPerPackage: 100 })).toBe(true);
    expect(asksPackChoice({ unitsPerPackage: 1 })).toBe(false);
    expect(asksPackChoice({ unitsPerPackage: null })).toBe(false);
  });

  it('nunca multiplica solo: la cantidad sale de lo que la persona responde', () => {
    expect(quantityForPackChoice({ quantity: 2, unitsPerPackage: 100 }, 'package')).toBe('2');
    expect(quantityForPackChoice({ quantity: 2, unitsPerPackage: 100 }, 'unit')).toBe('200');
  });

  it('no deja agregar sin responder la pregunta', () => {
    expect(readItemProblem(item({ unitsPerPackage: 100, quantityText: '' }), 100_000)).toMatch(/por unidad o por empaque/);
    expect(readItemProblem(item({ unitsPerPackage: 100, packChoice: 'unit', quantityText: '200' }), 100_000)).toBeNull();
  });
});

describe('readItemProblem', () => {
  it('pide producto y una cantidad entera dentro del tope', () => {
    expect(readItemProblem(item({ productId: '' }), 100)).toMatch(/producto/);
    expect(readItemProblem(item({ quantityText: '' }), 100)).toMatch(/cuántas/);
    expect(readItemProblem(item({ quantityText: '0' }), 100)).toMatch(/cuántas/);
    expect(readItemProblem(item({ quantityText: '101' }), 100)).toMatch(/no puede pasar/);
    expect(readItemProblem(item(), 100)).toBeNull();
  });
});

describe('isProposed', () => {
  it('lo que propuso el sistema (o se aprendió del proveedor) pide confirmación; lo elegido no', () => {
    expect(isProposed({ source: 'match', productId: 'p1' })).toBe(true);
    expect(isProposed({ source: 'alias', productId: 'p1' })).toBe(true);
    expect(isProposed({ source: 'chosen', productId: 'p1' })).toBe(false);
    expect(isProposed({ source: 'match', productId: '' })).toBe(false);
  });
});

describe('initialQuantityText', () => {
  it('redondea lo que no es entero y deja vacío lo que no sirve', () => {
    expect(initialQuantityText(3)).toBe('3');
    expect(initialQuantityText(2.4)).toBe('2');
    expect(initialQuantityText(0.2)).toBe('1');
    expect(initialQuantityText(0)).toBe('');
    expect(initialQuantityText(Number.NaN)).toBe('');
  });
});

describe('isDisproportionate', () => {
  it('marca lo que deja el stock en más del triple del objetivo', () => {
    expect(isDisproportionate({ stock: 5, quantity: 26, targetStock: 10 })).toBe(true);
    expect(isDisproportionate({ stock: 5, quantity: 25, targetStock: 10 })).toBe(false);
  });

  it('marca lo que deja el stock en más de 10 veces el actual', () => {
    expect(isDisproportionate({ stock: 2, quantity: 19, targetStock: null })).toBe(true);
    expect(isDisproportionate({ stock: 2, quantity: 18, targetStock: null })).toBe(false);
  });

  it('con objetivo decide el objetivo: reponer una caja a un producto casi agotado es normal', () => {
    expect(isDisproportionate({ stock: 1, quantity: 12, targetStock: 20 })).toBe(false);
    expect(isDisproportionate({ stock: 1, quantity: 1200, targetStock: 2000 })).toBe(true);
    expect(disproportionReason({ stock: 1, quantity: 1200, targetStock: 2000 })).toContain('unidades de una vez');
  });

  it('en la carga inicial (stock 0, sin objetivo) sólo marca cantidades enormes', () => {
    expect(isDisproportionate({ stock: 0, quantity: 300, targetStock: null })).toBe(false);
    expect(isDisproportionate({ stock: 0, quantity: 1000, targetStock: null })).toBe(true);
  });

  it('explica por qué', () => {
    expect(disproportionReason({ stock: 5, quantity: 26, targetStock: 10 })).toContain('triple');
    expect(disproportionReason({ stock: 2, quantity: 19, targetStock: null })).toContain('10 veces');
    expect(disproportionReason({ stock: 0, quantity: 1000, targetStock: null })).toContain('unidades de una vez');
  });
});

describe('carga inicial', () => {
  it('pone y quita la marca sin perder la nota', () => {
    expect(toggleInitialLoadNote('', true)).toBe('Carga inicial');
    expect(toggleInitialLoadNote('estante 2', true)).toBe('Carga inicial · estante 2');
    expect(toggleInitialLoadNote('Carga inicial · estante 2', false)).toBe('estante 2');
    expect(toggleInitialLoadNote('Carga inicial', true)).toBe('Carga inicial');
    expect(isInitialLoadNote('carga inicial · estante 2')).toBe(true);
    expect(isInitialLoadNote('pedido semanal')).toBe(false);
  });
});

describe('initialLoadWarning', () => {
  it('no avisa en productos que están en 0 (el uso previsto de la carga inicial)', () => {
    expect(initialLoadWarning(0, 8)).toBeNull();
  });

  it('si en el estante hay más de lo que ya tiene, dice cuánto registrar: la diferencia', () => {
    expect(initialLoadWarning(5, 8)).toBe('Ya tiene 5: quedará en 13, no en 8. Si en total hay 8, pon solo 3, lo que falta.');
  });

  it('si hay igual o menos, manda a quitar la línea y corregir con el conteo (el conteo solo baja)', () => {
    expect(initialLoadWarning(5, 3)).toBe('Ya tiene 5: quedará en 8, no en 3. Si en total hay 3, quita esta línea y corrígelo con el conteo de hoy.');
    expect(initialLoadWarning(5, 5)).toMatch(/quita esta línea/);
  });

  it('sin cantidad escrita, solo recuerda que se suma', () => {
    expect(initialLoadWarning(5, 0)).toBe('Ya tiene 5 en el sistema: lo que pongas se le sumará.');
  });
});
