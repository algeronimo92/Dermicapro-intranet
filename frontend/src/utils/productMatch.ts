/**
 * A qué producto del catálogo se parece una línea leída de una factura.
 *
 * El proveedor escribe los nombres a su manera ("PROT SOLAR FPS50 X 50ML"), así
 * que esto sólo propone: la persona confirma o cambia el producto antes de
 * agregarlo a la compra.
 */

interface Candidate {
  id: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  barcode: string | null;
}

interface ReadLine {
  description: string;
  code: string | null;
}

const STOP_WORDS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'para', 'por', 'en', 'x', 'und', 'un', 'una', 'y']);

/** Palabras comparables: sin tildes ni signos, y con "50ml" separado en "50" y "ml". */
export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter(token => token && !STOP_WORDS.has(token));
}

const productText = (product: Candidate) => [product.name, product.brand, product.presentation].filter(Boolean).join(' ');

/** Parecido entre 0 y 1: qué parte de las palabras del producto aparece en la línea. */
export function similarity(line: string, product: Candidate): number {
  const lineTokens = new Set(tokens(line));
  const productTokens = [...new Set(tokens(productText(product)))];
  if (productTokens.length === 0 || lineTokens.size === 0) return 0;
  const shared = productTokens.filter(token => lineTokens.has(token)).length;
  return shared / productTokens.length;
}

// Un número de 6 cifras o más es un código (de barras, de lote, del
// proveedor), no un tamaño: no sirve para comparar presentaciones.
const isSizeNumber = (token: string) => /^\d{1,5}$/.test(token);

/**
 * Números de la línea que el producto no tiene: «FPS 50 X 200 ML» frente a
 * «FPS 50 · 50 ml» deja «200». Es la señal de otra presentación o variante
 * (otro tamaño, otro FPS) que quizá todavía no está en el catálogo.
 */
export function missingNumbers(line: string, product: Candidate): string[] {
  // «050» y «50» son el mismo número.
  const numbersOf = (text: string) => new Set(tokens(text).filter(isSizeNumber).map(n => String(Number(n))));
  const productNumbers = numbersOf(productText(product));
  return [...numbersOf(line)].filter(n => !productNumbers.has(n));
}

/** ¿La línea trae números que el producto no tiene? Hay que mirar la presentación. */
export const presentationMismatch = (line: string, product: Candidate): boolean => missingNumbers(line, product).length > 0;

// Cada número de la línea que el producto no tiene baja el puntaje: así entre
// «FPS 30» y «FPS 50» gana el que tiene el número leído, aunque las demás
// palabras coincidan igual.
const NUMBER_PENALTY = 0.25;
const MIN_SIMILARITY = 0.6;

export interface ProductMatch<T> {
  product: T;
  /** 0..1, ya con la penalización por números que no cuadran. */
  score: number;
  /** El código de la línea es el código de barras del producto. */
  byCode: boolean;
  /** La línea trae números (tamaño, FPS...) que el producto no tiene: «Revisa la presentación». */
  presentationWarning: boolean;
}

/** Los productos más parecidos a la línea, del mejor al peor (sólo los que se parecen algo). */
export function rankProductMatches<T extends Candidate>(line: ReadLine, products: T[], limit = 3): ProductMatch<T>[] {
  const code = line.code?.trim();
  const ranked: ProductMatch<T>[] = [];
  for (const product of products) {
    if (code && product.barcode === code) {
      ranked.push({ product, score: 1, byCode: true, presentationWarning: false });
      continue;
    }
    const base = similarity(line.description, product);
    if (base === 0) continue;
    const missing = missingNumbers(line.description, product).length;
    const score = Math.max(0, base - NUMBER_PENALTY * missing);
    if (score > 0) ranked.push({ product, score, byCode: false, presentationWarning: missing > 0 });
  }
  return ranked
    .sort((a, b) => Number(b.byCode) - Number(a.byCode) || b.score - a.score)
    .slice(0, limit);
}

/**
 * El producto que mejor coincide (con su aviso de presentación), o undefined
 * si ninguno es claro. El código de barras, si viene, manda. Con un empate
 * entre dos productos no se propone ninguno: es mejor elegir a mano que
 * agregar el equivocado.
 */
export function matchProduct<T extends Candidate>(line: ReadLine, products: T[]): ProductMatch<T> | undefined {
  const [best, second] = rankProductMatches(line, products, 2);
  if (!best) return undefined;
  if (best.byCode) return best;
  if (best.score < MIN_SIMILARITY) return undefined;
  if (second && !second.byCode && second.score === best.score) return undefined;
  return best;
}

export function bestProductMatch<T extends Candidate>(line: ReadLine, products: T[]): T | undefined {
  return matchProduct(line, products)?.product;
}

/**
 * Productos parecidos a lo que se va a crear como nuevo («¿Es alguno de
 * estos?»). Más permisivo que la búsqueda: basta con que cada palabra escrita
 * empiece igual que alguna del producto («protectores» ~ «protector»), para
 * atrapar plurales y faltas de tipeo antes de crear un duplicado.
 */
export function similarProducts<T extends Candidate>(text: string, products: T[], limit = 5): T[] {
  const words = [...new Set(tokens(text))].filter(word => word.length >= 3 || /^\d+$/.test(word));
  if (words.length === 0) return [];
  const isNumber = (word: string) => /^\d+$/.test(word);
  const stem = (word: string) => word.slice(0, Math.max(3, word.length - 2));
  // Los números deben ser iguales («5» no se parece a «50»).
  const sameWord = (word: string, p: string) => (isNumber(word) ? p === word : p.startsWith(stem(word)) || stem(p) === stem(word));
  const scored: { product: T; score: number }[] = [];
  for (const product of products) {
    const productWords = tokens([productText(product), product.barcode].filter(Boolean).join(' '));
    const hit = (word: string) => productWords.some(p => sameWord(word, p));
    const hits = words.filter(hit).length;
    const score = hits / words.length;
    // Tiene que coincidir al menos una palabra (no sólo un número) y, si se
    // escribieron varias, la mitad.
    if (words.some(word => !isNumber(word) && hit(word)) && (words.length === 1 || score >= 0.5)) scored.push({ product, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(s => s.product);
}
