import React, { useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { Payment, PaymentMethod, PaymentOrder } from '../types';
import { paymentsService } from '../services/payments.service';
import { apiErrorMessage } from '../utils/apiError';
import { orderFigures } from '../utils/paymentOrderBalance';
import { PAYMENT_METHOD_ICONS, PAYMENT_METHOD_LABELS, paymentMethodLabel } from '../utils/paymentMethods';
import '../styles/register-payment.css';
import '../styles/payment-correction.css';

interface Props {
  payment: Payment;
  paymentOrder: PaymentOrder;
  onClose: () => void;
  onCorrected: () => void;
}

/** Un pago corregido nunca es con saldo a favor: ese se anula y se registra de nuevo. */
const METHODS: PaymentMethod[] = [
  PaymentMethod.yape, PaymentMethod.plin, PaymentMethod.cash, PaymentMethod.transfer, PaymentMethod.card,
];

const cents = (value: number) => Math.round(value * 100);
const soles = (amount: number) => `S/ ${amount.toFixed(2)}`;

/**
 * Corregir un pago de una orden (sólo administración): el monto o el método se
 * registraron mal. El servidor anula el pago equivocado y registra el correcto
 * en una sola operación.
 */
export const CorrectPaymentModal: React.FC<Props> = ({ payment, paymentOrder, onClose, onCorrected }) => {
  const originalAmount = Number(payment.amountPaid);
  // Lo que la orden debe sin este pago. Con el total y lo pagado sin recortar:
  // en una orden pagada de más, «saldo 0» daría un tope mayor al que acepta la API.
  const maxAmount = Math.max(
    0,
    cents(Number(paymentOrder.totalAmount)) - cents(orderFigures(paymentOrder).totalPaid) + cents(originalAmount),
  ) / 100;

  const [amount, setAmount] = useState(originalAmount.toFixed(2));
  const [method, setMethod] = useState<PaymentMethod>(payment.paymentMethod);
  const [notes, setNotes] = useState(payment.notes ?? '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = amount.trim();
  const parsed = Number(typed);
  let amountError = '';
  if (typed === '' || !Number.isFinite(parsed) || parsed <= 0) amountError = 'Escriba un monto mayor que cero.';
  else if (!/^\d+(\.\d{1,2})?$/.test(typed)) amountError = 'El monto lleva como máximo dos decimales.';
  else if (cents(parsed) > cents(maxAmount)) amountError = `El monto no puede pasar de ${soles(maxAmount)}, que es lo que la orden debe sin este pago.`;

  const unchanged = !amountError && cents(parsed) === cents(originalAmount) && method === payment.paymentMethod;
  const canSubmit = !saving && !amountError && !unchanged && reason.trim() !== '';

  const submit = async () => {
    if (!canSubmit) return;
    try {
      setSaving(true);
      setError(null);
      await paymentsService.correctPayment(payment.id, {
        reason: reason.trim(),
        amountPaid: parsed,
        paymentMethod: method,
        notes: notes.trim(),
      });
      onCorrected();
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo corregir el pago. Inténtelo de nuevo.'));
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={true} title="Corregir pago" onClose={saving ? () => undefined : onClose} size="small">
      <div className="paycorr">
        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <div className="paycorr-text">
          <p>
            El pago equivocado queda en el historial como anulado y el corregido conserva la fecha y los
            comprobantes del original.
          </p>
        </div>

        <div>
          <label htmlFor="correct-payment-amount" className="paycorr-label">Monto correcto</label>
          <div className="regpay-partial__field">
            <span className="regpay-partial__prefix" aria-hidden>S/</span>
            <input
              id="correct-payment-amount"
              type="number"
              inputMode="decimal"
              value={amount}
              min="0.01"
              step="0.01"
              max={maxAmount}
              onChange={(e) => setAmount(e.target.value)}
              disabled={saving}
              aria-invalid={!!amountError}
              aria-describedby={amountError ? 'correct-payment-amount-error' : undefined}
              className={`regpay-partial__input${amountError ? ' has-error' : ''}`}
            />
          </div>
          {amountError && <p id="correct-payment-amount-error" className="regpay-error" role="alert">{amountError}</p>}
        </div>

        <fieldset className="regpay-fieldset" disabled={saving}>
          <legend className="paycorr-label">Método correcto</legend>
          <div className="regpay-methods">
            {METHODS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={method === value}
                onClick={() => setMethod(value)}
                className={`regpay-method${method === value ? ' is-selected' : ''}`}
              >
                <span className="regpay-method__icon" aria-hidden>{PAYMENT_METHOD_ICONS[value]}</span>
                {PAYMENT_METHOD_LABELS[value]}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="paycorr-change" aria-live="polite">
          <span className="paycorr-change__before">
            {soles(originalAmount)} · {paymentMethodLabel(payment.paymentMethod)}
          </span>
          <span aria-hidden>→</span>
          <span className="sr-only">pasa a</span>
          <strong className="paycorr-change__after">
            {amountError ? '—' : `${soles(parsed)} · ${PAYMENT_METHOD_LABELS[method]}`}
          </strong>
          {unchanged && <span className="paycorr-change__note">Cambie el monto o el método para corregir.</span>}
        </div>

        <div>
          <label htmlFor="correct-payment-notes" className="paycorr-label">
            Notas <span className="regpay-label__aside">(opcional)</span>
          </label>
          <textarea
            id="correct-payment-notes"
            className="adet-note-textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            disabled={saving}
          />
        </div>

        <div>
          <label htmlFor="correct-payment-reason" className="paycorr-label">Por qué se corrige</label>
          <textarea
            id="correct-payment-reason"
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
          <Button variant="primary" onClick={submit} disabled={!canSubmit}>
            {saving ? 'Procesando…' : 'Corregir pago'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
