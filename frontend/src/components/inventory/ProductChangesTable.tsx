import { useEffect, useState } from 'react';
import { Pagination } from '../Pagination';
import {
  apiErrorMessage,
  inventoryService,
  PRODUCT_FIELD_LABELS,
  type ProductChange,
} from '../../services/inventory.service';
import { formatDateTime } from '../../utils/dateUtils';
import { formatChangeValue, isSensitiveChange } from './ProductChangeValue';
import '../../styles/inventory-returns.css';

const PAGE_SIZE = 10;

/**
 * Quién cambió qué en la ficha: el mínimo (que apaga la alerta), el precio,
 * si lo desactivó... El stock no está aquí: va en el historial de movimientos.
 * Para recargarlo tras una edición, la ficha le cambia la key.
 */
export function ProductChangesTable({ productId }: { productId: string }) {
  const [changes, setChanges] = useState<ProductChange[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadedPage, setLoadedPage] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loading = loadedPage !== page;

  useEffect(() => {
    let cancelled = false;
    inventoryService.getProductChanges(productId, page, PAGE_SIZE)
      .then(res => {
        if (cancelled) return;
        setChanges(res.data);
        setTotal(res.total);
        setTotalPages(Math.max(1, res.totalPages));
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar el historial de cambios')); })
      .finally(() => { if (!cancelled) setLoadedPage(page); });
    return () => { cancelled = true; };
  }, [productId, page]);

  return (
    <section className="product-changes" aria-labelledby="product-changes-title">
      <h2 id="product-changes-title" className="product-section-title">Historial de cambios de la ficha</h2>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div className="table-container">
        <table className="table returns-table product-changes__table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Qué cambió</th>
              <th>Antes</th>
              <th>Después</th>
              <th>Por</th>
            </tr>
          </thead>
          <tbody>
            {!loading && changes.length === 0 ? (
              <tr><td colSpan={5} className="table-empty">Sin cambios registrados desde que se lleva el historial</td></tr>
            ) : changes.map(c => (
              <tr key={c.id} className={isSensitiveChange(c.field, c.oldValue, c.newValue) ? 'is-sensitive' : undefined}>
                <td data-label="Fecha" style={{ whiteSpace: 'nowrap' }}>
                  {formatDateTime(c.changedAt, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </td>
                <td data-label="Qué cambió">{PRODUCT_FIELD_LABELS[c.field] ?? c.field}</td>
                <td data-label="Antes" className="text-secondary">
                  {c.field === 'photoUrl' ? (c.oldValue ? 'Otra foto' : 'Sin foto') : formatChangeValue(c.field, c.oldValue)}
                </td>
                <td data-label="Después">
                  {c.field === 'photoUrl' ? 'Foto nueva' : formatChangeValue(c.field, c.newValue)}
                </td>
                <td data-label="Por">{c.changedBy.firstName} {c.changedBy.lastName}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} itemLabel="cambios" />
      )}
    </section>
  );
}
