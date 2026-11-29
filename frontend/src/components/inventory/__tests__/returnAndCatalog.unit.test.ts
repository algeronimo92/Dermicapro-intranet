/* global describe, it, expect */
import { findSimilarProducts, productSimilarity } from '../ProductSimilarity';
import { countMoment, lastCountText, productCountedText } from '../ProductLastCount';
import { formatChangeValue, isSensitiveChange } from '../ProductChangeValue';
import { isLostResponse, lastDaysRange, returnLineError, reviewReturnLines, supplierSuggestions } from '../ReturnRules';

const product = (id: string, name: string, brand: string | null = null, presentation: string | null = null, extra = {}) =>
  ({ id, name, brand, presentation, barcode: null, ...extra });

describe('findSimilarProducts', () => {
  const catalog = [
    product('1', 'Cicalfate+ Crema reparadora', 'Avène', '40 ml'),
    product('2', 'Protector solar FPS 50', 'La Roche-Posay', '50 ml'),
    product('3', 'Guantes de nitrilo', null, 'Talla M', { isActive: false }),
    product('4', 'Crema hidratante', 'CeraVe', '50 ml'),
  ];

  it('encuentra el mismo producto escrito sin tildes ni signos', () => {
    expect(findSimilarProducts({ name: 'cicalfate crema reparadora', brand: 'avene' }, catalog).map(p => p.id)).toEqual(['1']);
  });

  it('reconoce una palabra incompleta', () => {
    expect(findSimilarProducts({ name: 'Cical crema reparadora' }, catalog).map(p => p.id)).toContain('1');
  });

  it('todo lo escrito dentro de un nombre más largo', () => {
    expect(findSimilarProducts({ name: 'Protector solar' }, catalog).map(p => p.id)).toEqual(['2']);
  });

  it('incluye los inactivos (se pueden reactivar en vez de crear otro)', () => {
    expect(findSimilarProducts({ name: 'guantes nitrilo' }, catalog).map(p => p.id)).toEqual(['3']);
  });

  it('una sola palabra común no basta', () => {
    expect(findSimilarProducts({ name: 'Crema' }, catalog)).toEqual([]);
  });

  it('otra marca casi nunca es el mismo producto', () => {
    expect(productSimilarity({ name: 'Crema hidratante', brand: 'Eucerin' }, catalog[3]))
      .toBeLessThan(productSimilarity({ name: 'Crema hidratante', brand: 'CeraVe' }, catalog[3]));
  });

  it('el mismo código de barras siempre es parecido', () => {
    const withCode = [product('9', 'Otra cosa', null, null, { barcode: '7751234' })];
    expect(findSimilarProducts({ name: 'x', barcode: '7751234' }, withCode).map(p => p.id)).toEqual(['9']);
  });

  it('no se compara consigo mismo al editar', () => {
    expect(findSimilarProducts({ name: 'Cicalfate+ Crema reparadora' }, catalog, '1')).toEqual([]);
  });

  it('nombres muy cortos no avisan', () => {
    expect(findSimilarProducts({ name: 'ci' }, catalog)).toEqual([]);
  });
});

describe('último conteo', () => {
  const now = new Date(2026, 10, 27, 15, 0); // viernes 27 nov 2026, 15:00
  const by = { id: 'u', firstName: 'Ana', lastName: 'Ruiz' };

  it('hoy', () => {
    expect(lastCountText({ id: 'c', createdAt: new Date(2026, 10, 27, 8, 10).toISOString(), createdBy: by }, now))
      .toEqual({ text: 'Último conteo: hoy 8:10, por Ana Ruiz', stale: false });
  });

  it('ayer ya no es de hoy', () => {
    expect(lastCountText({ id: 'c', createdAt: new Date(2026, 10, 26, 18, 5).toISOString(), createdBy: by }, now))
      .toEqual({ text: 'Último conteo: ayer 18:05, por Ana Ruiz', stale: true });
  });

  it('más antiguo: «sin conteo desde…»', () => {
    expect(lastCountText({ id: 'c', createdAt: new Date(2026, 10, 23, 9, 0).toISOString(), createdBy: by }, now).text)
      .toBe('Sin conteo desde el lunes 23 nov (por Ana Ruiz)');
  });

  it('de otro año lleva el año', () => {
    expect(countMoment(new Date(2025, 11, 30, 9, 0), now).text).toBe('el martes 30 dic 2025');
  });

  it('sin conteos', () => {
    expect(lastCountText(null, now).stale).toBe(true);
    expect(productCountedText(null, now)).toBe('Aún no se ha contado');
  });

  it('en la ficha', () => {
    expect(productCountedText({ id: 'c', createdAt: new Date(2026, 10, 27, 8, 10).toISOString(), createdBy: by }, now))
      .toBe('Contado por última vez: hoy 8:10, por Ana Ruiz');
  });
});

describe('historial de cambios', () => {
  it.each([
    ['isActive', 'false', 'Inactivo'],
    ['isActive', 'true', 'Activo'],
    ['kind', 'supply', 'Insumo de clínica'],
    ['category', 'serum', 'Sérum'],
    ['minStock', '3', '3 und.'],
    ['name', 'Sérum', 'Sérum'],
    ['brand', null, '—'],
  ])('%s %p se lee «%s»', (field, value, text) => {
    expect(formatChangeValue(field, value)).toBe(text);
  });

  it('el precio va en soles', () => {
    expect(formatChangeValue('salePrice', '95.50')).toMatch(/^S\/ 95[.,]50$/);
  });

  it('resalta desactivar y bajar el mínimo', () => {
    expect(isSensitiveChange('isActive', 'true', 'false')).toBe(true);
    expect(isSensitiveChange('isActive', 'false', 'true')).toBe(false);
    expect(isSensitiveChange('minStock', '3', '0')).toBe(true);
    expect(isSensitiveChange('minStock', '0', '3')).toBe(false);
    expect(isSensitiveChange('name', 'a', 'b')).toBe(false);
  });
});

describe('devoluciones', () => {
  const p = { id: 'p1', name: 'Sérum', brand: 'Avène', presentation: '30 ml', stock: 4 };

  it('valida la cantidad contra el stock', () => {
    expect(returnLineError({ product: p, quantity: '', reason: '' })).toBe('Indica la cantidad');
    expect(returnLineError({ product: p, quantity: '5', reason: '' })).toBe('Solo hay 4 en stock');
    expect(returnLineError({ product: p, quantity: '4', reason: '' })).toBeNull();
  });

  it('la revisión muestra stock → quedará y el motivo de cada producto', () => {
    expect(reviewReturnLines([
      { product: p, quantity: '4', reason: '' },
      { product: { ...p, id: 'p2', stock: 10 }, quantity: '2', reason: 'damaged' },
    ], 'expired')).toEqual([
      expect.objectContaining({ productId: 'p1', stock: 4, quantity: 4, after: 0, reason: 'expired', emptiesStock: true, detail: 'Avène · 30 ml' }),
      expect.objectContaining({ productId: 'p2', stock: 10, quantity: 2, after: 8, reason: 'damaged', emptiesStock: false }),
    ]);
  });

  it('sugiere los proveedores ya usados, sin repetir', () => {
    expect(supplierSuggestions(['Dermo SAC', ' dermo  sac', 'Botica', null, '', 'Botica', 'Botica']))
      .toEqual(['Botica', 'Dermo SAC']);
  });

  it('atajo de los últimos 7 días', () => {
    expect(lastDaysRange(7, new Date(2026, 10, 27))).toEqual({ from: '2026-11-21', to: '2026-11-27' });
    expect(lastDaysRange(1, new Date(2026, 0, 1))).toEqual({ from: '2026-01-01', to: '2026-01-01' });
  });

  it('distingue la respuesta perdida de un rechazo', () => {
    expect(isLostResponse({ isAxiosError: true, code: 'ERR_NETWORK' })).toBe(true);
    expect(isLostResponse({ isAxiosError: true, response: { status: 409 } })).toBe(false);
    expect(isLostResponse(new Error('x'))).toBe(false);
  });
});
