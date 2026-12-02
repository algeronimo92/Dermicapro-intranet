import React from 'react';
import type { PackageEvent } from '../types';
import { formatDate } from '../utils/dateUtils';
import { packageEventAuthor, packageEventLines, packageEventTitle } from '../utils/packageEvents';

interface Props {
  event: PackageEvent;
  /** Nombre del servicio delante del título (cuando la lista mezcla tratamientos). */
  showService?: boolean;
}

/**
 * Una entrada de la historia de un paquete vendido: qué pasó, cuándo, quién, y
 * el antes y el después del precio, la orden y el saldo a favor.
 */
export const PackageEventNote: React.FC<Props> = ({ event, showService = false }) => {
  const author = packageEventAuthor(event);
  return (
    <div
      data-testid="package-event"
      data-kind={event.kind}
      style={{
        padding: 'var(--spacing-sm) var(--spacing-md)',
        background: 'var(--color-bg-secondary)',
        borderRadius: 'var(--radius-lg)',
        borderLeft: '3px solid var(--color-warning)',
        fontSize: 'var(--font-size-xs)',
        color: 'var(--color-text-secondary)',
        opacity: event.reverted ? 0.75 : 1,
      }}
    >
      <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
        {showService && event.serviceName ? `${event.serviceName}: ` : ''}{packageEventTitle(event)}
      </div>
      <div style={{ color: 'var(--color-text-tertiary)', marginBottom: 4 }}>
        {formatDate(event.date)}{author && ` · ${author}`}
      </div>
      {packageEventLines(event).map((line) => (
        <div key={line}>{line}</div>
      ))}
      {event.reasonText && <div style={{ fontStyle: 'italic', marginTop: 4 }}>Motivo: {event.reasonText}</div>}
    </div>
  );
};
