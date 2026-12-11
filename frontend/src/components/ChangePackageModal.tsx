import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Modal } from './Modal';
import { Button } from './Button';
import {
  AdjustmentResult,
  ChangeOptions,
  ChangeSummary,
  PackageOption,
  serviceInstancesService,
} from '../services/serviceInstances.service';
import { apiErrorMessage } from '../utils/apiError';
import { newClientRequestId } from '../utils/clientRequestId';
import { removedSessionLine, soles } from '../utils/conclusionSummary';

interface Props {
  serviceInstanceId: string;
  /** La cita desde la que se pide: su sesión se conserva pase lo que pase. */
  appointmentId: string;
  /** Paciente del tratamiento, para remitir a su ficha cuando ya no se puede cambiar. */
  patientId: string;
  /** La comisión es información interna: sólo la ven administración y ventas. */
  showCommissionNote: boolean;
  onClose: () => void;
  onChanged: (result: AdjustmentResult) => void;
  onGoToPatient: (patientId: string) => void;
}

const sessionsText = (count: number): string => (count === 1 ? '1 sesión' : `${count} sesiones`);
export const packageName = (option: PackageOption): string =>
  `${option.label ?? sessionsText(option.sessions)} · ${sessionsText(option.sessions)}`;

const row: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', gap: 12,
  fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', padding: '3px 0',
};
const value: React.CSSProperties = { fontWeight: 600, color: 'var(--color-text-primary)', whiteSpace: 'nowrap' };
const hint: React.CSSProperties = { fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', lineHeight: 1.5 };

/** Citas reservadas que el cambio deja sin tratamientos y por eso cancela. */
const cancelledCount = (summary: ChangeSummary): number =>
  new Set(summary.removedSessions.filter((s) => s.cancelsAppointment).map((s) => s.appointmentId)).size;

/**
 * Cambiar el paquete de un tratamiento antes de su primera sesión: se elige
 * otro paquete del mismo servicio y el servidor calcula precio, orden de pago,
 * saldo y qué citas se cancelan. Aquí no se escribe ningún monto.
 */
export const ChangePackageModal: React.FC<Props> = ({
  serviceInstanceId, appointmentId, patientId, showCommissionNote, onClose, onChanged, onGoToPatient,
}) => {
  const [options, setOptions] = useState<ChangeOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [summary, setSummary] = useState<ChangeSummary | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientRequestId] = useState(newClientRequestId);

  useEffect(() => {
    let active = true;
    serviceInstancesService.getChangeOptions(serviceInstanceId, appointmentId)
      .then((data) => { if (active) setOptions(data); })
      .catch((err) => { if (active) setLoadError(apiErrorMessage(err, 'No se pudieron cargar los paquetes. Inténtelo de nuevo.')); });
    return () => { active = false; };
  }, [serviceInstanceId, appointmentId]);

  const select = async (packageId: string) => {
    setSelectedId(packageId);
    setSummary(null);
    setConfirming(false);
    setError(null);
    try {
      const data = await serviceInstancesService.previewPackageChange(serviceInstanceId, appointmentId, packageId);
      // Si entretanto se eligió otro paquete, este resumen ya no es el que se mira.
      setSummary((current) => (current === null ? data : current));
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo calcular el cambio. Inténtelo de nuevo.'));
    }
  };

  const submit = async () => {
    if (!summary) return;
    try {
      setSaving(true);
      setError(null);
      onChanged(await serviceInstancesService.changePackage(serviceInstanceId, {
        appointmentId,
        newServicePackageId: summary.to.id,
        clientRequestId,
        expectedCreditAmount: summary.creditAmount,
      }));
    } catch (err) {
      if (axios.isAxiosError(err) && !err.response) {
        // No llegó respuesta: volver a pulsar es seguro (mismo identificador).
        setError('No llegó la respuesta del servidor. Vuelva a pulsar el botón: si ya se había guardado, no se repetirá.');
        return;
      }
      setError(apiErrorMessage(err, 'No se pudo cambiar el paquete. Inténtelo de nuevo.'));
      setConfirming(false);
      setSummary(null);
      setSelectedId(null);
    } finally {
      setSaving(false);
    }
  };

  const blocked = (options?.blockers.length ?? 0) > 0;
  const cancelled = summary ? cancelledCount(summary) : 0;
  const needsSecondStep = !!summary && (summary.creditAmount > 0 || cancelled > 0);
  const order = summary?.paymentOrder ?? null;

  return (
    <Modal isOpen={true} title="Cambiar paquete" onClose={saving ? () => undefined : onClose}>
      <div style={{ padding: '4px 0' }}>
        {error && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{error}</div>}
        {loadError && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{loadError}</div>}
        {!options && !loadError && (
          <p style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-sm)' }}>Cargando paquetes…</p>
        )}

        {options && blocked && (
          <>
            {options.blockers.map((blocker) => (
              <div key={blocker} className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{blocker}</div>
            ))}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={onClose}>Volver</Button>
              <Button variant="primary" onClick={() => onGoToPatient(patientId)}>Ir a la ficha del paciente</Button>
            </div>
          </>
        )}

        {options && !blocked && !confirming && (
          <>
            <p style={{ ...hint, fontSize: 'var(--font-size-sm)', margin: '0 0 var(--spacing-md)' }}>
              <strong style={{ color: 'var(--color-text-primary)' }}>{options.serviceName}</strong> · hoy{' '}
              {packageName(options.current)} · {soles(options.current.price)}. Elija el paquete nuevo:
            </p>

            {options.options.length === 0 ? (
              <div className="alert alert-warning" style={{ marginBottom: 'var(--spacing-md)' }}>
                Este servicio no tiene otro paquete activo en el catálogo.
              </div>
            ) : (
              <div role="radiogroup" aria-label="Paquete nuevo" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 'var(--spacing-md)' }}>
                {options.options.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selectedId === option.id}
                    data-package-id={option.id}
                    onClick={() => select(option.id)}
                    disabled={saving}
                    style={{
                      display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 14px', cursor: 'pointer',
                      borderRadius: 'var(--radius-lg)', fontFamily: 'inherit', fontSize: 'var(--font-size-sm)', fontWeight: 600,
                      background: selectedId === option.id ? 'var(--color-primary-alpha-10)' : 'var(--color-bg-secondary)',
                      border: `1.5px solid ${selectedId === option.id ? 'var(--color-primary)' : 'var(--color-border-primary)'}`,
                      color: 'var(--color-text-primary)',
                    }}
                  >
                    <span>{packageName(option)}</span>
                    <span>{soles(option.price)}</span>
                  </button>
                ))}
              </div>
            )}

            {selectedId && !summary && !error && (
              <p style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-sm)' }}>Calculando el cambio…</p>
            )}

            {summary && (
              <div data-testid="change-package-summary">
                <div style={{
                  padding: 'var(--spacing-sm) var(--spacing-md)', background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-md)',
                }}>
                  <div style={row}>
                    <span>Precio del tratamiento</span>
                    <span style={value}>{soles(summary.from.price)} → {soles(summary.to.price)}</span>
                  </div>
                  {summary.negotiatedPriceDropped && (
                    <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 4 }}>
                      El precio pactado del paquete anterior no se arrastra: el nuevo entra a su precio de catálogo.
                    </div>
                  )}
                  {order && order.statusBefore !== 'cancelled' && (
                    <>
                      <div style={row}>
                        <span>Ya pagó en total</span>
                        <span style={value}>{soles(order.paidNet)}</span>
                      </div>
                      {(order.debtBefore > 0 || order.debtAfter > 0) && (
                        <div style={row}>
                          <span>Le falta pagar en total</span>
                          <span style={value}>
                            {order.debtBefore !== order.debtAfter ? `${soles(order.debtBefore)} → ${soles(order.debtAfter)}` : soles(order.debtAfter)}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                  {summary.creditAmount > 0 && (
                    <div style={{ ...row, fontWeight: 700, color: 'var(--color-success-dark)' }}>
                      <span>Se suma a su saldo a favor</span>
                      <span>{soles(summary.creditAmount)}</span>
                    </div>
                  )}
                </div>

                {summary.creditAmount > 0 && (
                  <p style={{ ...hint, margin: '0 0 var(--spacing-md)' }}>
                    La diferencia no se pierde ni se entrega ahora: queda guardada a su nombre como saldo a favor
                    (de {soles(summary.balanceBefore)} a {soles(summary.balanceAfter)}) y puede usarla para pagar otro
                    tratamiento. Si prefiere recibirla en efectivo, Yape, Plin o transferencia, use «Devolver dinero al
                    paciente» en la tarjeta «Saldo a favor» de su ficha (lo registra el médico o administración).
                  </p>
                )}

                <ul style={{ margin: '0 0 var(--spacing-md)', paddingLeft: 18, ...hint, lineHeight: 1.6 }}>
                  {summary.keptSessions
                    .filter((session) => session.sessionNumberBefore !== session.sessionNumberAfter)
                    .map((session) => (
                      <li key={`kept-${session.appointmentId}`}>
                        La sesión {session.sessionNumberBefore ?? '—'} pasa a ser la sesión {session.sessionNumberAfter}.
                      </li>
                    ))}
                  {summary.removedSessions.map((session) => (
                    <li key={`removed-${session.appointmentId}-${session.sessionNumber}`}>{removedSessionLine(session)}</li>
                  ))}
                  {showCommissionNote && <li>La comisión se calculará sobre el paquete nuevo, al atender la primera sesión.</li>}
                </ul>

                {summary.blockers.map((blocker) => (
                  <div key={blocker} className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{blocker}</div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
              <Button
                variant="danger"
                onClick={() => (needsSecondStep ? setConfirming(true) : submit())}
                disabled={!summary || summary.blockers.length > 0 || saving}
              >
                {saving ? 'Procesando…'
                  : summary && summary.creditAmount > 0 ? `Cambiar y sumar ${soles(summary.creditAmount)} a su saldo a favor`
                  : 'Cambiar paquete'}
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
              <p style={{ fontWeight: 700, color: 'var(--color-error)', margin: '0 0 8px' }}>¿Confirmar el cambio de paquete?</p>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)', lineHeight: 1.6 }}>
                <li>{summary.serviceName}: {packageName(summary.from)} → <strong>{packageName(summary.to)}</strong>, {soles(summary.to.price)}.</li>
                {summary.creditAmount > 0 && <li>Se suman <strong>{soles(summary.creditAmount)}</strong> a su saldo a favor. No se le entrega dinero ahora.</li>}
                {cancelled > 0 && (
                  <li>Se {cancelled === 1 ? 'cancela 1 cita reservada' : `cancelan ${cancelled} citas reservadas`}.</li>
                )}
              </ul>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>Volver</Button>
              <Button variant="danger" onClick={submit} disabled={saving}>{saving ? 'Procesando…' : 'Sí, cambiar'}</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};
