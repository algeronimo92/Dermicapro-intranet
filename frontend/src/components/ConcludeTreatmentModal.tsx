import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Modal } from './Modal';
import { Button } from './Button';
import { PackageAdjustmentSummary } from './PackageAdjustmentSummary';
import {
  AdjustmentResult,
  CONCLUDE_REASONS,
  GIFT_DECLINED_REASON,
  ConcludeReason,
  ConclusionSummary,
  serviceInstancesService,
} from '../services/serviceInstances.service';
import { apiErrorMessage } from '../utils/apiError';
import { newClientRequestId } from '../utils/clientRequestId';
import {
  cancelledAppointments,
  confirmLabel,
  isCancellation,
  needsSecondConfirmation,
  removedSessionLine,
  soles,
} from '../utils/conclusionSummary';

interface Props {
  serviceInstanceId: string;
  /** Sesiones realizadas según la ficha, sólo para el título mientras carga el resumen. */
  attendedSessions: number;
  /** La comisión es información interna: sólo la ven administración y ventas. */
  showCommissionNote: boolean;
  onClose: () => void;
  onConcluded: (result: AdjustmentResult) => void;
}

const label: React.CSSProperties = {
  display: 'block', fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-secondary)',
  textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--spacing-sm)',
};

/**
 * Concluir (o cancelar, si no se hizo ninguna sesión) un tratamiento: muestra
 * lo que calculó el servidor, pide el motivo y confirma en una sola llamada.
 */
export const ConcludeTreatmentModal: React.FC<Props> = ({
  serviceInstanceId, attendedSessions, showCommissionNote, onClose, onConcluded,
}) => {
  const [summary, setSummary] = useState<ConclusionSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState<ConcludeReason | ''>('');
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Uno por formulario: si la respuesta se pierde y se vuelve a pulsar, el
  // servidor devuelve lo que ya guardó en vez de concluir dos veces.
  const [clientRequestId] = useState(newClientRequestId);

  const loadSummary = useCallback(async () => {
    try {
      setLoadError(null);
      const loaded = await serviceInstancesService.previewConclusion(serviceInstanceId);
      setSummary(loaded);
      // El regalo de una golden offer sólo se cierra con su propio motivo.
      if (loaded.isGift) setReason(GIFT_DECLINED_REASON.value);
    } catch (err) {
      setSummary(null);
      setLoadError(apiErrorMessage(err, 'No se pudo calcular el resumen. Inténtelo de nuevo.'));
    }
  }, [serviceInstanceId]);

  useEffect(() => { loadSummary(); }, [loadSummary]);

  const isGift = summary?.isGift === true;
  const giftCharges = summary?.giftCharges ?? [];
  const title = isGift ? 'Quitar el regalo'
    : (summary ? isCancellation(summary) : attendedSessions === 0) ? 'Cancelar tratamiento' : 'Concluir tratamiento';
  const noteRequired = reason === 'other';
  const blocked = !summary || summary.blockers.length > 0;
  const formReady = !blocked && reason !== '' && (!noteRequired || note.trim() !== '');

  const submit = async () => {
    if (!summary || reason === '') return;
    try {
      setSaving(true);
      setError(null);
      const result = await serviceInstancesService.conclude(serviceInstanceId, {
        reason,
        note: note.trim() || undefined,
        clientRequestId,
        expectedCreditAmount: summary.creditAmount,
      });
      onConcluded(result);
    } catch (err) {
      if (axios.isAxiosError(err) && !err.response) {
        // No llegó respuesta: puede que sí se haya guardado. Se deja todo como
        // está para volver a pulsar; con el mismo identificador el servidor
        // devuelve lo guardado y no concluye dos veces.
        setError('No llegó la respuesta del servidor. Vuelva a pulsar el botón: si ya se había guardado, no se repetirá.');
        return;
      }
      setError(apiErrorMessage(err, 'No se pudo guardar. Revise el resumen, que se vuelve a calcular, e inténtelo de nuevo.'));
      setConfirming(false);
      // El servidor lo rechazó: algo cambió (un pago, una cita) y el resumen se vuelve a pedir.
      await loadSummary();
    } finally {
      setSaving(false);
    }
  };

  const onConfirmClick = () => {
    if (!summary) return;
    if (needsSecondConfirmation(summary) && !confirming) {
      setConfirming(true);
      return;
    }
    submit();
  };

  const cancelled = summary ? cancelledAppointments(summary) : 0;

  return (
    <Modal isOpen={true} title={title} onClose={saving ? () => undefined : onClose}>
      <div style={{ padding: '4px 0' }}>
        {error && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{error}</div>}

        {loadError && (
          <>
            <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{loadError}</div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={onClose}>Cerrar</Button>
            </div>
          </>
        )}

        {!summary && !loadError && (
          <p style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-sm)' }}>Calculando el resumen…</p>
        )}

        {summary && !confirming && (
          <>
            {isGift && (
              <div className="alert alert-info" role="note" data-testid="gift-conclusion-note" style={{ marginBottom: 'var(--spacing-md)' }}>
                Este tratamiento es un regalo de la golden offer. Si el paciente no lo quiere o no lo tolera, se quita:
                no se le cobra nada y deja de aparecer como pendiente.
              </div>
            )}
            {giftCharges.length > 0 && (
              <div className="alert alert-warning" role="note" data-testid="gift-charge-note" style={{ marginBottom: 'var(--spacing-md)' }}>
                {giftCharges.map((gift) => (
                  <div key={gift.serviceInstanceId}>
                    El paciente ya se hizo <strong>{gift.serviceName}</strong>, que era regalo de la golden offer. Al dejar
                    lo que pagaba, deja de ser regalo y se cobra a precio de lista: <strong>{soles(gift.amount)}</strong>.
                  </div>
                ))}
              </div>
            )}

            {isGift && summary.attendedSessions === 0 ? (
              // Un regalo sin hacer no tiene cuentas que mostrar: sólo qué se quita.
              <div data-testid="gift-conclusion-summary" style={{
                padding: 'var(--spacing-sm) var(--spacing-md)', background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-md)',
                fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)',
              }}>
                <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
                  {summary.packageLabel ? `${summary.serviceName} ${summary.packageLabel}` : summary.serviceName}
                </div>
                {summary.removedSessions.length > 0 && (
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
                    {summary.removedSessions.map((session) => (
                      <li key={`${session.appointmentId}-${session.sessionNumber}`}>{removedSessionLine(session)}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <PackageAdjustmentSummary summary={summary} showCommissionNote={showCommissionNote} />
            )}

            <div style={{ marginBottom: 'var(--spacing-md)' }}>
              <label style={label} htmlFor="conclude-reason">Motivo</label>
              <select
                id="conclude-reason"
                className="form-select"
                value={reason}
                onChange={(e) => setReason(e.target.value as ConcludeReason | '')}
                disabled={saving || isGift}
                style={{ width: '100%' }}
              >
                {!isGift && <option value="">Seleccione un motivo…</option>}
                {(isGift ? [GIFT_DECLINED_REASON] : CONCLUDE_REASONS).map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>

            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <label style={label} htmlFor="conclude-note">
                Nota{' '}
                <span style={{ fontWeight: 400, textTransform: 'none', color: 'var(--color-text-disabled)' }}>
                  {noteRequired ? '(obligatoria con «Otro»)' : '(opcional)'}
                </span>
              </label>
              <textarea
                id="conclude-note"
                className="adet-note-textarea"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={500}
                rows={2}
                disabled={saving}
              />
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
              <Button variant="danger" onClick={onConfirmClick} disabled={!formReady || saving}>
                {saving ? 'Procesando…' : isGift ? 'Quitar el regalo' : confirmLabel(summary)}
              </Button>
            </div>
          </>
        )}

        {summary && confirming && (
          <>
            <div style={{
              padding: 'var(--spacing-md)', background: 'var(--color-error-alpha-10)', border: '2px solid var(--color-error)',
              borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-lg)',
            }}>
              <p style={{ fontWeight: 700, color: 'var(--color-error)', margin: '0 0 8px' }}>
                Revise antes de confirmar: después solo administración puede deshacerlo.
              </p>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)', lineHeight: 1.6 }}>
                <li>
                  {isCancellation(summary)
                    ? `${summary.serviceName} se cancela sin haber hecho ninguna sesión.`
                    : `${summary.serviceName} se da por terminado con ${summary.attendedSessions} de ${summary.totalSessions} sesiones hechas.`}
                </li>
                {summary.creditAmount > 0 && (
                  <li>Se suman <strong>{soles(summary.creditAmount)}</strong> a su saldo a favor. No se le entrega dinero ahora.</li>
                )}
                {cancelled > 0 && (
                  <li>Se {cancelled === 1 ? 'cancela 1 cita' : `cancelan ${cancelled} citas`} que estaba{cancelled === 1 ? '' : 'n'} reservada{cancelled === 1 ? '' : 's'}.</li>
                )}
              </ul>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>Volver</Button>
              <Button variant="danger" onClick={submit} disabled={saving}>
                {saving ? 'Procesando…' : `Sí, ${isCancellation(summary) ? 'cancelar tratamiento' : 'concluir tratamiento'}`}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};
