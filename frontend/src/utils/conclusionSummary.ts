import type { ConclusionSummary } from '../services/serviceInstances.service';
import { formatDate } from './dateUtils';

/**
 * Los textos del resumen de una conclusión, a partir de lo que calculó el
 * servidor. Aquí no se calcula ningún monto: sólo se explica.
 */

export const soles = (amount: number): string => `S/. ${amount.toFixed(2)}`;

const sessionsDone = (count: number): string =>
  count === 1 ? 'la sesión hecha' : `las ${count} sesiones hechas`;

/** «vale» o «valen», según cuántas sesiones. */
const worth = (count: number): string => (count === 1 ? 'vale' : 'valen');

/** Por qué no se suma nada a su saldo a favor, dicho para quien atiende. */
export function noCreditExplanation(summary: ConclusionSummary): string | null {
  const priceDrops = summary.finalPriceAfter < summary.finalPriceBefore;
  const paidNet = soles(summary.paymentOrder?.paidNet ?? 0);
  switch (summary.noCreditReason) {
    case null:
      return null;
    case 'no_payment_order':
      if (summary.attendedSessions === 0) {
        return 'Todavía no se le ha cobrado este tratamiento. Al cancelarlo, ya no se le cobrará nada.';
      }
      return priceDrops
        ? `Todavía no se le ha cobrado este tratamiento. Se le cobrará solo lo hecho: ${soles(summary.finalPriceAfter)}.`
        : `Todavía no se le ha cobrado este tratamiento. Queda por cobrar ${soles(summary.finalPriceAfter)}.`;
    case 'order_cancelled':
      return 'El cobro de este tratamiento ya se había cancelado antes, así que no hay dinero que sumar a su saldo a favor.';
    case 'nothing_paid':
      if (summary.attendedSessions === 0) {
        return 'Todavía no ha pagado nada. Al cancelar el tratamiento, ya no lo debe.';
      }
      return priceDrops
        ? `Todavía no ha pagado nada. De este tratamiento solo debe lo hecho: ${soles(summary.finalPriceAfter)}.`
        : `Todavía no ha pagado nada. De este tratamiento debe ${soles(summary.finalPriceAfter)}.`;
    case 'sessions_cover_price':
      return `${summary.attendedSessions === 1 ? 'La sesión hecha' : `Las ${summary.attendedSessions} sesiones hechas`}, `
        + `a precio de sesión suelta, ${worth(summary.attendedSessions)} ${soles(summary.consumedValue)}: `
        + `igual o más que el precio del tratamiento (${soles(summary.finalPriceBefore)}). No se le cobra más, pero tampoco sobra nada.`;
    case 'other_packages_first':
      return (summary.paymentOrder?.otherPackages ?? 0) > 1
        ? `Lo que pagó (${paidNet}) se usa primero para los otros tratamientos que se cobran junto con este, y no sobra nada.`
        : `Lo que pagó (${paidNet}) se usa primero para el otro tratamiento que se cobra junto con este, y no sobra nada.`;
    case 'debt_remains':
      return `Ya pagó ${paidNet}, y ${sessionsDone(summary.attendedSessions)} a precio de sesión suelta `
        + `${worth(summary.attendedSessions)} ${soles(summary.consumedValue)}: no sobra nada.`;
  }
}

const shortDate = (date: string): string => formatDate(date, { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Qué pasa con cada sesión que quedaba agendada: «Se cancelará la cita del 12/12/2026 (sesión 3)». */
export function removedSessionLine(session: ConclusionSummary['removedSessions'][number]): string {
  const which = session.sessionNumber ? `sesión ${session.sessionNumber}` : 'sesión';
  const date = shortDate(session.scheduledDate);
  if (session.appointmentStatus === 'no_show') {
    return `Se quitará la ${which} de la cita del ${date}. Esa cita sigue marcada como «no asistió».`;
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
  if (summary.creditAmount > 0) {
    return `${isCancellation(summary) ? 'Cancelar' : 'Concluir'} y sumar ${soles(summary.creditAmount)} a su saldo a favor`;
  }
  return isCancellation(summary) ? 'Cancelar tratamiento' : 'Concluir tratamiento';
}

/** Con devolución o citas que se cancelan se pide una segunda confirmación. */
export const needsSecondConfirmation = (summary: ConclusionSummary): boolean =>
  summary.creditAmount > 0 || cancelledAppointments(summary) > 0;
