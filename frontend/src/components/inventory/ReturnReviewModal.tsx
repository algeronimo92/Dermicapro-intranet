import { AlertTriangle } from 'lucide-react';
import { Modal } from '../Modal';
import { RETURN_REASON_LABELS, formatDateOnly, type SupplierReturnReason } from '../../services/inventory.service';
import type { ReturnReviewLine } from './ReturnRules';
import '../../styles/inventory-returns.css';

interface ReturnReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  lines: ReturnReviewLine[];
  returnDate: string;
  generalReason: SupplierReturnReason;
  supplierName: string;
  note: string;
  saving: boolean;
  error: string | null;
}

/**
 * «Revisar y registrar»: una devolución no se edita ni se borra después, así
 * que antes de restar el stock se muestra qué sale de cada producto y cuánto
 * queda.
 */
export function ReturnReviewModal({
  isOpen, onClose, onConfirm, lines, returnDate, generalReason, supplierName, note, saving, error,
}: ReturnReviewModalProps) {
  const units = lines.reduce((sum, l) => sum + l.quantity, 0);
  const emptied = lines.filter(l => l.emptiesStock).length;

  return (
    <Modal isOpen={isOpen} onClose={() => { if (!saving) onClose(); }} title="Revisar y registrar devolución" size="medium">
      <p className="return-review__summary">
        Se devuelven <strong>{units}</strong> unidad(es) de <strong>{lines.length}</strong> producto(s)
        {supplierName.trim() ? <> a <strong>{supplierName.trim()}</strong></> : null}, con fecha {formatDateOnly(`${returnDate}T00:00:00.000Z`)}.
        Motivo general: {RETURN_REASON_LABELS[generalReason]}.
      </p>

      <ul className="return-review__list">
        {lines.map(l => (
          <li key={l.productId} className={l.emptiesStock ? 'is-warning' : undefined}>
            <span className="return-review__product">
              <span className="return-review__name">{l.name}</span>
              <span className="return-review__meta">
                {[l.detail, l.reason !== generalReason && RETURN_REASON_LABELS[l.reason]].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="return-review__numbers">
              {l.stock} → <strong>{l.after}</strong> <span className="count-diff is-shortage">(−{l.quantity})</span>
              {l.emptiesStock && <span className="return-review__flag">Queda en 0</span>}
            </span>
          </li>
        ))}
      </ul>

      {emptied > 0 && (
        <p className="return-review__hint">
          <AlertTriangle size={16} aria-hidden /> {emptied === 1 ? 'Un producto queda' : `${emptied} productos quedan`} sin stock. Revisa que la cantidad sea la correcta.
        </p>
      )}
      {note.trim() && <p className="return-review__note">Nota: {note.trim()}</p>}

      <p className="return-review__final">
        <strong>Después no se puede modificar ni borrar.</strong> Si devolviste de menos, podrás registrar otra devolución con lo que falte.
      </p>

      {error && <div className="alert alert-error return-review__error" role="alert">{error}</div>}

      <div className="modal-actions return-modal__actions">
        <button type="button" className="action-btn secondary" onClick={onClose} disabled={saving}>
          Volver y corregir
        </button>
        <button type="button" className="action-btn primary" onClick={onConfirm} disabled={saving}>
          {saving ? 'Registrando...' : 'Registrar devolución'}
        </button>
      </div>
    </Modal>
  );
}
