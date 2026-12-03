import { useCallback, useEffect, useRef, useState } from 'react';
import { appointmentsService } from '../services/appointments.service';
import { Appointment } from '../types';
import { apiErrorMessage } from '../utils/apiError';

/** Cada cuánto se vuelve a traer la agenda sola, mientras la pestaña está a la vista. */
const REFRESH_MS = 90_000;
/** Lo máximo que el servidor entrega en una consulta. */
const PAGE_LIMIT = 1000;

interface Options {
  /** Primer y último día en pantalla (YYYY-MM-DD), los dos incluidos. */
  from: string;
  to: string;
  /** `false`: la agenda no está a la vista y no se pide nada. */
  enabled: boolean;
  /** Hay un diálogo abierto sobre una cita: no se actualiza por detrás. */
  paused: boolean;
}

/**
 * Las citas de los días que la agenda tiene en pantalla, con las canceladas (los
 * filtros se aplican en la pantalla, a la vista). Se piden por los días que se
 * ven, no por el mes: antes una semana entre dos meses salía a medias.
 */
export function useCalendarAppointments({ from, to, enabled, paused }: Options) {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  /** Sólo cuenta la respuesta de la última consulta: las anteriores pueden llegar después. */
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = requestRef.current + 1;
    requestRef.current = request;
    setLoading(true);
    try {
      const response = await appointmentsService.getAppointments({
        limit: PAGE_LIMIT,
        dateFrom: from,
        dateTo: to,
        showCancelled: true,
      });
      if (requestRef.current !== request) return;
      setAppointments(response.data);
      setTruncated(response.pagination.total > response.data.length);
      setError(null);
      setLoaded(true);
    } catch (err) {
      if (requestRef.current !== request) return;
      setError(apiErrorMessage(err, 'No se pudo cargar la agenda. Revisa tu conexión y vuelve a intentar.'));
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    // Traer las citas del servidor es justo sincronizar con algo externo.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (enabled) load();
  }, [enabled, load]);

  // Recepción deja la agenda abierta todo el día: se actualiza sola y al volver a la pestaña.
  useEffect(() => {
    if (!enabled || paused) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') load();
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, paused, load]);

  return { appointments, loaded, loading, error, truncated, reload: load };
}
