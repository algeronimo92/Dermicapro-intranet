import { useState } from 'react';
import { Modal } from '../Modal';
import { Button } from '../Button';
import { MAX_VOID_REASON, productSalesService, type ProductSaleDetail } from '../../services/productSales.service';
import { apiErrorMessage } from '../../utils/apiError';
import { formatSoles } from '../../utils/money';

interface Props {
  sale: ProductSaleDetail;
  isOpen: boolean;
  onClose: () => void;
  onVoided: (sale: ProductSaleDetail) => void;
}

/** Anular una venta: el stock vuelve al inventario y su comisión pendiente se cancela. */
export function VoidProductSaleModal({ sale, isOpen, onClose, onVoided }: Props) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Anular la venta ${sale.number}`} size="small">
      {isOpen && <VoidContent sale={sale} onClose={onClose} onVoided={onVoided} />}
    </Modal>
  );
}

function VoidContent({ sale, onClose, onVoided }: Omit<Props, 'isOpen'>) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const units = sale.items.reduce((sum, item) => sum + item.quantity, 0);

  const submit = async () => {
    if (!reason.trim()) {
      setFieldError('Escribe por qué se anula la venta.');
      document.getElementById('void-sale-reason')?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onVoided(await productSalesService.voidSale(sale.id, reason.trim()));
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo anular la venta. Intenta de nuevo.'));
      setSaving(false);
    }
  };

  return (
    <div className="sale-void">
      <p>
        Las <strong>{units} unidad(es)</strong> vuelven al stock y la venta de <strong>{formatSoles(sale.total)}</strong> deja de
        contar en la caja. Su comisión pendiente se cancela. No se puede deshacer.
      </p>
      <p className="sale-hint">
        La anulación no devuelve el dinero por sí sola: si el cliente lo recupera, entrégalo aparte. Si la comisión ya se
        aprobó o pagó, la venta no se puede anular.
      </p>
      <label htmlFor="void-sale-reason" className="sale-field">
        <span className="field-label">Motivo *</span>
        <textarea
          id="void-sale-reason" className="form-input" rows={3} maxLength={MAX_VOID_REASON} value={reason}
          onChange={(e) => { setReason(e.target.value); setFieldError(null); }}
          placeholder="Ej: el cliente devolvió el producto sin abrir"
          aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? 'void-sale-reason-error' : undefined}
          disabled={saving} autoFocus
        />
        {fieldError && <span id="void-sale-reason-error" className="sale-field-error" role="alert">{fieldError}</span>}
      </label>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
        <Button variant="danger" onClick={() => { void submit(); }} disabled={saving}>
          {saving ? 'Anulando...' : 'Anular venta'}
        </Button>
      </div>
    </div>
  );
}
