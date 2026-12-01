import React, { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { AdjustmentResult, ReversalSummary, serviceInstancesService } from '../services/serviceInstances.service';
import { apiErrorMessage } from '../utils/apiError';
import { newClientRequestId } from '../utils/clientRequestId';
import { soles } from '../utils/conclusionSummary';

interface Props {
  serviceInstanceId: string;
  onClose: () => void;
  onReverted: (result: AdjustmentResult) => void;
}

const ORDER_STATUS: Record<string, string> = {
  pending: 'pendiente', partial: 'con pago parcial', paid: 'pagada', cancelled: 'cancelada',
};

const row: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', gap: 12,
  fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', padding: '3px 0',
};
const value: React.CSSProperties = { fontWeight: 600, color: 'var(--color-text-primary)', textAlign: 'right' };

/**
 * Deshacer una conclusión (sólo administración): el tratamiento vuelve a su
 * precio, el saldo que se había devuelto se descuenta y la orden vuelve al
 * estado que le corresponde. Las sesiones y citas dadas de baja no vuelven.
 */
export const RevertConclusionModal: React.FC<Props> = ({ serviceInstanceId, onClose, onReverted }) => {
  const [summary, setSummary] = useState<ReversalSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientRequestId] = useState(newClientRequestId);

  useEffect(() => {
    let active = true;
    serviceInstancesService.previewConclusionReversal(serviceInstanceId)
      .then((data) => { if (active) setSummary(data); })
      .catch((err) => { if (active) setLoadError(apiErrorMessage(err, 'No se pudo calcular el resumen. Inténtelo de nuevo.')); });
    return () => { active = false; };
  }, [serviceInstanceId]);

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      onReverted(await serviceInstancesService.revertConclusion(serviceInstanceId, { reason: reason.trim(), clientRequestId }));
    } catch (err) {
      // Si no llegó respuesta, volver a pulsar es seguro: con el mismo
      // identificador el servidor devuelve lo guardado y no descuenta dos veces.
      setError(apiErrorMessage(err, 'No se pudo deshacer la conclusión. Vuelva a pulsar el botón: si ya se había guardado, no se repetirá.'));
    } finally {
      setSaving(false);
    }
  };

  const blocked = !summary || summary.blockers.length > 0;
  const { paymentOrder } = summary ?? { paymentOrder: null };

  return (
    <Modal isOpen={true} title="Deshacer conclusión" onClose={saving ? () => undefined : onClose}>
      <div style={{ padding: '4px 0' }}>
        {error && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{error}</div>}
        {loadError && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{loadError}</div>}
        {!summary && !loadError && (
          <p style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-sm)' }}>Calculando el resumen…</p>
        )}

        {summary && (
          <>
            <div data-testid="revert-conclusion-summary" style={{
              padding: 'var(--spacing-sm) var(--spacing-md)', background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-md)',
            }}>
              <div style={{ fontWeight: 700, color: 'var(--color-text-primary)', marginBottom: 6 }}>
                {summary.packageLabel ? `${summary.serviceName} ${summary.packageLabel}` : summary.serviceName}
                <span style={{ fontWeight: 500, color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-xs)' }}>
                  {' '}· {summary.attendedSessions} de {summary.totalSessions} sesiones realizadas
                </span>
              </div>
              {summary.concludeReason && (
                <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginBottom: 6 }}>
                  Motivo de la conclusión: {summary.concludeReason}
                </div>
              )}
              <div style={row}>
                <span>Precio del tratamiento</span>
                <span style={value}>
                  {summary.finalPriceBefore !== summary.finalPriceAfter
                    ? `${soles(summary.finalPriceBefore)} → ${soles(summary.finalPriceAfter)}`
                    : soles(summary.finalPriceAfter)}
                </span>
              </div>
              <div style={row}>
                <span>Se descuenta del saldo a favor</span>
                <span style={value}>{soles(summary.creditAmount)}</span>
              </div>
              <div style={row}>
                <span>Saldo a favor del paciente</span>
                <span style={value}>
                  {summary.creditAmount > 0 && summary.blockers.length === 0
                    ? `${soles(summary.balanceBefore)} → ${soles(summary.balanceAfter)}`
                    : soles(summary.balanceBefore)}
                </span>
              </div>
              {paymentOrder && (
                <div style={row}>
                  <span>Orden de pago</span>
                  <span style={value}>
                    {soles(paymentOrder.totalAfter)} · {ORDER_STATUS[paymentOrder.statusAfter] ?? paymentOrder.statusAfter}
                    {paymentOrder.debtAfter > 0 && ` (debe ${soles(paymentOrder.debtAfter)})`}
                  </span>
                </div>
              )}
            </div>

            <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', lineHeight: 1.5, margin: '0 0 var(--spacing-md)' }}>
              El tratamiento vuelve a estar activo. Las sesiones y citas que se dieron de baja al concluir no vuelven:
              hay que agendarlas de nuevo. La comisión del vendedor no cambia.
            </p>

            {summary.blockers.map((blocker) => (
              <div key={blocker} className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{blocker}</div>
            ))}

            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <label
                htmlFor="revert-reason"
                style={{ display: 'block', fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--spacing-sm)' }}
              >
                Por qué se deshace
              </label>
              <textarea
                id="revert-reason"
                className="adet-note-textarea"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ej: se concluyó por error; el paciente sí continúa"
                maxLength={500}
                rows={2}
                disabled={saving || blocked}
              />
            </div>
          </>
        )}

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
          {summary && (
            <Button variant="danger" onClick={submit} disabled={blocked || saving || reason.trim() === ''}>
              {saving ? 'Procesando…' : 'Deshacer conclusión'}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
};
