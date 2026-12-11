import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShoppingBag } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { productSalesService, type ProductSaleSummary } from '../../services/productSales.service';
import { formatDate } from '../../utils/dateUtils';
import { formatSoles } from '../../utils/money';

const SHOWN = 5;

/**
 * Últimas compras de productos del paciente (módulo Ventas). Sólo para quien
 * ve las ventas; si no cargan, la tarjeta lo dice sin afectar al resto de la ficha.
 */
export function PatientProductPurchases({ patientId }: { patientId: string }) {
  const { modules } = useAuth();
  const canView = modules.productSales.view;
  const [sales, setSales] = useState<ProductSaleSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!canView) return;
    let cancelled = false;
    productSalesService.list({ patientId, limit: SHOWN })
      .then(res => { if (!cancelled) { setSales(res.data); setTotal(res.total); setFailed(false); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [canView, patientId]);

  if (!canView) return null;

  return (
    <div className="pd-card">
      <div className="pd-card__header">
        <h2 className="pd-card__title">
          <span className="pd-card__icon pd-card__icon--amber"><ShoppingBag size={16} aria-hidden /></span>
          Compras de productos
        </h2>
        {total > 0 && <span className="pd-chip">{total}</span>}
      </div>
      <div className="pd-card__body">
        {failed ? (
          <p className="sale-hint" role="status">No se pudieron cargar sus compras de productos. Recarga la página para intentar de nuevo.</p>
        ) : sales === null ? (
          <p className="sale-hint" aria-live="polite">Cargando…</p>
        ) : sales.length === 0 ? (
          <p className="sale-hint">No ha comprado productos.</p>
        ) : (
          <ul className="patient-sales">
            {sales.map(s => (
              <li key={s.id} className={s.voided ? 'is-voided' : undefined}>
                <Link to={`/product-sales/${s.id}`}>
                  <span className="patient-sales__main">
                    <strong>{s.number}</strong>
                    <span className="sale-muted">
                      {formatDate(s.createdAt, { day: '2-digit', month: 'short', year: 'numeric' })} · {s.productNames.join(', ')}
                    </span>
                  </span>
                  <span className="patient-sales__total">
                    {formatSoles(s.total)}
                    {s.voided && <span className="badge badge-error">Anulada</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {total > SHOWN && (
          <Link className="pd-view-all" to={`/product-sales?patientId=${patientId}`}>Ver en Ventas →</Link>
        )}
      </div>
    </div>
  );
}
