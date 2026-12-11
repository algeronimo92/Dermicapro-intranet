/**
 * Clave comparable de un texto libre (descripción de una línea de factura,
 * búsqueda): minúsculas, sin tildes, sin signos, espacios simples. La misma
 * regla existe en el frontend (utils/productSearch.ts → descriptionKey): si
 * cambia aquí, cambia allá, o los alias aprendidos dejan de coincidir.
 */
export function descriptionKey(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 200);
}
