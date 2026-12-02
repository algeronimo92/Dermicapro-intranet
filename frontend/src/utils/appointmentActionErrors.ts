import axios from 'axios';
import { apiErrorMessage } from './apiError';

/**
 * Qué decir cuando no se pudo marcar, reagendar o cancelar una cita desde otra
 * pantalla. Los rechazos que se conocen del servidor se dicen en palabras de
 * quien atiende; cualquier otro se muestra tal como lo mandó el servidor.
 */
export interface AppointmentActionError {
  text: string;
  /** La cita ya no está como se veía: conviene cerrar y volver a cargar la lista. */
  stale: boolean;
}

const STALE_TEXT = 'Esta cita ya fue cambiada por otra persona. Cierra y revisa cómo quedó.';
const NETWORK_TEXT = 'No se pudo guardar. Revisa tu conexión y vuelve a intentar.';

/** Rechazos del servidor que significan «la cita ya no está en el estado que se veía». */
const STALE_PATTERNS = [
  /está en atención/i,
  /ya fue atendida/i,
  /está cancelada/i,
  /sólo se reagenda/i,
  /ya no tiene tratamientos/i,
  // Lo que se envió como «así la veía» (estado o fecha) ya no coincide con la cita.
  /ya fue cambiada/i,
];

/** La acción no cabe en el estado que la cita tiene ahora (la lista mostraba uno anterior). */
const STATE_REJECTED = /estado actual de la cita/i;

const OCCUPIED = /sesión (\d+) de .+ ya (?:está agendada o realizada|se agendó) en otra cita/i;
const CONCLUDED = /ya fue concluido/i;

export function appointmentActionError(err: unknown, fallback: string): AppointmentActionError {
  if (!axios.isAxiosError(err)) return { text: fallback, stale: false };
  if (!err.response) return { text: NETWORK_TEXT, stale: false };

  const message = apiErrorMessage(err, '');
  if (err.response.status === 404) return { text: STALE_TEXT, stale: true };

  const occupied = OCCUPIED.exec(message);
  if (occupied) {
    // El servidor sólo rechaza por esto cuando ninguna sesión de la cita queda por reagendar:
    // la lista está desactualizada.
    return {
      text: `La sesión ${occupied[1]} ya tiene otra cita agendada. Cierra y actualiza la lista para ver qué queda por reagendar.`,
      stale: true,
    };
  }
  if (CONCLUDED.test(message)) {
    return { text: 'Este tratamiento ya fue concluido; no se le pueden dar más citas.', stale: false };
  }
  if (err.response.status === 409 && STALE_PATTERNS.some((pattern) => pattern.test(message))) {
    return { text: STALE_TEXT, stale: true };
  }
  if (err.response.status === 403 && STATE_REJECTED.test(message)) {
    return { text: STALE_TEXT, stale: true };
  }
  return { text: message || fallback, stale: false };
}
