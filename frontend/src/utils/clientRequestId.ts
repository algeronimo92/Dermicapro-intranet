/**
 * Identificador de una operación (compra, conteo, conclusión de un
 * tratamiento...) que se genera al abrir el formulario y viaja en cada intento:
 * si la respuesta no llegó y la persona vuelve a pulsar, el servidor devuelve
 * lo que ya guardó en vez de guardarlo dos veces.
 */
export const newClientRequestId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
