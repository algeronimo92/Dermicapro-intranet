import type { PackageEvent } from '../types';
import { soles } from './conclusionSummary';

/**
 * Cómo se cuenta en pantalla lo que le pasó a un paquete vendido (cambio de
 * paquete, conclusión, conclusión deshecha). Las cifras vienen del servidor,
 * que las guardó al hacer la operación; aquí sólo se ponen en palabras, para
 * que el historial, la orden de pago y la cita digan lo mismo.
 */

const sessionsText = (count: number): string => (count === 1 ? '1 sesión' : `${count} sesiones`);

/** «x3 · 3 sesiones», o sólo «3 sesiones» si el paquete no tiene etiqueta. */
export const packageName = (ref: { label: string | null; sessions: number }): string =>
  ref.label ? `${ref.label} · ${sessionsText(ref.sessions)}` : sessionsText(ref.sessions);

export function packageEventTitle(event: PackageEvent): string {
  switch (event.kind) {
    case 'package_change':
      return 'Cambio de paquete';
    case 'early_conclusion':
      return event.reverted ? 'Tratamiento concluido (se deshizo después)' : 'Tratamiento concluido';
    case 'conclusion_reversal':
      return 'Conclusión deshecha';
  }
}

const cents = (value: number): number => Math.round(value * 100);

function priceLine(event: PackageEvent, changedLabel = 'Precio'): string {
  return cents(event.finalPriceBefore) === cents(event.finalPriceAfter)
    ? `Precio: ${soles(event.finalPriceAfter)} (no cambió)`
    : `${changedLabel}: ${soles(event.finalPriceBefore)} → ${soles(event.finalPriceAfter)}`;
}

/** Sesiones hechas × precio por sesión sin descuento: de dónde sale lo que se cobra al concluir. */
function chargedLine(event: PackageEvent): string | null {
  if (event.unitPriceUsed === null) return null;
  if (event.attendedSessions === 0) return 'Sin sesiones realizadas: no se cobra nada';
  const consumed = (cents(event.unitPriceUsed) * event.attendedSessions) / 100;
  // Una conclusión deshecha ya no rige: se cuenta en pasado.
  const line = `${event.reverted ? 'Se cobraba' : 'Se cobra'} lo realizado: ${sessionsText(event.attendedSessions)} × ${soles(event.unitPriceUsed)} = ${soles(consumed)}`;
  return cents(consumed) > cents(event.finalPriceBefore)
    ? `${line}, con tope en el precio del paquete (${soles(event.finalPriceBefore)})`
    : line;
}

function orderLine(event: PackageEvent): string | null {
  if (event.orderTotalBefore === null || event.orderTotalAfter === null) return null;
  if (cents(event.orderTotalBefore) === cents(event.orderTotalAfter)) return null;
  return `Total de la orden de pago: ${soles(event.orderTotalBefore)} → ${soles(event.orderTotalAfter)}`;
}

function balanceLine(event: PackageEvent): string {
  if (event.balanceDelta > 0) return `Pasó a saldo a favor: ${soles(event.balanceDelta)}`;
  if (event.balanceDelta < 0) return `Se descontó del saldo a favor: ${soles(-event.balanceDelta)}`;
  return 'No movió el saldo a favor';
}

/** Las líneas del detalle, en el orden en que se leen. */
export function packageEventLines(event: PackageEvent): string[] {
  const lines: Array<string | null> = [];
  if (event.kind === 'package_change') {
    lines.push(`De ${packageName(event.packageBefore)} a ${packageName(event.packageAfter)}`, priceLine(event));
  } else if (event.kind === 'early_conclusion') {
    lines.push(
      `Realizadas ${event.attendedSessions} de ${sessionsText(event.packageBefore.sessions)}`,
      chargedLine(event),
      priceLine(event),
    );
  } else {
    lines.push(priceLine(event, 'Precio restablecido'));
  }
  lines.push(orderLine(event), balanceLine(event));
  return lines.filter((line): line is string => line !== null);
}

export const packageEventAuthor = (event: PackageEvent): string | null =>
  event.createdBy ? `${event.createdBy.firstName} ${event.createdBy.lastName}` : null;
