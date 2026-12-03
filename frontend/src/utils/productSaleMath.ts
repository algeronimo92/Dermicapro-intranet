/**
 * Cuentas de la pantalla «Nueva venta», en céntimos enteros para que los pagos
 * cuadren exacto con el total (con decimales, 0.1 + 0.2 no da 0.3). El
 * servidor vuelve a calcular todo al registrar: esto sólo guía a la persona.
 */
import { formatSoles } from './money';

export const toCents = (soles: number | string): number => Math.round(Number(soles) * 100);

export const formatCents = (cents: number): string => formatSoles(cents / 100);

/** Monto para un campo de texto: «12.50». */
export const centsToInput = (cents: number): string => (cents / 100).toFixed(2);

/**
 * Lo que la persona va escribiendo en un monto: sólo dígitos y un separador
 * (punto o coma, se guarda como punto) con hasta 2 decimales.
 */
export function sanitizeAmountText(text: string): string {
  const cleaned = text.replace(',', '.').replace(/[^\d.]/g, '');
  const [whole, ...rest] = cleaned.split('.');
  if (rest.length === 0) return whole.slice(0, 8);
  return `${whole.slice(0, 8)}.${rest.join('').slice(0, 2)}`;
}

/** Céntimos de un monto escrito; null si está vacío, no es un número o no es mayor que 0. */
export function parseAmountCents(text: string): number | null {
  const value = text.trim().replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(value)) return null;
  const cents = toCents(value);
  return cents > 0 ? cents : null;
}

export interface CartLineLike {
  unitPrice: number;
  quantity: number;
}

export const lineTotalCents = (line: CartLineLike): number => toCents(line.unitPrice) * line.quantity;

export const cartTotalCents = (lines: CartLineLike[]): number =>
  lines.reduce((sum, line) => sum + lineTotalCents(line), 0);

/** Cantidad válida de una línea: entero entre 1 y lo que hay en stock (y el máximo por línea). */
export function clampQuantity(quantity: number, stock: number, max: number): number {
  const limit = Math.min(stock, max);
  if (!Number.isFinite(quantity) || limit < 1) return 0;
  return Math.min(Math.max(1, Math.floor(quantity)), limit);
}

export type PaymentBalanceStatus = 'empty' | 'missing' | 'over' | 'exact';

export interface PaymentBalance {
  paidCents: number;
  /** Lo que falta (positivo) o sobra (negativo) para llegar al total. */
  remainingCents: number;
  status: PaymentBalanceStatus;
  /** Índices de los pagos con un monto vacío o no válido. */
  invalidRows: number[];
}

/** ¿Cuánto falta o sobra con los montos escritos? */
export function paymentBalance(totalCents: number, amounts: string[]): PaymentBalance {
  const invalidRows: number[] = [];
  let paidCents = 0;
  amounts.forEach((text, index) => {
    const cents = parseAmountCents(text);
    if (cents === null) invalidRows.push(index);
    else paidCents += cents;
  });
  const remainingCents = totalCents - paidCents;
  const status: PaymentBalanceStatus = totalCents <= 0
    ? 'empty'
    : remainingCents > 0 ? 'missing' : remainingCents < 0 ? 'over' : 'exact';
  return { paidCents, remainingCents, status, invalidRows };
}

/**
 * «Cobrar todo» en un pago: le suma lo que falta (o le resta lo que sobra) para
 * que el total cuadre. Devuelve el texto del monto, o '' si quedaría en 0 o menos.
 */
export function settleRowAmount(totalCents: number, amounts: string[], index: number): string {
  const others = amounts.reduce((sum, text, i) => (i === index ? sum : sum + (parseAmountCents(text) ?? 0)), 0);
  const cents = totalCents - others;
  return cents > 0 ? centsToInput(cents) : '';
}
