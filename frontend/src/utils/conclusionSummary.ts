import type { ConclusionSummary } from '../services/serviceInstances.service';
import { formatDate } from './dateUtils';

/**
 * Los textos del resumen de una conclusión, a partir de lo que calculó el
 * servidor. Aquí no se calcula ningún monto: sólo se explica.
 */

export const soles = (amount: number): string => `S/. ${amount.toFixed(2)}`;

const sessionsDone = (count: number): string =>
  count === 1 ? 'la sesión realizada' : `las ${count} sesiones realizadas`;

/** Por qué no hay nada que pasar a saldo, dicho para quien atiende. */
export function noCreditExplanation(summary: ConclusionSummary): string | null {
  switch (summary.noCreditReason) {
    case null:
      return null;
    case 'no_payment_order':
      return 'Este tratamiento no está en ninguna orden de pago: no hay nada cobrado que devolver.';
    case 'order_cancelled':
      return 'Su orden de pago ya estaba cancelada: no hay nada cobrado que devolver.';
    case 'nothing_paid':
      return 'Todavía no se ha pagado nada de esta orden.';
    case 'sessions_cover_price':
      return summary.attendedSessions === 1
        ? 'La sesión realizada, a precio de sesión suelta, iguala o supera el precio del tratamiento.'
        : `Las ${summary.attendedSessions} sesiones realizadas, a precio de sesión suelta, igualan o superan el precio del tratamiento.`;
    case 'other_packages_first':
      return (summary.paymentOrder?.otherPackages ?? 0) > 1
        ? 'Lo pagado cubre primero los otros tratamientos de la misma orden.'
        : 'Lo pagado cubre primero el otro tratamiento de la misma orden.';
    case 'debt_remains':
      return `Lo pagado (${soles(summary.paymentOrder?.paidNet ?? 0)}) no supera el valor de ${sessionsDone(summary.attendedSessions)}.`;
  }
}

const shortDate = (date: string): string => formatDate(date, { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Qué pasa con cada sesión que quedaba agendada: «Se cancelará la cita del 12/12/2026 (sesión 3)». */
export function removedSessionLine(session: ConclusionSummary['removedSessions'][number]): string {
  const which = session.sessionNumber ? `sesión ${session.sessionNumber}` : 'sesión';
  const date = shortDate(session.scheduledDate);
  if (session.appointmentStatus === 'no_show') {
    return `Se quitará la ${which} de la cita del ${date}, que sigue como «no asistió».`;
  }
  return session.cancelsAppointment
    ? `Se cancelará la cita del ${date} (${which}).`
    : `Se quitará la ${which} de la cita del ${date}; la cita sigue con sus otros tratamientos.`;
}

/** Citas que la conclusión cancela. */
export const cancelledAppointments = (summary: ConclusionSummary): number =>
  new Set(summary.removedSessions.filter((s) => s.cancelsAppointment).map((s) => s.appointmentId)).size;

/** ¿Es una cancelación (no se hizo ninguna sesión) y no una conclusión? */
export const isCancellation = (summary: Pick<ConclusionSummary, 'attendedSessions'>): boolean =>
  summary.attendedSessions === 0;

/** Texto del botón de confirmar. */
export function confirmLabel(summary: ConclusionSummary): string {
  if (summary.creditAmount > 0) return `Confirmar y pasar ${soles(summary.creditAmount)} a saldo`;
  return isCancellation(summary) ? 'Cancelar tratamiento' : 'Concluir tratamiento';
}

/** Con devolución o citas que se cancelan se pide una segunda confirmación. */
export const needsSecondConfirmation = (summary: ConclusionSummary): boolean =>
  summary.creditAmount > 0 || cancelledAppointments(summary) > 0;
