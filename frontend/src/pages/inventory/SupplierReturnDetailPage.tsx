import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Package } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { PageDetailLayout } from '../../components/templates';
import { ReturnFollowupModal } from '../../components/inventory/ReturnFollowupModal';
import { RETURN_STATUS_CLASS } from '../../components/inventory/ReturnRules';
import {
  apiErrorMessage,
  formatDateOnly,
  inventoryService,
  RETURN_REASON_LABELS,
  RETURN_STATUS_LABELS,
  type SupplierReturnDetail,
  type SupplierReturnFollowup,
} from '../../services/inventory.service';
import { formatDateTime } from '../../utils/dateUtils';
import '../../styles/inventory-returns.css';

const DATE_TIME = { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' } as const;

/** Una devolución al proveedor: qué salió, por qué y qué respondió el proveedor. */
export function SupplierReturnDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { modules } = useAuth();
  const { state } = useLocation() as { state: { registered?: boolean } | null };
  const [supplierReturn, setSupplierReturn] = useState<SupplierReturnDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [followupOpen, setFollowupOpen] = useState(false);
  const [followupSaved, setFollowupSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getSupplierReturn(id)
      .then(r => { if (!cancelled) setSupplierReturn(r); })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar la devolución')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  // La respuesta nueva va primero y manda en el estado.
  const addFollowup = (followup: SupplierReturnFollowup) => {
    setSupplierReturn(prev => prev && { ...prev, status: followup.outcome, followups: [followup, ...prev.followups] });
    setFollowupSaved(true);
  };

  const units = supplierReturn?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const productIds = supplierReturn?.items.map(item => item.product.id).join(',') ?? '';

  return (
    <PageDetailLayout
      title={supplierReturn ? `Devolución del ${formatDateOnly(supplierReturn.returnDate)}` : 'Devolución'}
      subtitle={supplierReturn
        ? [`${supplierReturn.items.length} producto(s) · ${units} unidad(es)`, supplierReturn.supplierName && `a ${supplierReturn.supplierName}`]
          .filter(Boolean).join(' · ')
        : undefined}
      onBack={() => navigate('/inventory/returns')}
      backLabel="Devoluciones"
      isLoading={loading}
      error={error}
      notFoundMessage="Devolución no encontrada"
    >
      {supplierReturn && (
        <div className="purchase-form">
          {state?.registered && <div className="alert alert-success" role="status">Devolución registrada: el stock ya se descontó.</div>}

          <section className="purchase-card">
            <h2>Por qué se devuelve</h2>
            <p className="return-detail__reason">{RETURN_REASON_LABELS[supplierReturn.reason]}</p>
            {supplierReturn.note && <p className="return-detail__note">{supplierReturn.note}</p>}
          </section>

          <section className="purchase-card" aria-labelledby="return-followups-title">
            <div className="return-followups__head">
              <h2 id="return-followups-title">Respuesta del proveedor</h2>
              <span className={RETURN_STATUS_CLASS[supplierReturn.status]}>{RETURN_STATUS_LABELS[supplierReturn.status]}</span>
            </div>
            {followupSaved && <div className="alert alert-success" role="status">Respuesta anotada.</div>}
            {supplierReturn.followups.length === 0 ? (
              <p className="text-secondary return-followups__empty">
                Todavía no se anotó qué respondió el proveedor: ¿repuso la mercadería, dio nota de crédito o no la reconoció?
              </p>
            ) : (
              <ol className="return-followups">
                {supplierReturn.followups.map((f, i) => (
                  <li key={f.id} className={i === 0 ? 'is-current' : undefined}>
                    <span className="return-followups__outcome">
                      {RETURN_STATUS_LABELS[f.outcome]}
                      {i > 0 && <span className="text-secondary"> (anterior)</span>}
                    </span>
                    <span className="return-followups__meta">
                      Respondió el {formatDateOnly(f.followupDate)} · anotado por {f.createdBy.firstName} {f.createdBy.lastName} el {formatDateTime(f.createdAt, DATE_TIME)}
                    </span>
                    {f.note && <span className="return-followups__note">{f.note}</span>}
                  </li>
                ))}
              </ol>
            )}
            {supplierReturn.status === 'replaced' && (
              <p className="return-followups__hint">
                Lo que repuso entra al stock al registrarlo como compra
                {modules.inventory.purchase && (
                  <>: <Link to={`/inventory/purchases/new?products=${productIds}`}>registrar la compra de estos productos</Link></>
                )}.
              </p>
            )}
            {modules.inventory.return && (
              <div className="return-followups__actions">
                <button type="button" className="action-btn secondary" onClick={() => { setFollowupSaved(false); setFollowupOpen(true); }}>
                  Anotar respuesta del proveedor
                </button>
              </div>
            )}
          </section>

          <section className="purchase-card">
            <h2>Productos devueltos</h2>
            <div className="table-container">
              <table className="table returns-table">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Motivo</th>
                    <th style={{ textAlign: 'right' }}>Cantidad</th>
                    <th style={{ textAlign: 'right' }}>Stock hoy</th>
                  </tr>
                </thead>
                <tbody>
                  {supplierReturn.items.map(item => (
                    <tr key={item.id} className="is-clickable" onClick={() => navigate(`/inventory/${item.product.id}`)}>
                      <td data-label="Producto">
                        <span className="purchase-product">
                          {item.product.photoUrl
                            ? <img src={item.product.photoUrl} alt="" />
                            : <Package size={18} strokeWidth={1.4} aria-hidden />}
                          <span>
                            <Link to={`/inventory/${item.product.id}`} onClick={(e) => e.stopPropagation()} className="bulk-table__name returns-table__link">
                              {item.product.name}
                            </Link>
                            <span className="bulk-table__meta">{[item.product.brand, item.product.presentation].filter(Boolean).join(' · ')}</span>
                          </span>
                        </span>
                      </td>
                      <td data-label="Motivo">{RETURN_REASON_LABELS[item.reason ?? supplierReturn.reason]}</td>
                      <td data-label="Cantidad" className="return-lines__num movement-qty--out">−{item.quantity}</td>
                      <td data-label="Stock hoy" className="return-lines__num">{item.product.stock}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <p className="text-secondary purchase-meta">
            Registrada por {supplierReturn.createdBy.firstName} {supplierReturn.createdBy.lastName} el{' '}
            {formatDateTime(supplierReturn.createdAt, DATE_TIME)}
          </p>
          <p className="return-detail__help">
            <strong>¿Te equivocaste en una cantidad?</strong> Una devolución no se modifica ni se borra. Si devolviste de menos,
            registra otra devolución con lo que falta. Si anotaste de más, avisa a quien administra el inventario antes del
            próximo conteo: el conteo no puede subir el stock.
          </p>

          {followupOpen && <ReturnFollowupModal
            isOpen
            onClose={() => setFollowupOpen(false)}
            returnId={supplierReturn.id}
            onSaved={addFollowup}
          />}
        </div>
      )}
    </PageDetailLayout>
  );
}
