/**
 * Búsqueda de productos en las pantallas que filtran en el navegador (compra,
 * devolución, conteo, alertas, líneas leídas de la factura).
 *
 * Sin tildes ni mayúsculas, y cada palabra escrita debe aparecer en el nombre,
 * la marca, la presentación o el código: «crema avene» encuentra
 * «Cicalfate+ Crema reparadora · Avène». Antes se comparaba el texto tal cual
 * y no encontrar empujaba a crear el producto otra vez (duplicado).
 */

interface Searchable {
  name: string;
  brand?: string | null;
  presentation?: string | null;
  barcode?: string | null;
}

/** Minúsculas, sin tildes, sin signos, espacios simples. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Clave de una descripción de factura para recordar a qué producto
 * corresponde. Debe ser idéntica a backend/src/utils/textKey.ts.
 */
export function descriptionKey(text: string): string {
  return normalizeText(text).slice(0, 200);
}

/** ¿El producto coincide con lo escrito? Vacío coincide con todo. */
export function matchesProductQuery(product: Searchable, query: string): boolean {
  const words = normalizeText(query).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  // El código de barras exacto (lector) siempre coincide.
  if (product.barcode && product.barcode === query.trim()) return true;
  const haystack = normalizeText([product.name, product.brand, product.presentation, product.barcode].filter(Boolean).join(' '));
  return words.every(word => haystack.includes(word));
}
