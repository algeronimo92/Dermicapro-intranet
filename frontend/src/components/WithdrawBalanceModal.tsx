import React, { useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import {
  balanceWithdrawalsService,
  WITHDRAWAL_METHODS,
  WithdrawalMethod,
} from '../services/balanceWithdrawals.service';
import { PaymentMethod } from '../types';
import { apiErrorMessage } from '../utils/apiError';
import { newClientRequestId } from '../utils/clientRequestId';
import { paymentMethodIcon, paymentMethodLabel } from '../utils/paymentMethods';
import { soles } from '../utils/conclusionSummary';

interface Props {
  patientId: string;
  patientName: string;
  currentBalance: number;
  onClose: () => void;
  onWithdrawn: (newBalance: number) => void;
}

const label: React.CSSProperties = {
  display: 'block', fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-secondary)',
  textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--spacing-sm)',
};

/** Céntimos exactos de lo que se escribió, o null si no es un monto. */
const toCents = (text: string): number | null => {
  if (!/^\d+(\.\d{1,2})?$/.test(text.trim())) return null;
  return Math.round(Number(text) * 100);
};

/**
 * Devolver dinero al paciente: registra la entrega (efectivo, Yape, Plin o
 * transferencia) y la descuenta de su saldo a favor. Es una salida de caja,
 * por eso pide a quién se entregó y una segunda confirmación.
 */
export const WithdrawBalanceModal: React.FC<Props> = ({ patientId, patientName, currentBalance, onClose, onWithdrawn }) => {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<WithdrawalMethod>(PaymentMethod.cash);
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Uno por formulario: un doble clic o un reintento no saca dinero dos veces.
  const [clientRequestId] = useState(newClientRequestId);

  const balanceCents = Math.round(currentBalance * 100);
  const cents = toCents(amount);
  const amountError = amount.trim() === '' ? null
    : cents === null || cents <= 0 ? 'Escriba un monto válido, con dos decimales como máximo'
    : cents > balanceCents ? `El saldo disponible es ${soles(currentBalance)}`
    : null;
  const ready = cents !== null && cents > 0 && cents <= balanceCents && note.trim() !== '';
  const value = (cents ?? 0) / 100;

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      const result = await balanceWithdrawalsService.create(patientId, {
        amount: value, method, note: note.trim(), clientRequestId,
      });
      onWithdrawn(result.accountBalance);
    } catch (err) {
      // Si no llegó respuesta, volver a pulsar es seguro: con el mismo
      // identificador el servidor devuelve lo guardado.
      setError(apiErrorMessage(err, 'No se pudo registrar el retiro. Vuelva a pulsar el botón: si ya se había guardado, no se repetirá.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={true} title="Devolver dinero al paciente" onClose={saving ? () => undefined : onClose}>
      <div style={{ padding: '4px 0' }}>
        {error && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{error}</div>}

        {!confirming && (
          <>
            <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', margin: '0 0 var(--spacing-md)', lineHeight: 1.5 }}>
              Retira saldo a favor de <strong style={{ color: 'var(--color-text-primary)' }}>{patientName}</strong>.
              Saldo disponible: <strong style={{ color: 'var(--color-text-primary)' }}>{soles(currentBalance)}</strong>.
              Regístrelo cuando ya haya entregado el dinero.
            </p>

            <div style={{ marginBottom: 'var(--spacing-md)' }}>
              <label style={label} htmlFor="withdraw-amount">Monto entregado</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="withdraw-amount"
                  className="form-input"
                  type="number" min="0.01" step="0.01" inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  disabled={saving}
                  style={{ flex: 1 }}
                />
                <Button variant="secondary" onClick={() => setAmount(currentBalance.toFixed(2))} disabled={saving || currentBalance <= 0}>
                  Todo el saldo
                </Button>
              </div>
              {amountError && (
                <div style={{ color: 'var(--color-error)', fontSize: 'var(--font-size-xs)', marginTop: 4 }}>{amountError}</div>
              )}
              {cents !== null && cents > 0 && cents <= balanceCents && (
                <div style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-xs)', marginTop: 4 }}>
                  Saldo después del retiro: {soles((balanceCents - cents) / 100)}
                </div>
              )}
            </div>

            <div style={{ marginBottom: 'var(--spacing-md)' }}>
              <span style={label}>Cómo se entregó</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }} role="radiogroup" aria-label="Cómo se entregó">
                {WITHDRAWAL_METHODS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={method === option}
                    data-method={option}
                    onClick={() => setMethod(option)}
                    disabled={saving}
                    style={{
                      padding: '10px 6px', borderRadius: 'var(--radius-lg)', cursor: 'pointer', fontFamily: 'inherit',
                      fontSize: 'var(--font-size-xs)', fontWeight: 600,
                      background: method === option ? 'var(--color-primary-alpha-10)' : 'var(--color-bg-secondary)',
                      border: `1.5px solid ${method === option ? 'var(--color-primary)' : 'var(--color-border-primary)'}`,
                      color: method === option ? 'var(--color-primary-text)' : 'var(--color-text-secondary)',
                    }}
                  >
                    <div style={{ fontSize: 18 }}>{paymentMethodIcon(option)}</div>
                    {paymentMethodLabel(option)}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <label style={label} htmlFor="withdraw-note">A quién se entregó y referencia</label>
              <textarea
                id="withdraw-note"
                className="adet-note-textarea"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Ej: entregado a la paciente en recepción · Yape op. 123456"
                maxLength={500}
                rows={2}
                disabled={saving}
              />
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
              <Button variant="danger" onClick={() => setConfirming(true)} disabled={!ready || saving}>
                Registrar retiro
              </Button>
            </div>
          </>
        )}

        {confirming && (
          <>
            <div style={{
              padding: 'var(--spacing-md)', background: 'var(--color-error-alpha-10)', border: '2px solid var(--color-error)',
              borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-lg)',
            }}>
              <p style={{ fontWeight: 700, color: 'var(--color-error)', margin: '0 0 8px' }}>
                ¿Ya entregó el dinero?
              </p>
              <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)', margin: 0, lineHeight: 1.5 }}>
                Se registrará la salida de <strong>{soles(value)}</strong> ({paymentMethodLabel(method)}) y el saldo a favor
                de {patientName} quedará en <strong>{soles((balanceCents - (cents ?? 0)) / 100)}</strong>. Sólo
                administración puede anular un retiro.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>Volver</Button>
              <Button variant="danger" onClick={submit} disabled={saving}>
                {saving ? 'Procesando…' : `Sí, entregué ${soles(value)} (${paymentMethodLabel(method)})`}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};
