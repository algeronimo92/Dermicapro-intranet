/**
 * ¿Ya existe un producto parecido al que se va a crear?
 *
 * En Registrar compra, no encontrar un producto ofrece crearlo, y un
 * duplicado no tiene arreglo limpio (no se borra ni se fusiona, y vaciar una
 * ficha con un conteo cuenta como consumo). Esto sólo avisa: la persona decide.
 */
import { tokens } from '../../utils/productMatch';
import { normalizeText } from '../../utils/productSearch';

export interface SimilarCandidate {
  id: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  barcode: string | null;
  isActive?: boolean;
}

export interface ProductDraft {
  name: string;
  brand?: string | null;
  presentation?: string | null;
  barcode?: string | null;
}

export const MIN_PRODUCT_SIMILARITY = 0.6;
const MAX_SIMILAR = 3;

const unique = (list: string[]) => [...new Set(list)];

// «cical» y «cicalfate» cuentan como la misma palabra (alguien la escribió
// incompleta), pero no «sol» y «solar»: con menos de 4 letras hay demasiados choques.
const sameWord = (a: string, b: string) =>
  a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

const sameText = (a?: string | null, b?: string | null) => normalizeText(a ?? '') === normalizeText(b ?? '');

/** Parecido entre 0 y 1 del producto que se escribe con uno del catálogo. */
export function productSimilarity(draft: ProductDraft, product: SimilarCandidate): number {
  const code = draft.barcode?.trim();
  if (code && product.barcode === code) return 1;

  const draftWords = unique(tokens(draft.name));
  const productWords = unique(tokens(product.name));
  if (draftWords.length === 0 || productWords.length === 0) return 0;

  let score: number;
  if (sameText(draft.name, product.name)) {
    score = 1;
  } else {
    const shared = draftWords.filter(word => productWords.some(other => sameWord(word, other))).length;
    score = shared / Math.max(draftWords.length, productWords.length);
    // «Protector solar» frente a «Protector solar FPS 50»: todo lo escrito
    // está en el otro nombre, aunque le sobren palabras.
    if (draftWords.length >= 2 && shared === draftWords.length) score = Math.max(score, 0.65);
  }

  const brand = draft.brand?.trim();
  if (brand && product.brand) score = sameText(brand, product.brand) ? Math.min(1, score + 0.2) : score * 0.5;
  // La misma crema en otra presentación es otro producto legítimo: avisa menos.
  const presentation = draft.presentation?.trim();
  if (presentation && product.presentation && !sameText(presentation, product.presentation)) score *= 0.6;
  return score;
}

/** Los más parecidos (hasta 3), del más al menos parecido. */
export function findSimilarProducts<T extends SimilarCandidate>(
  draft: ProductDraft,
  products: readonly T[],
  excludeId?: string,
): T[] {
  if (normalizeText(draft.name).length < 3 && !draft.barcode?.trim()) return [];
  return products
    .filter(product => product.id !== excludeId)
    .map(product => ({ product, score: productSimilarity(draft, product) }))
    .filter(({ score }) => score >= MIN_PRODUCT_SIMILARITY)
    .sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
    .slice(0, MAX_SIMILAR)
    .map(({ product }) => product);
}
