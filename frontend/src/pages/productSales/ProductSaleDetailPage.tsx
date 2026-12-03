import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Ban, Package } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/Button';
import { PageDetailLayout } from '../../components/templates';
import { VoidProductSaleModal } from '../../components/productSales/VoidProductSaleModal';
import {
  PRODUCT_COMMISSION_STATUS_LABELS,
  productSalesService,
  type ProductSaleDetail,
} from '../../services/productSales.service';
import { apiErrorMessage } from '../../utils/apiError';
import { formatDateTime } from '../../utils/dateUtils';
import { formatSoles } from '../../utils/money';
import { paymentMethodLabel } from '../../utils/paymentMethods';

const COMMISSION_BADGE: Record<string, string> = {
  pending: 'badge-warning',
  approved: 'badge-info',
  paid: 'badge-success',
  cancelled: 'badge-error',
  rejected: 'badge-error',
};

const when = (iso: string) => formatDateTime(iso, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

export function ProductSaleDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { registered?: boolean; replayed?: boolean } | null };
  const { modules } = useAuth();
  const [sale, setSale] = useState<ProductSaleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [voidOpen, setVoidOpen] = useState(false);
  const [justVoided, setJustVoided] = useState(false);

  useEffect(() => {
    let cancelled = false;
    productSalesService.get(id)
      .then(s => { if (!cancelled) setSale(s); })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar la venta. Revisa la conexión y recarga la página.')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const units = sale?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  // La comisión sólo llega para administración o para quien vendió.
  const showCommission = Boolean(sale?.items.some(item => 'commission' in item));
  const commissionTotal = sale?.items.reduce((sum, item) => sum + (item.commission?.amount ?? 0), 0) ?? 0;

  return (
    <PageDetailLayout
      title={sale ? `Venta ${sale.number}` : 'Venta'}
      subtitle={sale ? `${when(sale.createdAt)} · ${units} unidad(es) · ${formatSoles(sale.total)}` : undefined}
      onBack={() => navigate('/product-sales')}
      backLabel="Ventas"
      isLoading={loading}
      error={error}
      notFoundMessage="Venta no encontrada"
      actions={sale && !sale.voided && modules.productSales.void && (
        <Button variant="danger" onClick={() => setVoidOpen(true)}>
          <Ban size={16} aria-hidden /> Anular venta
        </Button>
      )}
    >
      {sale && (
        <div className="sale-detail">
          {state?.registered && !justVoided && (
            <div className="alert alert-success" role="status">
              {state.replayed ? 'Esta venta ya estaba registrada: no se duplicó.' : 'Venta registrada: el stock ya se descontó.'}
              {modules.productSales.sell && <> <Link to="/product-sales/new">Registrar otra venta</Link></>}
            </div>
          )}
          {justVoided && <div className="alert alert-success" role="status">Venta anulada: el stock volvió al inventario.</div>}

          {sale.voided && (
            <div className="sale-voided-banner" role="note">
              <Ban size={20} aria-hidden />
              <div>
                <strong>Venta anulada</strong>
                <span>
                  {sale.voidedAt && `El ${when(sale.voidedAt)}`}
                  {sale.voidedBy && ` por ${fullName(sale.voidedBy)}`}
                  {sale.voidReason && ` · Motivo: ${sale.voidReason}`}
                </span>
                <span>No cuenta en la caja ni en los totales; el stock volvió al inventario.</span>
              </div>
            </div>
          )}

          <section className="sale-card">
            <h2>Productos</h2>
            <div className="table-container">
              <table className="table sale-items-table">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th className="sale-num">Cantidad</th>
                    <th className="sale-num">Precio</th>
                    <th className="sale-num">Total</th>
                    {showCommission && <th>Comisión</th>}
                  </tr>
                </thead>
                <tbody>
                  {sale.items.map(item => (
                    <tr key={item.id}>
                      <td>
                        <span className="sale-cart__product">
                          {item.product.photoUrl ? <img src={item.product.photoUrl} alt="" /> : <Package size={18} strokeWidth={1.4} aria-hidden />}
                          <span>
                            <span className="sale-cart__name">{item.product.name}</span>
                            <span className="sale-muted">{[item.product.brand, item.product.presentation].filter(Boolean).join(' · ')}</span>
                          </span>
                        </span>
                      </td>
                      <td className="sale-num">{item.quantity}</td>
                      <td className="sale-num">{formatSoles(item.unitPrice)}</td>
                      <td className="sale-num"><strong>{formatSoles(item.lineTotal)}</strong></td>
                      {showCommission && (
                        <td>
                          {item.commission ? (
                            <span className="sale-commission">
                              {formatSoles(item.commission.amount)}
                              <span className={`badge ${COMMISSION_BADGE[item.commission.status] ?? 'badge-info'}`}>
                                {PRODUCT_COMMISSION_STATUS_LABELS[item.commission.status] ?? item.commission.status}
                              </span>
                            </span>
                          ) : <span className="sale-muted">Sin comisión</span>}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={3} className="sale-num">Total</th>
                    <td className="sale-num"><strong>{formatSoles(sale.total)}</strong></td>
                    {showCommission && <td>{commissionTotal > 0 && formatSoles(commissionTotal)}</td>}
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          <div className="sale-detail__grid">
            <section className="sale-card">
              <h2>Pagos</h2>
              <ul className="sale-paid-list">
                {sale.payments.map(p => (
                  <li key={p.id}>
                    <span>{paymentMethodLabel(p.method)}</span>
                    <strong className="sale-num">{formatSoles(p.amount)}</strong>
                  </li>
                ))}
              </ul>
            </section>

            <section className="sale-card">
              <h2>Datos</h2>
              <dl className="sale-facts">
                <div>
                  <dt>Cliente</dt>
                  <dd>
                    {sale.patient
                      ? <Link to={`/patients/${sale.patient.id}`}>{fullName(sale.patient)}</Link>
                      : sale.customerName || <span className="sale-muted">Sin cliente</span>}
                    {sale.patient?.dni && <span className="sale-muted"> · DNI {sale.patient.dni}</span>}
                  </dd>
                </div>
                <div><dt>Vendedor</dt><dd>{fullName(sale.seller)}</dd></div>
                {sale.createdBy.id !== sale.seller.id && <div><dt>Registró</dt><dd>{fullName(sale.createdBy)}</dd></div>}
                <div><dt>Fecha</dt><dd>{when(sale.createdAt)}</dd></div>
                {sale.note && <div><dt>Nota</dt><dd>{sale.note}</dd></div>}
              </dl>
            </section>
          </div>

          <VoidProductSaleModal
            sale={sale}
            isOpen={voidOpen}
            onClose={() => setVoidOpen(false)}
            onVoided={(updated) => { setSale(updated); setVoidOpen(false); setJustVoided(true); }}
          />
        </div>
      )}
    </PageDetailLayout>
  );
}
