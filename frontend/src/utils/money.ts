const PEN = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' });

/**
 * Monto en soles («S/ 1,250.00»). La API manda los montos como número o como
 * texto decimal; aquí se aceptan los dos.
 */
export const formatSoles = (amount: number | string | null | undefined): string =>
  PEN.format(Number(amount ?? 0));
