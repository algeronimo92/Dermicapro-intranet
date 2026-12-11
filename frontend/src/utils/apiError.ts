import axios from 'axios';

/**
 * Mensaje de error de la API o un texto por defecto. La API responde el motivo
 * en `error`; algunas rutas antiguas lo mandan en `message`.
 */
export const apiErrorMessage = (err: unknown, fallback: string): string => {
  if (!axios.isAxiosError(err)) return fallback;
  const data = err.response?.data;
  if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  if (typeof data?.message === 'string' && data.message.trim()) return data.message;
  return fallback;
};
