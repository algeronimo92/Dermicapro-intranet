import { Modal } from '../Modal';
import { Button } from '../Button';
import { formatCents, lineTotalCents, toCents } from '../../utils/productSaleMath';
import { paymentMethodLabel } from '../../utils/paymentMethods';

export interface SaleReviewData {
  lines: { productId: string; name: string; detail: string; unitPrice: number; quantity: number }[];
  totalCents: number;
  payments: { method: string; cents: number }[];
  customer: string | null;
  sellerName: string;
  commissionPerUnit: number;
  note: string;
}

interface Props {
  isOpen: boolean;
  data: SaleReviewData;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * Último paso antes de vender: muestra exactamente qué se descuenta del stock,
 * cuánto se cobra y con qué. Una venta no se edita; sólo se anula.
 */
export function SaleReviewModal({ isOpen, data, saving, error, onClose, onConfirm }: Props) {
  const units = data.lines.reduce((sum, l) => sum + l.quantity, 0);
  const commissionCents = toCents(data.commissionPerUnit) * units;
  return (
    <Modal isOpen={isOpen} onClose={() => { if (!saving) onClose(); }} title="Revisar y registrar la venta" size="medium">
      <div className="sale-review">
        <ul className="sale-review__list">
          {data.lines.map(l => (
            <li key={l.productId}>
              <span className="sale-review__name">
                {l.name}
                {l.detail && <span className="sale-muted">{l.detail}</span>}
              </span>
              <span className="sale-num">{l.quantity} × {formatCents(toCents(l.unitPrice))}</span>
              <strong className="sale-num">{formatCents(lineTotalCents(l))}</strong>
            </li>
          ))}
        </ul>

        <dl className="sale-review__facts">
          <div><dt>Total</dt><dd className="sale-review__total">{formatCents(data.totalCents)}</dd></div>
          <div>
            <dt>Cobrado con</dt>
            <dd>{data.payments.map(p => `${paymentMethodLabel(p.method)} ${formatCents(p.cents)}`).join(' · ')}</dd>
          </div>
          <div><dt>Cliente</dt><dd>{data.customer ?? 'Sin cliente'}</dd></div>
          <div><dt>Vendedor</dt><dd>{data.sellerName}</dd></div>
          {data.commissionPerUnit > 0 && (
            <div>
              <dt>Comisión</dt>
              <dd>{formatCents(commissionCents)} ({formatCents(toCents(data.commissionPerUnit))} por unidad, queda pendiente de aprobación)</dd>
            </div>
          )}
          {data.note.trim() && <div><dt>Nota</dt><dd>{data.note.trim()}</dd></div>}
        </dl>

        <p className="sale-hint">
          Al registrar se descuentan {units} unidad(es) del stock. La venta no se puede modificar: si algo salió mal,
          administración la anula y el stock vuelve al inventario.
        </p>

        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
          <Button variant="primary" onClick={onConfirm} disabled={saving} autoFocus>
            {saving ? 'Registrando...' : `Registrar venta de ${formatCents(data.totalCents)}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
