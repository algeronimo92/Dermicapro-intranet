import { useId, useState } from 'react';
import { Modal } from '../Modal';
import {
  apiErrorMessage,
  inventoryService,
  RETURN_STATUS_LABELS,
  todayKey,
  type SupplierReturnFollowup,
  type SupplierReturnOutcome,
} from '../../services/inventory.service';
import '../../styles/inventory-returns.css';

const OUTCOMES: { value: SupplierReturnOutcome; hint: string }[] = [
  { value: 'replaced', hint: 'Lo que llega se registra en Compras: así suma al stock.' },
  { value: 'credit_note', hint: 'La nota de crédito se registra en Facturas.' },
  { value: 'rejected', hint: 'O nunca respondió.' },
];

interface ReturnFollowupModalProps {
  isOpen: boolean;
  onClose: () => void;
  returnId: string;
  onSaved: (followup: SupplierReturnFollowup) => void;
}

/**
 * Anotar qué respondió el proveedor. Es un registro aparte (la devolución no
 * se edita) y no mueve stock; si más tarde cambia la respuesta, se anota otra
 * y la última manda. La página lo monta al abrirlo: cada vez empieza vacío.
 */
export function ReturnFollowupModal({ isOpen, onClose, returnId, onSaved }: ReturnFollowupModalProps) {
  const id = useId();
  const [outcome, setOutcome] = useState<SupplierReturnOutcome | ''>('');
  const [followupDate, setFollowupDate] = useState(todayKey());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!outcome) return setError('Elige qué respondió el proveedor');
    if (!followupDate) return setError('Indica la fecha de la respuesta');
    setSaving(true);
    setError(null);
    try {
      const followup = await inventoryService.addSupplierReturnFollowup(returnId, {
        outcome, followupDate, note: note.trim() || undefined,
      });
      onSaved(followup);
      onClose();
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo anotar la respuesta. Revisa tu conexión e inténtalo de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={() => { if (!saving) onClose(); }} title="Anotar respuesta del proveedor" size="small">
      <fieldset className="return-followup__outcomes" disabled={saving}>
        <legend className="field-label">¿Qué respondió? *</legend>
        {OUTCOMES.map(o => (
          <label key={o.value} className={`return-followup__option${outcome === o.value ? ' is-selected' : ''}`}>
            <input
              type="radio" name={`${id}-outcome`} value={o.value} checked={outcome === o.value}
              onChange={() => { setOutcome(o.value); setError(null); }}
            />
            <span>
              <span className="return-followup__label">{RETURN_STATUS_LABELS[o.value]}</span>
              <span className="return-followup__hint">{o.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="return-followup__fields">
        <div>
          <label className="field-label" htmlFor={`${id}-date`}>Fecha de la respuesta *</label>
          <input
            id={`${id}-date`} type="date" value={followupDate} max={todayKey()}
            onChange={(e) => setFollowupDate(e.target.value)} className="filter-select-modern" disabled={saving}
          />
        </div>
        <div>
          <label className="field-label" htmlFor={`${id}-note`}>Nota (opcional)</label>
          <input
            id={`${id}-note`} type="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)}
            placeholder="Ej: repuso 4 de 6, nota de crédito F001-123" className="filter-select-modern" disabled={saving}
          />
        </div>
      </div>

      {error && <div className="alert alert-error return-review__error" role="alert">{error}</div>}

      <div className="modal-actions return-modal__actions">
        <button type="button" className="action-btn secondary" onClick={onClose} disabled={saving}>Cancelar</button>
        <button type="button" className="action-btn primary" onClick={save} disabled={saving}>
          {saving ? 'Guardando...' : 'Guardar respuesta'}
        </button>
      </div>
    </Modal>
  );
}
