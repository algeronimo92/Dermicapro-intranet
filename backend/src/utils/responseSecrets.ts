/**
 * Columnas que nunca deben salir en una respuesta del API: hashes de
 * contraseñas, PIN y tokens. Muchas respuestas incluyen la fila entera de un
 * paciente o un empleado (`patient: true`, `include: { user: true }`) y el hash
 * acababa viajando al navegador. Se quitan aquí, al serializar, para que
 * ninguna consulta nueva pueda volver a filtrarlos.
 */
export const SECRET_RESPONSE_KEYS: ReadonlySet<string> = new Set(['passwordHash', 'pinHash', 'tokenHash']);

/** `replacer` de JSON.stringify (Express: `app.set('json replacer', ...)`). */
export const stripSecrets = (key: string, value: unknown): unknown =>
  SECRET_RESPONSE_KEYS.has(key) ? undefined : value;
