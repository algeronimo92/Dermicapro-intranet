import React, { useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { Payment } from '../types';
import { paymentsService } from '../services/payments.service';
import { apiErrorMessage } from '../utils/apiError';
import { paymentMethodLabel } from '../utils/paymentMethods';
import { formatDate } from '../utils/dateUtils';
import '../styles/payment-correction.css';

interface Props {
  payment: Payment;
  patientName?: string;
  onClose: () => void;
  onVoided: () => void;
}

/** Qué pasa con el dinero al anular, según de qué pago se trate. */
const consequences = (payment: Payment): string[] => {
  const lines: string[] = [];
  if (payment.paymentOrderId) {
    lines.push('La orden de pago vuelve a deber este monto.');
  }
  if (payment.paymentMethod === 'account_credit') {
    lines.push('Como se pagó con saldo a favor, el monto vuelve al saldo del paciente.');
  }
  if (payment.paymentType === 'account_credit' || payment.paymentType === 'reservation') {
    lines.push(
      `Se retira del saldo a favor del paciente lo que ${payment.paymentType === 'reservation' ? 'esta reserva' : 'esta recarga'} le sumó. Si ese saldo ya se usó, el pago no se puede anular.`,
    );
  }
  return lines;
};

/** Anular un pago (sólo administración): queda en el historial como anulado, con su motivo. */
export const VoidPaymentModal: React.FC<Props> = ({ payment, patientName, onClose, onVoided }) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      await paymentsService.voidPayment(payment.id, reason.trim());
      onVoided();
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo anular el pago. Inténtelo de nuevo.'));
      setSaving(false);
    }
  };

  const lines = consequences(payment);

  return (
    <Modal isOpen={true} title="Anular pago" onClose={saving ? () => undefined : onClose} size="small">
      <div className="paycorr">
        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <div className="paycorr-summary">
          <strong className="paycorr-summary__amount">S/ {Number(payment.amountPaid).toFixed(2)}</strong>
          <span className="paycorr-summary__meta">
            {paymentMethodLabel(payment.paymentMethod)} · {formatDate(payment.paymentDate)}
            {patientName && ` · ${patientName}`}
          </span>
        </div>

        <div className="paycorr-text">
          <p>El pago queda en el historial como anulado y deja de contar en lo cobrado.</p>
          {lines.map((line) => <p key={line}>{line}</p>)}
        </div>

        <div>
          <label htmlFor="void-payment-reason" className="paycorr-label">Por qué se anula</label>
          <textarea
            id="void-payment-reason"
            className="adet-note-textarea"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={2}
            disabled={saving}
          />
        </div>

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
          <Button variant="danger" onClick={submit} disabled={saving || reason.trim() === ''}>
            {saving ? 'Procesando…' : 'Anular pago'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
