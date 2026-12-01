import React, { useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { balanceWithdrawalsService } from '../services/balanceWithdrawals.service';
import { apiErrorMessage } from '../utils/apiError';
import { soles } from '../utils/conclusionSummary';

interface Props {
  withdrawalId: string;
  amount: number;
  onClose: () => void;
  onVoided: (newBalance: number) => void;
}

/** Anular un retiro de saldo (sólo administración): el dinero vuelve al saldo a favor. */
export const VoidWithdrawalModal: React.FC<Props> = ({ withdrawalId, amount, onClose, onVoided }) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      const result = await balanceWithdrawalsService.void(withdrawalId, reason.trim());
      onVoided(result.accountBalance);
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo anular el retiro. Inténtelo de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={true} title="Anular retiro de saldo" onClose={saving ? () => undefined : onClose} size="small">
      <div style={{ padding: '4px 0' }}>
        {error && <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{error}</div>}
        <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', margin: '0 0 var(--spacing-md)', lineHeight: 1.5 }}>
          Los <strong style={{ color: 'var(--color-text-primary)' }}>{soles(amount)}</strong> vuelven al saldo a favor del
          paciente. Use esto sólo si el retiro se registró por error (el dinero no se entregó o el monto estaba mal).
        </p>
        <label
          htmlFor="void-withdrawal-reason"
          style={{ display: 'block', fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--spacing-sm)' }}
        >
          Por qué se anula
        </label>
        <textarea
          id="void-withdrawal-reason"
          className="adet-note-textarea"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={2}
          disabled={saving}
        />
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 'var(--spacing-lg)' }}>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
          <Button variant="danger" onClick={submit} disabled={saving || reason.trim() === ''}>
            {saving ? 'Procesando…' : 'Anular retiro'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
