import React, { useState, useEffect, useRef } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { CameraCapture } from './CameraCapture';
import { ImageViewer } from './ImageViewer';
import { PaymentOrder, PaymentMethod } from '../types';
import { paymentOrdersService } from '../services/paymentOrders.service';
import { orderFigures } from '../utils/paymentOrderBalance';
import '../styles/register-payment.css';

interface RegisterPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  paymentOrder: PaymentOrder;
  patientId: string;
  patientBalance?: number;
  onSuccess: (updated: PaymentOrder) => void;
}

const PAYMENT_METHODS: { value: PaymentMethod; label: string; icon: string }[] = [
  { value: PaymentMethod.yape,     label: 'Yape',         icon: '📲' },
  { value: PaymentMethod.plin,     label: 'Plin',         icon: '📱' },
  { value: PaymentMethod.cash,     label: 'Efectivo',     icon: '💵' },
  { value: PaymentMethod.transfer, label: 'Transferencia',icon: '🏦' },
  { value: PaymentMethod.card,     label: 'Tarjeta',      icon: '💳' },
];

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_RECEIPTS = 3;

export const RegisterPaymentModal: React.FC<RegisterPaymentModalProps> = ({
  isOpen,
  onClose,
  paymentOrder,
  patientId,
  patientBalance = 0,
  onSuccess,
}) => {
  const totalAmount    = Number(paymentOrder.totalAmount || 0);
  // Pagado y pendiente con la cuenta única (sin pagos anulados).
  const { totalPaid: paidSoFar, balance: pendingAmount } = orderFigures(paymentOrder);

  const [amount, setAmount]           = useState('');
  const [method, setMethod]           = useState<PaymentMethod>(PaymentMethod.yape);
  const [notes, setNotes]             = useState('');
  const [receiptFiles, setReceiptFiles] = useState<File[]>([]);
  const [receiptPreviews, setReceiptPreviews] = useState<string[]>([]);
  const [saving, setSaving]           = useState(false);
  const [uploadStep, setUploadStep]   = useState<'idle' | 'paying' | 'uploading'>('idle');
  const [error, setError]             = useState<string | null>(null);
  const [amountError, setAmountError] = useState('');
  const [fileError, setFileError]     = useState('');
  const [showCamera, setShowCamera]   = useState(false);
  const [lightbox, setLightbox]       = useState(false);
  const [useCredit, setUseCredit]     = useState(false);
  const [creditAmount, setCreditAmount] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const maxCredit = Math.min(patientBalance, pendingAmount);

  useEffect(() => {
    if (isOpen) {
      setAmount(pendingAmount.toFixed(2));
      setMethod(PaymentMethod.yape);
      setNotes('');
      setReceiptFiles([]);
      setReceiptPreviews([]);
      setError(null);
      setAmountError('');
      setFileError('');
      setUploadStep('idle');
      const hasCredit = patientBalance > 0;
      setUseCredit(hasCredit);
      setCreditAmount(Math.min(patientBalance, pendingAmount).toFixed(2));
    }
  }, [isOpen]);

  const validateAmount = (val: string) => {
    const num = parseFloat(val);
    if (!val || isNaN(num) || num <= 0) {
      setAmountError('Ingresa un monto valido mayor a 0');
      return false;
    }
    if (num > pendingAmount + 0.01) {
      setAmountError(`El monto no puede superar el pendiente (S/. ${pendingAmount.toFixed(2)})`);
      return false;
    }
    setAmountError('');
    return true;
  };

  const handleFilesAdd = (incoming: File[]) => {
    setFileError('');
    const remaining = MAX_RECEIPTS - receiptFiles.length;
    if (remaining <= 0) {
      setFileError(`Maximo ${MAX_RECEIPTS} comprobantes permitidos`);
      return;
    }
    const toAdd: File[] = [];
    for (const file of incoming.slice(0, remaining)) {
      const allowed = file.type.startsWith('image/') || file.type === 'application/pdf';
      if (!allowed) { setFileError('Solo se permiten imagenes (JPG, PNG, WebP) o PDF'); return; }
      if (file.size > MAX_FILE_SIZE) { setFileError('El archivo no debe superar los 5 MB'); return; }
      toAdd.push(file);
    }
    if (toAdd.length === 0) return;
    setReceiptFiles(prev => [...prev, ...toAdd]);
    toAdd.forEach(file => {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = e => setReceiptPreviews(prev => [...prev, e.target?.result as string]);
        reader.readAsDataURL(file);
      } else {
        setReceiptPreviews(prev => [...prev, '']);
      }
    });
  };

  const removeReceiptFile = (index: number) => {
    setReceiptFiles(prev => prev.filter((_, i) => i !== index));
    setReceiptPreviews(prev => prev.filter((_, i) => i !== index));
    setFileError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const dropped = e.dataTransfer.files;
    if (dropped?.length) handleFilesAdd(Array.from(dropped));
  };

  const handleSubmit = async () => {
    if (!validateAmount(amount)) return;
    try {
      setSaving(true);
      setError(null);
      setUploadStep('paying');

      const parsedAmount = parseFloat(amount);
      const creditAmt  = useCredit ? Math.min(parseFloat(creditAmount) || 0, maxCredit, parsedAmount) : 0;
      const regularAmt = parsedAmount - creditAmt;
      let lastPaymentOrder = paymentOrder;
      let lastPaymentId = '';

      if (creditAmt > 0) {
        const res = await paymentOrdersService.registerPayment({
          patientId,
          paymentOrderId: paymentOrder.id,
          amountPaid: creditAmt,
          paymentMethod: PaymentMethod.account_credit,
          notes: notes.trim() || undefined,
        });
        lastPaymentOrder = res.paymentOrder;
        lastPaymentId    = res.paymentId;
      }

      if (regularAmt > 0.005) {
        const res = await paymentOrdersService.registerPayment({
          patientId,
          paymentOrderId: paymentOrder.id,
          amountPaid: regularAmt,
          paymentMethod: method,
          notes: notes.trim() || undefined,
        });
        lastPaymentOrder = res.paymentOrder;
        lastPaymentId    = res.paymentId;
      }

      if (receiptFiles.length > 0 && lastPaymentId) {
        setUploadStep('uploading');
        await paymentOrdersService.uploadReceipt(lastPaymentId, receiptFiles);
      }

      onSuccess(lastPaymentOrder);
      onClose();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Error al registrar el pago');
    } finally {
      setSaving(false);
      setUploadStep('idle');
    }
  };

  const amountNum    = parseFloat(amount) || 0;
  const creditAmt    = useCredit ? Math.min(parseFloat(creditAmount) || 0, maxCredit, amountNum) : 0;
  const regularAmt   = Math.max(0, amountNum - creditAmt);
  const coversFull   = creditAmt >= amountNum - 0.005;
const [showPartial, setShowPartial] = React.useState(false);

  const pctPaid = totalAmount > 0 ? Math.min((paidSoFar / totalAmount) * 100, 100) : 0;
  const newPct  = totalAmount > 0
    ? Math.min(((paidSoFar + (parseFloat(amount) || 0)) / totalAmount) * 100, 100)
    : 0;

  const savingLabel = uploadStep === 'uploading'
    ? 'Subiendo comprobante…'
    : uploadStep === 'paying'
    ? 'Registrando pago…'
    : 'Registrar Pago';

  const formatFileSize = (size: number) => {
    if (size / 1024 > 999) return (size / 1024 / 1024).toFixed(1) + ' MB';
    return (size / 1024).toFixed(0) + ' KB';
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Registrar pago">
      <div className="regpay">

        {error && <div className="alert alert-error" role="alert">{error}</div>}

        {/* ── Resumen de la orden de pago ── */}
        <div className="regpay-summary">
          <div className="regpay-eyebrow">Orden de pago #{paymentOrder.id.slice(0, 8).toUpperCase()}</div>

          <div className="regpay-summary__figures">
            <div className="regpay-figure">
              <div className="regpay-figure__label">Total</div>
              <div className="regpay-figure__value">S/ {totalAmount.toFixed(2)}</div>
            </div>
            <div className="regpay-figure">
              <div className="regpay-figure__label">Pagado</div>
              <div className="regpay-figure__value regpay-figure__value--paid">S/ {paidSoFar.toFixed(2)}</div>
            </div>
            <div className="regpay-figure">
              <div className="regpay-figure__label">Pendiente</div>
              <div className="regpay-figure__value regpay-figure__value--pending">S/ {pendingAmount.toFixed(2)}</div>
            </div>
          </div>

          <div className="regpay-progress">
            <div className="regpay-progress__labels">
              <span>Progreso actual</span>
              <span>{pctPaid.toFixed(0)}% → <strong>{newPct.toFixed(0)}%</strong></span>
            </div>
            <div className="regpay-progress__track" role="img" aria-label={`Pagado ${pctPaid.toFixed(0)}%, con este pago ${newPct.toFixed(0)}%`}>
              <div className="regpay-progress__paid" style={{ width: `${pctPaid}%` }} />
              {parseFloat(amount) > 0 && (
                <div className="regpay-progress__new" style={{ left: `${pctPaid}%`, width: `${newPct - pctPaid}%` }} />
              )}
            </div>
          </div>
        </div>

        {/* ── Saldo a favor ── */}
        {patientBalance > 0 && (
          <button
            type="button"
            role="switch"
            aria-checked={useCredit}
            onClick={() => setUseCredit(v => !v)}
            className={`regpay-credit${useCredit ? ' is-on' : ''}`}
          >
            <span className="regpay-credit__text">
              <span aria-hidden>💰</span>
              <span className="regpay-credit__title">Usar saldo a favor</span>
              <span className="regpay-credit__amount">
                {useCredit && creditAmt < patientBalance
                  ? `Aplicando S/ ${creditAmt.toFixed(2)} de S/ ${patientBalance.toFixed(2)}`
                  : `S/ ${patientBalance.toFixed(2)} disponibles`}
              </span>
            </span>
            <span className="regpay-switch" aria-hidden><span className="regpay-switch__knob" /></span>
          </button>
        )}

        {/* ── Cobrar al paciente ── */}
        <div className={`regpay-charge${coversFull ? ' is-covered' : ''}`}>
          {coversFull ? (
            <div className="regpay-charge__covered">
              <div className="regpay-eyebrow">Sin cobro al paciente</div>
              <div className="regpay-charge__amount">S/ 0.00</div>
              <div className="regpay-charge__note">Cubierto al 100% con saldo a favor</div>
            </div>
          ) : (
            <div>
              <div className="regpay-eyebrow">Cobrar al paciente</div>
              <div className="regpay-charge__row">
                <span className="regpay-charge__currency">S/</span>
                <span className="regpay-charge__amount">
                  {regularAmt > 0 ? regularAmt.toFixed(2) : amountNum.toFixed(2)}
                </span>
              </div>

              {useCredit && creditAmt > 0 && (
                <div className="regpay-charge__breakdown">
                  <span>Total orden: S/ {amountNum.toFixed(2)}</span>
                  <span className="regpay-charge__credit">− S/ {creditAmt.toFixed(2)} de saldo</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Pago parcial (colapsable) ── */}
        <div>
          <button
            type="button"
            aria-expanded={showPartial}
            onClick={() => {
              setShowPartial(v => !v);
              if (showPartial) { setAmount(pendingAmount.toFixed(2)); setAmountError(''); }
            }}
            className={`regpay-toggle${showPartial ? ' is-open' : ''}`}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
              <path d="M4 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            {showPartial ? 'Cancelar pago parcial' : 'Registrar pago parcial'}
          </button>

          {showPartial && (
            <div className="regpay-partial">
              <label htmlFor="regpay-amount" className="sr-only">Monto del pago parcial</label>
              <div className="regpay-partial__field">
                <span className="regpay-partial__prefix" aria-hidden>S/</span>
                <input
                  id="regpay-amount"
                  type="number"
                  inputMode="decimal"
                  value={amount}
                  min="0.01"
                  step="0.01"
                  max={pendingAmount}
                  onChange={e => { setAmount(e.target.value); if (amountError) validateAmount(e.target.value); }}
                  onBlur={e => validateAmount(e.target.value)}
                  aria-invalid={!!amountError}
                  aria-describedby={amountError ? 'regpay-amount-error' : undefined}
                  className={`regpay-partial__input${amountError ? ' has-error' : ''}`}
                />
              </div>
              {amountError && <p id="regpay-amount-error" className="regpay-error">{amountError}</p>}
              <div className="regpay-partial__presets">
                {[25, 50, 75, 100].map(pct => {
                  const val = (pendingAmount * pct / 100).toFixed(2);
                  return (
                    <button
                      key={pct}
                      type="button"
                      aria-pressed={amount === val}
                      onClick={() => { setAmount(val); setAmountError(''); }}
                      className={`regpay-chip${amount === val ? ' is-selected' : ''}`}
                    >
                      {pct === 100 ? 'Total' : `${pct}%`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* ── Método de pago (oculto si el saldo cubre todo) ── */}
        {!coversFull && (
          <fieldset className="regpay-fieldset">
            <legend className="regpay-label">
              Método de pago
              {useCredit && creditAmt > 0 && <span className="regpay-label__aside"> · para S/ {regularAmt.toFixed(2)}</span>}
            </legend>
            <div className="regpay-methods">
              {PAYMENT_METHODS.map(m => (
                <button
                  key={m.value}
                  type="button"
                  aria-pressed={method === m.value}
                  onClick={() => setMethod(m.value)}
                  className={`regpay-method${method === m.value ? ' is-selected' : ''}`}
                >
                  <span className="regpay-method__icon" aria-hidden>{m.icon}</span>
                  {m.label}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {/* ── Comprobante (solo si hay pago con un método externo) ── */}
        {!coversFull && (
          <div>
            <div className="regpay-label">
              Comprobante <span className="regpay-label__aside">(opcional)</span>
            </div>

            <input ref={fileInputRef} type="file" accept="image/*,application/pdf" multiple hidden
              onChange={e => { const selected = e.target.files; if (selected?.length) handleFilesAdd(Array.from(selected)); if (fileInputRef.current) fileInputRef.current.value = ''; }} />

            {receiptFiles.length > 0 ? (
              <div className="regpay-receipts">
                <div className="regpay-receipts__grid" style={{ gridTemplateColumns: `repeat(${Math.min(receiptFiles.length, 3)}, 1fr)` }}>
                  {receiptFiles.map((file, idx) => (
                    <div key={idx} className="regpay-receipt">
                      {receiptPreviews[idx] ? (
                        <button type="button" onClick={() => setLightbox(true)} className="regpay-receipt__open" aria-label={`Ver comprobante ${idx + 1}`}>
                          <img src={receiptPreviews[idx]} alt="" />
                        </button>
                      ) : (
                        <div className="regpay-receipt__file">
                          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden>
                            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                            <path d="M14 2v6h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                          </svg>
                          <span className="regpay-receipt__name">{file.name}</span>
                        </div>
                      )}
                      <span className="regpay-receipt__size">{formatFileSize(file.size)}</span>
                      <button type="button" onClick={() => removeReceiptFile(idx)} className="regpay-receipt__remove" aria-label={`Quitar comprobante ${idx + 1}`}>
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden>
                          <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>

                <div className="regpay-receipts__footer">
                  <span className="regpay-hint">{receiptFiles.length} de {MAX_RECEIPTS} comprobantes</span>
                  {receiptFiles.length < MAX_RECEIPTS && (
                    <div className="regpay-receipts__more">
                      <button type="button" onClick={() => fileInputRef.current?.click()} className="regpay-chip regpay-chip--icon">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
                          <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
                        </svg>
                        Agregar archivo
                      </button>
                      <button type="button" onClick={() => setShowCamera(true)} className="regpay-chip regpay-chip--icon">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
                          <path d="M23 7l-7 5 7 5V7z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                          <rect x="1" y="5" width="15" height="14" rx="2" stroke="currentColor" strokeWidth="2"/>
                        </svg>
                        Tomar foto
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="regpay-upload">
                <button type="button" className="upload-receipt-button"
                  onClick={() => fileInputRef.current?.click()} onDragOver={e => e.preventDefault()} onDrop={handleDrop}>
                  <svg className="upload-icon" width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden>
                    <path d="M16 6v14M16 6l-6 6M16 6l6 6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                    <path d="M6 24h20" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
                  </svg>
                  <span className="upload-label">Subir archivo</span>
                  <span className="upload-hint">Galería: arrastra o haz clic</span>
                </button>
                <button type="button" className="upload-receipt-button" onClick={() => setShowCamera(true)}>
                  <svg className="upload-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden>
                    <path d="M23 7l-7 5 7 5V7z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    <rect x="1" y="5" width="15" height="14" rx="2" stroke="currentColor" strokeWidth="2"/>
                  </svg>
                  <span className="upload-label">Tomar foto</span>
                  <span className="upload-hint">Usar cámara</span>
                </button>
              </div>
            )}
            {fileError && <p className="regpay-error" role="alert">{fileError}</p>}
          </div>
        )}

        {/* ── Notas opcionales ── */}
        <div>
          <label htmlFor="regpay-notes" className="regpay-label">
            Notas <span className="regpay-label__aside">(opcional)</span>
          </label>
          <textarea id="regpay-notes" className="adet-note-textarea" value={notes} onChange={e => setNotes(e.target.value)}
            placeholder="Número de operación, referencia, observación..." rows={2} />
        </div>
      </div>

      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
        <Button variant="primary" onClick={handleSubmit} disabled={saving || !!amountError || !amount}>
          {savingLabel}
        </Button>
      </div>

      {showCamera && (
        <CameraCapture
          onClose={() => setShowCamera(false)}
          onCapture={file => { handleFilesAdd([file]); setShowCamera(false); }}
        />
      )}

      {lightbox && receiptPreviews.length > 0 && (
        <ImageViewer images={receiptPreviews.filter(p => !!p)} alt="Comprobante" onClose={() => setLightbox(false)} />
      )}
    </Modal>
  );
};
