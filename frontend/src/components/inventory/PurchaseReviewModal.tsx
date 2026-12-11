import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../Modal';
import { formatDateOnly, type InvoiceSummary, type Product } from '../../services/inventory.service';
import { disproportionReason, isDisproportionate } from './purchaseLines';

export interface ReviewLine {
  product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation' | 'stock' | 'targetStock'>;
  quantity: number;
}

interface PurchaseReviewModalProps {
  isOpen: boolean;
  lines: ReviewLine[];
  purchaseDate: string;
  invoice: Pick<InvoiceSummary, 'documentType' | 'issuerName'> | null;
  /** Líneas leídas de la factura que no se agregaron ni descartaron. */
  pendingReadCount: number;
  /** La compra está marcada como carga inicial del inventario. */
  initialLoad?: boolean;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
  onReviewPending: () => void;
}

/**
 * Último paso antes de registrar: una compra no se edita ni se borra, así que
 * se muestra qué stock va a quedar y se piden confirmar las cantidades que
 * parecen un error de tipeo (o «2 cajas» registradas como 200).
 */
export function PurchaseReviewModal(props: PurchaseReviewModalProps) {
  // El contenido se monta al abrir: las confirmaciones empiezan vacías cada vez.
  return (
    <Modal isOpen={props.isOpen} onClose={() => { if (!props.saving) props.onClose(); }} title="Revisar y registrar" size="medium">
      {props.isOpen && <ReviewContent {...props} />}
    </Modal>
  );
}

function ReviewContent({ lines, purchaseDate, invoice, pendingReadCount, initialLoad, saving, error, onClose, onConfirm, onReviewPending }: PurchaseReviewModalProps) {
  const [confirmed, setConfirmed] = useState<Set<string>>(new Set());
  const flagged = lines.filter(l => isDisproportionate({ stock: l.product.stock, quantity: l.quantity, targetStock: l.product.targetStock }));
  // Carga inicial sobre productos que ya tenían stock: lo más probable es que
  // se estén cargando dos veces (5 + 8 = 13 no lo detecta isDisproportionate).
  // Una sola confirmación para todo el grupo: una carga trae de 20 a 40 líneas.
  const alreadyStocked = initialLoad ? lines.filter(l => l.product.stock > 0 && l.quantity > 0) : [];
  const [sumConfirmed, setSumConfirmed] = useState(false);
  const unconfirmed = flagged.filter(l => !confirmed.has(l.product.id));
  const blocked = unconfirmed.length > 0 || (alreadyStocked.length > 0 && !sumConfirmed);
  const totalUnits = lines.reduce((sum, l) => sum + l.quantity, 0);

  const toggle = (id: string) => setConfirmed(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="purchase-review">
      {pendingReadCount > 0 && (
        <div className="alert alert-warning purchase-review__pending" role="alert">
          <AlertTriangle size={16} aria-hidden />
          <span>
            Quedan <strong>{pendingReadCount}</strong> línea(s) de la factura sin agregar ni descartar. Si llegaron, no
            sumarán stock.
          </span>
          <button type="button" className="action-btn secondary" onClick={onReviewPending} disabled={saving}>
            Revisarlas
          </button>
        </div>
      )}

      {alreadyStocked.length > 0 && (
        <div className="alert alert-warning purchase-review__stocked" role="alert">
          <AlertTriangle size={16} aria-hidden />
          <span>
            <strong>{alreadyStocked.length}</strong> producto(s) ya tenían stock y esta carga se les va a sumar (están marcados
            abajo). Si ya los habías cargado en otra compra, vuelve y quítalos.
          </span>
          <label htmlFor="review-sum-ok">
            <input id="review-sum-ok" type="checkbox" checked={sumConfirmed} onChange={(e) => setSumConfirmed(e.target.checked)} disabled={saving} />
            Sí, quiero sumarles esta cantidad
          </label>
        </div>
      )}

      <p>
        Compra del <strong>{formatDateOnly(`${purchaseDate}T00:00:00.000Z`)}</strong>
        {invoice ? <> con <strong>{invoice.documentType} de {invoice.issuerName}</strong></> : <> <strong>sin factura</strong></>}:{' '}
        {lines.length} producto(s), <strong>{totalUnits}</strong> unidad(es).
      </p>

      <ul className="purchase-review__list">
        {lines.map(l => {
          const isFlagged = flagged.includes(l);
          const isStocked = alreadyStocked.includes(l);
          const checkId = `review-ok-${l.product.id}`;
          return (
            <li key={l.product.id} className={isFlagged || isStocked ? 'is-flagged' : undefined}>
              <span className="purchase-review__name">
                {l.product.name}
                <span className="bulk-table__meta">{[l.product.brand, l.product.presentation].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="purchase-review__stock">
                {l.product.stock} → <strong>{l.product.stock + l.quantity}</strong>{' '}
                <span className="movement-qty--in">(+{l.quantity})</span>
              </span>
              {isFlagged && (
                <span className="purchase-review__flag">
                  <span>
                    {disproportionReason({ stock: l.product.stock, quantity: l.quantity, targetStock: l.product.targetStock })}
                  </span>
                  <label htmlFor={checkId}>
                    <input id={checkId} type="checkbox" checked={confirmed.has(l.product.id)} onChange={() => toggle(l.product.id)} disabled={saving} />
                    Sí, la cantidad es correcta
                  </label>
                </span>
              )}
            </li>
          );
        })}
      </ul>

      <p className="purchase-review__final">
        {initialLoad
          ? 'Después de registrarla, la compra no se puede modificar ni borrar. Si un número quedó alto, corrígelo con el conteo de hoy.'
          : 'Después de registrarla, la compra no se puede modificar ni borrar. Si una cantidad sale mal, se corrige con un conteo (si entró de más) o con otra compra por la diferencia (si entró de menos).'}
      </p>

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {unconfirmed.length > 0 && (
        <p className="read-line__problem" role="status">
          Confirma {unconfirmed.length === 1 ? 'la cantidad marcada' : `las ${unconfirmed.length} cantidades marcadas`} para registrar.
        </p>
      )}
      {unconfirmed.length === 0 && alreadyStocked.length > 0 && !sumConfirmed && (
        <p className="read-line__problem" role="status">
          Confirma arriba que quieres sumarles la cantidad a los productos que ya tenían stock.
        </p>
      )}

      <div className="modal-actions">
        <button type="button" className="action-btn secondary" onClick={onClose} disabled={saving}>Volver</button>
        <button type="button" className="action-btn primary" onClick={onConfirm} disabled={saving || blocked}>
          {saving ? 'Registrando...' : 'Registrar compra'}
        </button>
      </div>
    </div>
  );
}
