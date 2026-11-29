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

/** Parecido entre 0 y 1: qué parte de las palabras del producto aparece en la línea. */
export function similarity(line: string, product: Candidate): number {
  const lineTokens = new Set(tokens(line));
  const productTokens = [...new Set(tokens([product.name, product.brand, product.presentation].filter(Boolean).join(' ')))];
  if (productTokens.length === 0 || lineTokens.size === 0) return 0;
  const shared = productTokens.filter(token => lineTokens.has(token)).length;
  return shared / productTokens.length;
}

const MIN_SIMILARITY = 0.6;

/**
 * El producto que mejor coincide, o undefined si ninguno es claro. El código
 * de barras, si viene, manda. Con un empate entre dos productos no se propone
 * ninguno: es mejor elegir a mano que agregar el equivocado.
 */
export function bestProductMatch<T extends Candidate>(line: ReadLine, products: T[]): T | undefined {
  const code = line.code?.trim();
  if (code) {
    const byCode = products.find(product => product.barcode === code);
    if (byCode) return byCode;
  }
  let best: T | undefined;
  let bestScore = 0;
  let tie = false;
  for (const product of products) {
    const score = similarity(line.description, product);
    if (score > bestScore) { best = product; bestScore = score; tie = false; }
    else if (score === bestScore && score > 0) tie = true;
  }
  return bestScore >= MIN_SIMILARITY && !tie ? best : undefined;
}
