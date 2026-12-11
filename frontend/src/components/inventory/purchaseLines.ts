/**
 * Reglas de Registrar compra que no dependen de la pantalla: líneas leídas de
 * la factura, unidad o empaque, y cantidades desproporcionadas. Sin imports de
 * servicios para poder probarlas solas.
 */

/** De dónde salió el producto de una línea leída. */
export type ReadItemSource =
  | 'alias' // la persona lo eligió para esta misma descripción del mismo proveedor
  | 'match' // el sistema lo propone por parecido
  | 'chosen' // la persona lo eligió aquí
  | 'none';

/** Una línea leída de la factura, mientras la persona decide qué hacer con ella. */
export interface ReadItem {
  key: string;
  description: string;
  /** Cantidad facturada tal como la leyó la IA (puede no ser entera). */
  quantity: number;
  unit: string | null;
  code: string | null;
  unitsPerPackage: number | null;
  /** '' = sin producto elegido. */
  productId: string;
  source: ReadItemSource;
  /** La línea trae números que el producto elegido no tiene. */
  presentationWarning: boolean;
  /** Lo que va a entrar al stock (editable en la línea). */
  quantityText: string;
  /** Con unitsPerPackage: ¿el stock se lleva por empaque o por unidad? null = sin responder. */
  packChoice: 'package' | 'unit' | null;
}

export interface ExtractedLike {
  description: string;
  quantity: number;
  unit: string | null;
  code: string | null;
  unitsPerPackage?: number | null;
}

/** El sistema propuso el producto y la persona todavía no lo confirmó. */
export const isProposed = (item: Pick<ReadItem, 'source' | 'productId'>) =>
  item.productId !== '' && (item.source === 'alias' || item.source === 'match');

/** Hay que preguntar si el stock va por empaque o por unidad (la factura dice cuántas trae cada uno). */
export const asksPackChoice = (item: Pick<ReadItem, 'unitsPerPackage'>) =>
  typeof item.unitsPerPackage === 'number' && item.unitsPerPackage > 1;

/**
 * Unidades sueltas como las imprime la factura electrónica peruana: NIU y
 * C62 son los códigos SUNAT de «unidad». Cualquier otra (CJA, PQT, BOL...)
 * puede traer varias unidades adentro.
 */
const LOOSE_UNITS = new Set(['NIU', 'C62', 'UND', 'UNID', 'UNIDAD', 'UNIDADES', 'UN', 'U', 'PZA', 'PIEZA', 'PZ']);

export const isLooseUnit = (unit: string | null | undefined): boolean => {
  if (!unit || !unit.trim()) return true;
  return LOOSE_UNITS.has(unit.trim().toUpperCase().replace(/\.$/, ''));
};

/** Cantidad inicial de una línea leída: entera tal cual; si no, redondeada (con aviso en pantalla). */
export const initialQuantityText = (quantity: number) =>
  Number.isFinite(quantity) && quantity > 0 ? String(Math.max(1, Math.round(quantity))) : '';

/** Convierte lo leído de la factura en líneas para revisar. */
export function toReadItems(
  items: ExtractedLike[],
  propose: (item: ExtractedLike) => { productId: string; presentationWarning: boolean } | undefined,
  batch: string,
): ReadItem[] {
  return items.map((item, i) => {
    const match = propose(item);
    const unitsPerPackage = typeof item.unitsPerPackage === 'number' && Number.isInteger(item.unitsPerPackage) ? item.unitsPerPackage : null;
    return {
      key: `${batch}-${i}`,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      code: item.code,
      unitsPerPackage,
      productId: match?.productId ?? '',
      source: match ? 'match' : 'none',
      presentationWarning: match?.presentationWarning ?? false,
      // Con empaque no se adivina: la cantidad se llena al elegir «por caja» o «por unidad».
      quantityText: unitsPerPackage && unitsPerPackage > 1 ? '' : initialQuantityText(item.quantity),
      packChoice: null,
    };
  });
}

/** Cantidad que entra al stock según la respuesta «por empaque / por unidad». */
export function quantityForPackChoice(item: Pick<ReadItem, 'quantity' | 'unitsPerPackage'>, choice: 'package' | 'unit'): string {
  const packages = Math.max(1, Math.round(item.quantity));
  return String(choice === 'unit' && item.unitsPerPackage ? packages * item.unitsPerPackage : packages);
}

/** Qué falta para poder agregar la línea a la compra; null si está lista. */
export function readItemProblem(item: ReadItem, maxQuantity: number): string | null {
  if (!item.productId) return 'Elige a qué producto corresponde.';
  if (asksPackChoice(item) && !item.packChoice) return 'Responde si el stock se lleva por unidad o por empaque.';
  const quantity = Number(item.quantityText);
  if (!item.quantityText || !Number.isInteger(quantity) || quantity < 1) return 'Indica cuántas unidades entran al stock.';
  if (quantity > maxQuantity) return `La cantidad no puede pasar de ${maxQuantity.toLocaleString('es-PE')}.`;
  return null;
}

/**
 * Cantidades que conviene confirmar antes de registrar, porque una compra no
 * se corrige después: dejan el stock por encima de 3 veces el stock objetivo
 * (si el producto tiene objetivo) o, sin objetivo, de 10 veces el stock
 * actual; o son muy grandes en sí (un número de más al
 * escribir). Con stock 0 y sin objetivo (la carga inicial) no hay con qué
 * comparar: sólo cuenta el tope absoluto.
 */
export const LARGE_QUANTITY = 1000;

export function isDisproportionate({ stock, quantity, targetStock }: { stock: number; quantity: number; targetStock: number | null }): boolean {
  if (!(quantity > 0)) return false;
  const after = stock + quantity;
  if (quantity >= LARGE_QUANTITY) return true;
  // Con objetivo, decide el objetivo: reponer una caja de 12 a un producto con
  // 1 en stock es lo normal y no debe pedir confirmación.
  if (targetStock !== null && targetStock > 0) return after > 3 * targetStock;
  return stock > 0 && after > 10 * stock;
}

/** Explicación corta de por qué se pide confirmar una cantidad. */
export function disproportionReason({ stock, quantity, targetStock }: { stock: number; quantity: number; targetStock: number | null }): string {
  const after = stock + quantity;
  const hasTarget = targetStock !== null && targetStock > 0;
  if (hasTarget && after > 3 * targetStock) {
    return `Quedarían ${after}: más del triple del stock objetivo (${targetStock}).`;
  }
  if (!hasTarget && stock > 0 && after > 10 * stock) return `Quedarían ${after}: más de 10 veces lo que hay hoy (${stock}).`;
  return `Son ${quantity.toLocaleString('es-PE')} unidades de una vez.`;
}

const INITIAL_LOAD = /^carga inicial\s*(·\s*)?/i;

/** La nota marca la compra como carga inicial del inventario. */
export const isInitialLoadNote = (note: string) => INITIAL_LOAD.test(note.trim());

/** Pone o quita «Carga inicial» al inicio de la nota, sin perder lo demás que se escribió. */
export function toggleInitialLoadNote(note: string, on: boolean): string {
  const rest = note.trim().replace(INITIAL_LOAD, '').trim();
  if (!on) return rest;
  return rest ? `Carga inicial · ${rest}` : 'Carga inicial';
}

/**
 * Comprobantes que respaldan mercadería que entra (igual que en el servidor).
 * Una nota de crédito o débito corrige una factura: no es una compra.
 */
const PURCHASE_DOCUMENT_TYPES = ['Factura', 'Boleta'];
export const isPurchaseDocument = (documentType: string) => PURCHASE_DOCUMENT_TYPES.includes(documentType);

/**
 * Carga inicial sobre un producto que ya tiene stock: la compra SUMA, no
 * reemplaza, y la dueña esperaba lo contrario. El conteo solo puede bajar el
 * stock, así que si en el estante hay más de lo que ya tiene el sistema, lo
 * correcto es registrar solo la diferencia; si hay igual o menos, quitar la
 * línea y corregir con el conteo.
 */
export function initialLoadWarning(stock: number, quantity: number): string | null {
  if (!(stock > 0)) return null;
  if (!(quantity > 0)) return `Ya tiene ${stock} en el sistema: lo que pongas se le sumará.`;
  const start = `Ya tiene ${stock}: quedará en ${stock + quantity}, no en ${quantity}.`;
  return quantity > stock
    ? `${start} Si en total hay ${quantity}, pon solo ${quantity - stock}, lo que falta.`
    : `${start} Si en total hay ${quantity}, quita esta línea y corrígelo con el conteo de hoy.`;
}
