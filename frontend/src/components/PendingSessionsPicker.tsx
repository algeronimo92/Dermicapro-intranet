import React from 'react';
import { GiftBadge } from './GiftBadge';
import { Order } from '../types';
import {
  pendingTreatmentFacts,
  pendingTreatmentProgress,
  pendingTreatmentReason,
  stopTreatmentLabel,
} from '../utils/pendingTreatment';

interface SessionInForm {
  orderId?: string;
  sessionNumber?: number;
  appointmentServiceId?: string;
}

interface PendingSessionsPickerProps {
  orders: Order[];
  sessionsInForm: SessionInForm[];
  onAdd: (order: Order) => void;
  /**
   * «Ya no lo quiere» / «Concluir tratamiento»: la página abre el flujo de
   * concluir. Sin esta función (quien no puede concluir) la acción no se ofrece.
   */
  onStop?: (order: Order) => void;
}

const PendingSessionsPicker: React.FC<PendingSessionsPickerProps> = ({
  orders,
  sessionsInForm,
  onAdd,
  onStop,
}) => {
  if (orders.length === 0) return null;

  return (
    <div className="glass-card">
      <div className="card-header">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="card-icon">
          <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
        <h2>Sesiones Pendientes del Paciente</h2>
      </div>
      <p className="services-subtitle">
        Pulse «Agregar sesión» para incluir una sesión de estos tratamientos en esta cita.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-md)' }}>
        {orders.map(order => {
          const allAs = order.appointmentServices || [];

          const active    = allAs.filter((a) => {
            const s = a.appointment?.status;
            return s === 'attended' || s === 'reserved' || s === 'in_progress';
          });
          const attended  = active.filter((a) => a.appointment?.status === 'attended').length;
          const scheduled = active.length;
          const total     = order.totalSessions;

          const inFormCount    = sessionsInForm.filter(s => s.orderId === order.id && !s.appointmentServiceId).length;
          const free           = total - scheduled - inFormCount;
          const canAdd         = free > 0;
          const nextSessionNum = scheduled + inFormCount + 1;

          const facts = pendingTreatmentFacts(order);
          const baseName = order.service?.name || 'Servicio';
          const serviceName = order.servicePackage?.label ? `${baseName} (${order.servicePackage.label})` : baseName;
          // Concluir quita las sesiones agendadas del tratamiento. Si una es de la
          // cita que se está editando, el formulario quedaría con una sesión que ya
          // no existe: desde aquí no se ofrece.
          const hasSavedSessionHere = sessionsInForm.some(s => s.orderId === order.id && !!s.appointmentServiceId);
          // El regalo de una golden offer no se «concluye»: el paciente desiste de él.
          const stopLabel = order.isGift ? 'No quiere el regalo' : stopTreatmentLabel(facts.attended);

          return (
            <div
              key={order.id}
              className="psp-row"
              style={{
                background:    canAdd ? 'var(--color-bg-secondary)' : 'var(--color-bg-tertiary)',
                border:        `1.5px solid ${inFormCount > 0 ? 'var(--color-primary)' : 'var(--color-border-primary)'}`,
                opacity:       canAdd ? 1 : 0.6,
              }}
            >
              {/* Info + progress dots */}
              <div className="psp-info">
                <div className="psp-name">
                  {serviceName} <GiftBadge isGift={order.isGift} />
                </div>
                <div className="psp-reason">{pendingTreatmentReason(order)}</div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {Array.from({ length: total }).map((_, i) => {
                      const isAttended  = i < attended;
                      const isScheduled = i >= attended  && i < scheduled;
                      const isInForm    = i >= scheduled && i < scheduled + inFormCount;

                      const bg     = isAttended  ? 'var(--color-success)'
                                   : isScheduled ? 'var(--color-warning)'
                                   : isInForm    ? 'var(--color-primary)'
                                   : 'transparent';
                      const border = isAttended  ? 'var(--color-success)'
                                   : isScheduled ? 'var(--color-warning)'
                                   : isInForm    ? 'var(--color-primary)'
                                   : 'var(--color-border-primary)';
                      const tooltip = isAttended  ? `Sesión ${i+1} — hecha`
                                    : isScheduled ? `Sesión ${i+1} — ya agendada`
                                    : isInForm    ? `Sesión ${i+1} — en esta cita`
                                    : `Sesión ${i+1} — sin cita`;

                      return (
                        <div key={i} title={tooltip} style={{
                          width: 10, height: 10, borderRadius: '50%', flexShrink: 0,
                          background: bg, border: `1.5px solid ${border}`,
                        }} />
                      );
                    })}
                  </div>

                  <span className="psp-progress">
                    {pendingTreatmentProgress(order)}
                    {facts.scheduled > 0 ? ` · ${facts.scheduled} ya con cita` : ''}
                    {inFormCount > 0 ? ` · ${inFormCount} en esta cita` : ''}
                  </span>
                </div>
              </div>

              {/* Action */}
              <div className="psp-actions">
              {canAdd ? (
                <button
                  type="button"
                  onClick={() => onAdd(order)}
                  className="psp-add-btn"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                    <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
                  </svg>
                  Agregar sesión {nextSessionNum}
                </button>
              ) : (
                <span className="psp-done-badge" style={{
                  color:      inFormCount > 0 ? 'var(--color-success-dark)' : 'var(--color-text-tertiary)',
                  background: inFormCount > 0 ? 'var(--color-success-alpha-10)' : 'var(--color-bg-tertiary)',
                  border:    `1px solid ${inFormCount > 0 ? 'var(--color-success)' : 'var(--color-border-secondary)'}`,
                }}>
                  {inFormCount > 0 ? (
                    <>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M20 6L9 17l-5-5"/>
                      </svg>
                      Todas con cita
                    </>
                  ) : 'Todas agendadas'}
                </span>
              )}
              {onStop && !hasSavedSessionHere && (
                <button
                  type="button"
                  className="psp-stop-btn"
                  onClick={() => onStop(order)}
                  aria-label={`${stopLabel}: ${serviceName}`}
                >
                  {stopLabel}
                </button>
              )}
              {onStop && hasSavedSessionHere && (
                <span className="psp-stop-note">
                  Este tratamiento ya tiene una sesión en esta cita. Para {facts.attended > 0 ? 'concluirlo' : 'cancelarlo'}, hágalo desde la ficha del paciente.
                </span>
              )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default PendingSessionsPicker;
