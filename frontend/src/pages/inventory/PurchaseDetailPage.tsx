import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { FileText, Package } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Modal } from '../../components/Modal';
import { PageDetailLayout } from '../../components/templates';
import { PurchaseInvoicePicker } from '../../components/inventory/PurchaseInvoicePicker';
import { isPendingInvoice } from '../../components/inventory/pendingInvoice';
import {
  apiErrorMessage,
  formatDateOnly,
  formatInvoiceAmount,
  inventoryService,
  LOSS_REASON_LABELS,
  type InvoiceSummary,
  type PurchaseDetail,
} from '../../services/inventory.service';
import { formatDateTime } from '../../utils/dateUtils';
import '../../styles/inventory-purchases.css';

export function PurchaseDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const { modules } = useAuth();
  const [purchase, setPurchase] = useState<PurchaseDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Factura elegida para adjuntar, a la espera de confirmar.
  const [pendingInvoice, setPendingInvoice] = useState<InvoiceSummary | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attached, setAttached] = useState(false);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getPurchase(id)
      .then(p => { if (!cancelled) setPurchase(p); })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar la compra')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const units = purchase?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  // La factura que llegó días después: sólo si la compra no tiene y la persona
  // puede ligarla y ver Facturas.
  const canAttach = Boolean(purchase && !purchase.hasInvoice && modules.inventory.purchaseInvoice && modules.invoices.view);

  const attach = async () => {
    if (!pendingInvoice) return;
    setAttaching(true);
    setAttachError(null);
    try {
      setPurchase(await inventoryService.attachPurchaseInvoice(id, pendingInvoice.id));
      setAttached(true);
      setPendingInvoice(null);
    } catch (err) {
      setAttachError(apiErrorMessage(err, 'No se pudo adjuntar la factura'));
    } finally {
      setAttaching(false);
    }
  };

  return (
    <PageDetailLayout
      title={purchase ? `Compra del ${formatDateOnly(purchase.purchaseDate)}` : 'Compra'}
      subtitle={purchase ? `${purchase.items.length} producto(s) · ${units} unidad(es)` : undefined}
      onBack={() => navigate('/inventory/purchases')}
      backLabel="Compras"
      isLoading={loading}
      error={error}
      notFoundMessage="Compra no encontrada"
    >
      {purchase && (
        <div className="purchase-form">
          {state?.registered && <div className="alert alert-success" role="status">Compra registrada: el stock ya se actualizó.</div>}
          {attached && <div className="alert alert-success" role="status">Factura adjuntada a la compra. El stock no cambió.</div>}

          <section className="purchase-card">
            <h2>Factura</h2>
            {purchase.invoice ? (
              <Link to={`/invoices/${purchase.invoice.id}`} className="purchase-invoice__selected purchase-invoice__link">
                <FileText size={20} aria-hidden />
                <div>
                  <strong>{purchase.invoice.documentType}{(purchase.invoice).series && (purchase.invoice).number ? ` ${(purchase.invoice).series}-${(purchase.invoice).number}` : ''} · {purchase.invoice.issuerName}</strong>
                  <span>
                    RUC {purchase.invoice.issuerRuc} · {formatDateOnly(purchase.invoice.issueDate)} · {formatInvoiceAmount(purchase.invoice)}
                  </span>
                </div>
              </Link>
            ) : canAttach ? (
              <div className="purchase-attach">
                <p className="purchase-invoice__hint">Registrada sin factura. Si llegó después, adjúntala aquí.</p>
                {/* Sin onItemsRead: las líneas leídas no se proponen, el stock ya se sumó. */}
                <PurchaseInvoicePicker
                  value={null}
                  onChange={(invoice) => { setAttachError(null); setPendingInvoice(invoice && !isPendingInvoice(invoice) ? invoice : null); }}
                  hint="Sólo se liga la factura: los productos y el stock de esta compra no cambian."
                  disabled={attaching}
                />
                {attachError && !pendingInvoice && <div className="alert alert-error" role="alert">{attachError}</div>}
              </div>
            ) : (
              <p className="purchase-invoice__hint">
                {purchase.hasInvoice ? 'Tiene factura (no tienes acceso a Facturas para verla).' : 'Registrada sin factura.'}
              </p>
            )}
          </section>

          <section className="purchase-card">
            <h2>Productos</h2>
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th style={{ textAlign: 'right' }}>Cantidad</th>
                    <th style={{ textAlign: 'right' }}>Stock hoy</th>
                  </tr>
                </thead>
                <tbody>
                  {purchase.items.map(item => (
                    <tr key={item.id} className="is-clickable" onClick={() => navigate(`/inventory/${item.product.id}`)}>
                      <td>
                        <Link to={`/inventory/${item.product.id}`} className="purchase-product purchases-row-link" onClick={(e) => e.stopPropagation()}>
                          {item.product.photoUrl
                            ? <img src={item.product.photoUrl} alt="" />
                            : <Package size={18} strokeWidth={1.4} aria-hidden />}
                          <span>
                            <span className="bulk-table__name">{item.product.name}</span>
                            <span className="bulk-table__meta">{[item.product.brand, item.product.presentation].filter(Boolean).join(' · ')}</span>
                          </span>
                        </Link>
                      </td>
                      <td style={{ textAlign: 'right' }} className="movement-qty--in">+{item.quantity}</td>
                      <td style={{ textAlign: 'right' }}>{item.product.stock}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="purchase-card purchase-help">
            <details>
              <summary>¿Te equivocaste en una cantidad?</summary>
              <p>Una compra registrada no se modifica ni se borra. Según el caso:</p>
              <ol>
                <li>
                  <strong>Entró de más:</strong> en el próximo conteo cuenta lo que realmente hay; el stock baja a lo
                  contado. En esa línea marca la diferencia como baja con el motivo
                  «{LOSS_REASON_LABELS.purchase_error}», para que no cuente como uso.
                </li>
                <li>
                  <strong>Entró de menos:</strong> registra otra compra sólo con la diferencia y anota en la nota que
                  completa la compra del {formatDateOnly(purchase.purchaseDate)}.
                </li>
              </ol>
            </details>
          </section>

          <p className="text-secondary purchase-meta">
            Registrada por {purchase.createdBy.firstName} {purchase.createdBy.lastName} el{' '}
            {formatDateTime(purchase.createdAt, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
            {purchase.note && <> · Nota: {purchase.note}</>}
          </p>
        </div>
      )}

      <Modal
        isOpen={pendingInvoice !== null}
        onClose={() => { if (!attaching) setPendingInvoice(null); }}
        title="Adjuntar factura"
        size="small"
      >
        {pendingInvoice && (
          <>
            <p>
              Se liga <strong>{pendingInvoice.documentType} de {pendingInvoice.issuerName}</strong>
              {pendingInvoice.issueDate && <> del {formatDateOnly(pendingInvoice.issueDate)}</>} a esta compra.
              Después no se puede cambiar por otra.
            </p>
            {attachError && <div className="alert alert-error" role="alert">{attachError}</div>}
            <div className="modal-actions">
              <button type="button" className="action-btn secondary" onClick={() => setPendingInvoice(null)} disabled={attaching}>
                Volver
              </button>
              <button type="button" className="action-btn primary" onClick={() => { void attach(); }} disabled={attaching}>
                {attaching ? 'Adjuntando...' : 'Adjuntar factura'}
              </button>
            </div>
          </>
        )}
      </Modal>
    </PageDetailLayout>
  );
}
