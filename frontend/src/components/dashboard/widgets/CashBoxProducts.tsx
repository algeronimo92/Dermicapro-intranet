import { Link } from 'react-router-dom';
import { CashBoxProductSales } from '../../../types/dashboard.types';
import { formatDate, formatTime } from '../../../utils/dateUtils';
import { formatSoles } from '../../../utils/money';
import { paymentMethodLabel } from '../../../utils/paymentMethods';

interface Props {
  products: CashBoxProductSales;
  /** Neto de tratamientos + ventas de productos (lo calcula el servidor). */
  totalNet?: number;
}

/**
 * Ventas de productos de la caja de hoy, en su propio bloque: lo cobrado por
 * tratamientos y lo de productos no se mezclan; sólo se suman en el total de
 * la caja, que viene calculado del servidor.
 */
export function CashBoxProducts({ products, totalNet }: Props) {
  return (
    <div className="cash-products" data-testid="cash-box-products">
      <div className="cash-products__head">
        <span className="cash-products__title">Productos</span>
        <span className="cash-products__meta">
          {products.sales === 1 ? '1 venta' : `${products.sales} ventas`} · {products.units === 1 ? '1 unidad' : `${products.units} unidades`}
        </span>
        <strong className="cash-products__amount">{formatSoles(products.collected)}</strong>
      </div>

      {products.byMethod.length > 0 ? (
        <table className="cash-products__table">
          <thead>
            <tr><th scope="col">Método</th><th scope="col" className="sale-num">Cobrado</th></tr>
          </thead>
          <tbody>
            {products.byMethod.map(row => (
              <tr key={row.method}>
                <td>{paymentMethodLabel(row.method)}</td>
                <td className="sale-num">{formatSoles(row.collected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="sale-hint">Hoy no se vendieron productos.</p>
      )}

      {products.voided.length > 0 && (
        <>
          <p className="cash-products__subtitle">Ventas anuladas hoy <span className="sale-muted">(ya no cuentan en lo cobrado)</span></p>
          <ul className="cash-products__voided">
            {products.voided.map(v => (
              <li key={v.id}>
                <Link to={`/product-sales/${v.id}`}>
                  <span>
                    <strong>{v.number}</strong>
                    <span className="sale-muted">
                      {formatTime(v.voidedAt)}
                      {v.voidedByName && ` · anuló ${v.voidedByName}`}
                      {` · ${v.reason || 'sin motivo registrado'}`}
                      {v.fromEarlierDay && ` · venta del ${formatDate(v.createdAt, { day: '2-digit', month: 'short' })}`}
                    </span>
                  </span>
                  <span className="cash-products__struck">{formatSoles(v.total)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}

      {totalNet !== undefined && (
        <div className="cash-products__grand" role="status">
          <span>Total de la caja hoy <span className="sale-muted">(tratamientos neto + productos)</span></span>
          <strong>{formatSoles(totalNet)}</strong>
        </div>
      )}
    </div>
  );
}
