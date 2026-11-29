import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Package } from 'lucide-react';
import { PageDetailLayout } from '../../components/templates';
import {
  apiErrorMessage,
  formatDateOnly,
  inventoryService,
  RETURN_REASON_LABELS,
  type SupplierReturnDetail,
} from '../../services/inventory.service';
import { formatDateTime } from '../../utils/dateUtils';

/** Una devolución al proveedor: qué salió, cuánto y por qué se devolvió cada producto. */
export function SupplierReturnDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { registered?: boolean } | null };
  const [supplierReturn, setSupplierReturn] = useState<SupplierReturnDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getSupplierReturn(id)
      .then(r => { if (!cancelled) setSupplierReturn(r); })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar la devolución')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const units = supplierReturn?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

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

          <section className="purchase-card">
            <h2>Productos devueltos</h2>
            <div className="table-container">
              <table className="table">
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
                      <td>
                        <span className="purchase-product">
                          {item.product.photoUrl
                            ? <img src={item.product.photoUrl} alt="" />
                            : <Package size={18} strokeWidth={1.4} aria-hidden />}
                          <span>
                            <span className="bulk-table__name">{item.product.name}</span>
                            <span className="bulk-table__meta">{[item.product.brand, item.product.presentation].filter(Boolean).join(' · ')}</span>
                          </span>
                        </span>
                      </td>
                      <td>{RETURN_REASON_LABELS[item.reason ?? supplierReturn.reason]}</td>
                      <td style={{ textAlign: 'right' }} className="movement-qty--out">−{item.quantity}</td>
                      <td style={{ textAlign: 'right' }}>{item.product.stock}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <p className="text-secondary purchase-meta">
            Registrada por {supplierReturn.createdBy.firstName} {supplierReturn.createdBy.lastName} el{' '}
            {formatDateTime(supplierReturn.createdAt, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
      )}
    </PageDetailLayout>
  );
}
