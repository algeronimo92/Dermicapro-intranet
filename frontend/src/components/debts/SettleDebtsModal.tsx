import { useEffect, useId, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../Modal';
import { Button } from '../Button';
import { Select } from '../Select';
import {
  debtsService, type SettleMethod, type SettlementPreview, type SettlementResult,
} from '../../services/debts.service';
import { apiErrorMessage } from '../../utils/apiError';
import { money, plural } from '../../utils/debtTexts';
import { PAYMENT_METHOD_LABELS } from '../../utils/paymentMethods';
import '../../styles/appointment-action-modal.css';

const METHODS: SettleMethod[] = ['cash', 'card', 'transfer', 'yape', 'plin'];
const METHOD_OPTIONS = [
  { value: '', label: 'Elige cómo se cobró' },
  ...METHODS.map((value) => ({ value, label: PAYMENT_METHOD_LABELS[value] })),
];
const NOTE_MAX = 500;

interface Props {
  patientIds: string[];
  onClose: () => void;
  onSettled: (result: SettlementResult) => void;
}

/**
 * Marcar como pagado todo lo que deben los pacientes elegidos (sólo administración).
 * Dos pasos para no equivocarse: primero se revisa a quiénes y cuánto, después se
 * vuelve a confirmar marcando una casilla. Los pagos son reales: entran en la caja de hoy.
 */
export function SettleDebtsModal({ patientIds, onClose, onSettled }: Props) {
  const describedBy = useId();
  const noteId = useId();
  const sureId = useId();
  const [preview, setPreview] = useState<SettlementPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [method, setMethod] = useState<SettleMethod | ''>('');
  const [note, setNote] = useState('');
  const [step, setStep] = useState<'review' | 'confirm'>('review');
  const [sure, setSure] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    debtsService.previewSettle(patientIds)
      .then((data) => { if (!cancelled) { setPreview(data); setError(null); } })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo calcular cuánto deben. Vuelve a intentar.')); });
    return () => { cancelled = true; };
  }, [patientIds, attempt]);

  // Los montos cambiaron mientras se confirmaba: se vuelve a revisar con los de ahora.
  const reviewAgain = () => {
    setPreview(null);
    setStep('review');
    setSure(false);
    setAttempt((n) => n + 1);
  };

  const submit = async () => {
    if (!preview || !method || !sure) return;
    try {
      setSaving(true);
      setError(null);
      onSettled(await debtsService.settle({
        patientIds: preview.patients.map((p) => p.patient.id),
        paymentMethod: method,
        note: note.trim(),
        expectedTotal: preview.total,
      }));
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      setError(apiErrorMessage(err, 'No se pudo guardar. No se registró ningún pago; vuelve a intentar.'));
      setSaving(false);
      if (status === 409) reviewAgain();
    }
  };

  const count = preview?.patients.length ?? 0;
  const people = plural(count, 'paciente', 'pacientes');
  const payments = preview ? plural(preview.payments, 'pago', 'pagos') : '';
  const newOrders = preview?.patients.filter((p) => p.createsOrder).length ?? 0;

  return (
    <Modal
      isOpen={true}
      title={step === 'review' ? 'Marcar como pagado' : 'Confirma otra vez'}
      onClose={saving ? () => undefined : onClose}
      size="medium"
      describedBy={describedBy}
      dismissible={false}
    >
      <div className="aptact debts-settle">
        {!preview && !error && <p id={describedBy} className="aptact-lead">Calculando cuánto deben…</p>}

        {preview && count === 0 && (
          <p id={describedBy} className="aptact-lead">Los pacientes elegidos ya no deben nada.</p>
        )}

        {preview && count > 0 && step === 'review' && (
          <>
            <div id={describedBy} className="aptact-intro">
              <p className="aptact-lead">
                Se registrará el pago completo de lo que {count === 1 ? 'debe' : 'deben'} {people}: {money(preview.total)}.
              </p>
            </div>
            {preview.withoutDebt > 0 && (
              <p className="debts-settle__note">
                {plural(preview.withoutDebt, 'paciente elegido ya no debe', 'pacientes elegidos ya no deben')} nada y no se incluye.
              </p>
            )}
            <ul className="debts-settle__list" aria-label="Pacientes que se marcarán como pagados">
              {preview.patients.map((p) => (
                <li key={p.patient.id}>
                  <span className="debts-settle__who">
                    {p.patient.firstName} {p.patient.lastName}
                    <span className="debts-settle__dni">DNI {p.patient.dni}</span>
                  </span>
                  <span className="debts-settle__amount">{money(p.debt)}</span>
                </li>
              ))}
            </ul>
            <p className="debts-settle__total">
              <span>Total</span>
              <strong>{money(preview.total)}</strong>
            </p>
            <Select
              label="Método de pago"
              options={METHOD_OPTIONS}
              value={method}
              onChange={(e) => setMethod(e.target.value as SettleMethod | '')}
            />
            <label htmlFor={noteId} className="debts-settle__field">
              <span className="field-label">Nota (opcional)</span>
              <textarea
                id={noteId}
                className="debts-settle__textarea"
                rows={2}
                maxLength={NOTE_MAX}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Por ejemplo: pagos antiguos que no se registraron"
              />
            </label>
          </>
        )}

        {preview && count > 0 && step === 'confirm' && method && (
          <>
            <div id={describedBy} className="debts-settle__warning">
              <AlertTriangle size={20} strokeWidth={2} aria-hidden="true" />
              <p>
                Vas a registrar <strong>{payments}</strong> por <strong>{money(preview.total)}</strong> en{' '}
                <strong>{PAYMENT_METHOD_LABELS[method]}</strong>, de {people}, con fecha de hoy.
              </p>
            </div>
            <ul className="aptact-text">
              <li>Son pagos de verdad: entran en la caja de hoy, en Pagos y en Analíticas como dinero cobrado.</li>
              <li>{count === 1 ? 'El paciente deja' : 'Los pacientes dejan'} de aparecer en Deudas.</li>
              <li>Las comisiones de esos tratamientos quedan listas para aprobarse si la cita ya fue atendida.</li>
              {newOrders > 0 && (
                <li>
                  A {plural(newOrders, 'paciente', 'pacientes')} se le creará una orden de pago por tratamientos que todavía no la tenían.
                </li>
              )}
              <li>Si te equivocas, cada pago se anula uno por uno desde Pagos.</li>
            </ul>
            <label htmlFor={sureId} className="debts-settle__sure">
              <input
                id={sureId}
                type="checkbox"
                checked={sure}
                disabled={saving}
                onChange={(e) => setSure(e.target.checked)}
              />
              <span>Revisé la lista y quiero marcar como pagado a {people} por {money(preview.total)}.</span>
            </label>
          </>
        )}

        {error && (
          <p className="debts-settle__error" role="alert">
            <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
            <span>{error}</span>
            {!preview && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>
                Reintentar
              </button>
            )}
          </p>
        )}

        <div className="modal-actions">
          {step === 'review' || count === 0 ? (
            <>
              <Button variant="secondary" onClick={onClose} autoFocus>{count === 0 && preview ? 'Cerrar' : 'Cancelar'}</Button>
              {count > 0 && (
                <Button variant="primary" onClick={() => { setError(null); setStep('confirm'); }} disabled={!method}>
                  Continuar
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => { setStep('review'); setSure(false); }} disabled={saving}>Volver</Button>
              <Button variant="primary" onClick={submit} disabled={saving || !sure}>
                {saving ? 'Guardando…' : `Sí, marcar como pagado ${preview ? money(preview.total) : ''}`}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
