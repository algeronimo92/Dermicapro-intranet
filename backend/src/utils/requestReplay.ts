/**
 * Reintentos de un mismo formulario (compra, devolución, conteo).
 *
 * La pantalla manda un identificador (clientRequestId) en cada intento: si la
 * respuesta se perdió y la persona vuelve a pulsar, el servidor devuelve el
 * registro que ya existe en vez de duplicarlo. Pero un reintento sólo es
 * reintento si trae lo mismo. Si entre medio la persona cambió productos o
 * cantidades (o retomó el borrador otro día y agregó algo), devolver el
 * registro viejo como «registrado» haría que lo agregado nunca llegue al
 * stock sin que nadie lo note. Por eso se compara y, si difiere, se responde
 * 409 diciendo qué pasó.
 */

/** Una línea comparable: el producto y lo que importa para el stock. */
export type ReplayLine = { productId: string; value: string };

/** ¿Las líneas guardadas y las del reintento son las mismas (sin importar el orden)? */
export function sameLines(stored: readonly ReplayLine[], incoming: readonly ReplayLine[]): boolean {
  if (stored.length !== incoming.length) return false;
  const byProduct = new Map(stored.map(line => [line.productId, line.value]));
  return incoming.every(line => byProduct.get(line.productId) === line.value);
}

export interface ReplayMismatchBody {
  error: string;
  existingId: string;
  replayMismatch: true;
}

/** Respuesta 409 cuando el «reintento» trae otra cosa que lo ya registrado. */
export const replayMismatch = (what: 'compra' | 'devolución' | 'conteo', existingId: string): ReplayMismatchBody => ({
  error: what === 'conteo'
    ? 'Este conteo ya se había registrado con otras cantidades. Lo que cambiaste después no se guardó: revisa el conteo registrado.'
    : `Esta ${what} ya se había registrado con otros productos o cantidades. Lo que cambiaste después no se guardó: revisa la ${what} registrada y, si falta algo, regístralo como una ${what} nueva.`,
  existingId,
  replayMismatch: true,
});
