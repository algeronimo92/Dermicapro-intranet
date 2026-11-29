import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Package } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { PageDetailLayout } from '../components/templates';
import { Pagination } from '../components/Pagination';
import { ProductFormModal } from '../components/ProductFormModal';
import { ConfirmModal } from '../components/ConfirmModal';
import {
  CATEGORY_LABELS,
  KIND_LABELS,
  formatPrice,
  InventoryMovement,
  apiErrorMessage,
  inventoryService,
  isLowStock,
  LOSS_REASON_LABELS,
  Product,
  REASON_LABELS,
  RETURN_REASON_LABELS,
  type LastCount,
} from '../services/inventory.service';
import { ProductChangesTable } from '../components/inventory/ProductChangesTable';
import { productCountedText } from '../components/inventory/ProductLastCount';
import { notifyInventoryChanged } from '../services/notifications.service';
import { formatDateTime } from '../utils/dateUtils';
import { StockBadge } from '../components/StockBadge';
import '../styles/inventory.css';
import '../styles/inventory-returns.css';

const MOVEMENTS_PAGE_SIZE = 15;

/** «2 de baja (Roto o dañado), 1 de uso»: el ajuste del conteo explicado. */
function lossText(m: InventoryMovement): string | null {
  const loss = m.stockCountItem;
  if (!loss?.lossQuantity || !loss.lossReason) return null;
  const reason = LOSS_REASON_LABELS[loss.lossReason];
  return loss.lossQuantity >= m.quantity
    ? `Baja: ${reason}`
    : `${loss.lossQuantity} de baja (${reason}), ${m.quantity - loss.lossQuantity} de uso`;
}

export function ProductDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // Lo que puede hacer lo decide Empleados -> Privilegios (products / inventory_movements).
  // El stock no se mueve desde aquí: cambia con compras (y devoluciones y conteos).
  const { modules } = useAuth();
  const { edit: canEdit, purchase: canPurchase, changes: canSeeChanges } = modules.inventory;

  const [product, setProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [movementsPage, setMovementsPage] = useState(1);
  const [movementsTotal, setMovementsTotal] = useState(0);
  const [movementsPages, setMovementsPages] = useState(1);

  const [editOpen, setEditOpen] = useState(false);
  // Cuándo se contó este producto por última vez (la ficha lo trae aparte del
  // producto: al editar, la respuesta no lo incluye).
  const [lastCount, setLastCount] = useState<LastCount | null>(null);
  // Cambia tras cada edición: el historial de cambios se vuelve a cargar.
  const [changesKey, setChangesKey] = useState(0);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    inventoryService.getProduct(id)
      .then(loaded => {
        if (cancelled) return;
        const withCount = loaded as Product & { lastCount?: LastCount | null };
        setProduct(withCount);
        setLastCount(withCount.lastCount ?? null);
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar el producto')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    inventoryService.getMovements(id, movementsPage, MOVEMENTS_PAGE_SIZE)
      .then(res => {
        if (cancelled) return;
        setMovements(res.data);
        setMovementsTotal(res.total);
        setMovementsPages(Math.max(1, res.totalPages));
      })
      .catch(() => { if (!cancelled) setMovements([]); });
    return () => { cancelled = true; };
  }, [id, movementsPage]);

  const [togglingActive, setTogglingActive] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);

  const setActive = async (activate: boolean) => {
    if (!product) return;
    setTogglingActive(true);
    setActiveError(null);
    try {
      setProduct(await inventoryService.updateProduct(product.id, { isActive: activate }));
      setChangesKey(k => k + 1);
      notifyInventoryChanged();
      setConfirmDeactivate(false);
    } catch (err) {
      setActiveError(apiErrorMessage(err, `No se pudo ${activate ? 'activar' : 'desactivar'} el producto`));
    } finally {
      setTogglingActive(false);
    }
  };

  // Desactivar pide confirmación; reactivar no (no oculta nada).
  const toggleActive = () => {
    if (!product) return;
    setActiveError(null);
    if (product.isActive) setConfirmDeactivate(true);
    else setActive(true);
  };

  const stockClass = product
    ? product.stock === 0 ? ' is-out' : isLowStock(product) ? ' is-low' : ''
    : '';

  return (
    <PageDetailLayout
      title={product?.name ?? 'Producto'}
      subtitle={product ? [product.brand, product.presentation].filter(Boolean).join(' · ') : undefined}
      onBack={() => navigate('/inventory')}
      backLabel="Inventario"
      isLoading={loading}
      error={error}
      notFoundMessage="Producto no encontrado"
      actions={canEdit && product && (
        <>
          <button
            type="button"
            className={`action-btn ${product.isActive ? 'secondary' : 'success'}`}
            onClick={toggleActive}
            disabled={togglingActive}
          >
            {togglingActive ? 'Guardando...' : product.isActive ? 'Desactivar' : 'Activar'}
          </button>
          <button type="button" className="action-btn secondary" onClick={() => setEditOpen(true)}>
            Editar producto
          </button>
        </>
      )}
    >
      {product && (
        <>
          {activeError && !confirmDeactivate && (
            <div className="alert alert-error" role="alert" style={{ marginBottom: 'var(--spacing-md)' }}>{activeError}</div>
          )}
          <div className="product-detail">
            <div className="product-photo">
              {product.photoUrl
                ? <img src={product.photoUrl} alt={product.name} />
                : <Package size={56} strokeWidth={1.2} />}
              <StockBadge product={product} />
            </div>

            <div className="product-detail__info">
              <div style={{ display: 'flex', gap: 'var(--spacing-xs)', flexWrap: 'wrap' }}>
                <span className="badge badge-info">{KIND_LABELS[product.kind]}</span>
                <span className="badge badge-info">{CATEGORY_LABELS[product.category]}</span>
                {!product.isActive && <span className="badge badge-error">Inactivo</span>}
              </div>

              <div className="product-detail__stats">
                <div className="product-stat">
                  {/* «En el sistema»: entre conteos no se registran ventas ni consumos. */}
                  <div className="product-stat__label">Stock en el sistema</div>
                  <div className={`product-stat__value${stockClass}`}>{product.stock} und.</div>
                  <div className="product-stat__note">{productCountedText(lastCount)}</div>
                </div>
                <div className="product-stat">
                  <div className="product-stat__label">Mínimo (alerta)</div>
                  <div className="product-stat__value">{product.minStock} und.</div>
                </div>
                <div className="product-stat">
                  <div className="product-stat__label">Objetivo</div>
                  <div className="product-stat__value">{product.targetStock === null ? '—' : `${product.targetStock} und.`}</div>
                </div>
                {product.salePrice !== null && (
                  <div className="product-stat">
                    <div className="product-stat__label">Precio de venta</div>
                    <div className="product-stat__value">{formatPrice(product.salePrice)}</div>
                  </div>
                )}
              </div>

              {product.barcode && (
                <p className="text-secondary" style={{ margin: '0 0 var(--spacing-md)', fontSize: 'var(--font-size-sm)' }}>
                  Código de barras: {product.barcode}
                </p>
              )}

              {canPurchase && product.isActive && (
                <div className="product-detail__actions">
                  <button type="button" className="action-btn secondary" onClick={() => navigate(`/inventory/purchases/new?products=${product.id}`)}>
                    Registrar compra de este producto
                  </button>
                </div>
              )}
            </div>
          </div>

          <h2 className="product-section-title">Historial de movimientos</h2>
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Motivo</th>
                  <th style={{ textAlign: 'right' }}>Cantidad</th>
                  <th style={{ textAlign: 'right' }}>Stock</th>
                  <th>Registrado por</th>
                  <th>Nota</th>
                </tr>
              </thead>
              <tbody>
                {movements.length === 0 ? (
                  <tr><td colSpan={6} className="table-empty">Sin movimientos registrados</td></tr>
                ) : movements.map(m => (
                  <tr key={m.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {formatDateTime(m.createdAt, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td>
                      {m.purchaseItem
                        ? <Link to={`/inventory/purchases/${m.purchaseItem.purchaseId}`}>{REASON_LABELS[m.reason]}</Link>
                        : m.stockCountItem
                          ? <Link to={`/inventory/counts/${m.stockCountItem.countId}`}>{REASON_LABELS[m.reason]}</Link>
                          : m.supplierReturnItem
                            ? <Link to={`/inventory/returns/${m.supplierReturnItem.returnId}`}>{REASON_LABELS[m.reason]}</Link>
                            : REASON_LABELS[m.reason]}
                      {m.supplierReturnItem && (
                        <span className="text-secondary">
                          {' · '}{RETURN_REASON_LABELS[m.supplierReturnItem.reason ?? m.supplierReturnItem.supplierReturn.reason]}
                        </span>
                      )}
                      {/* Parte del faltante que fue baja con motivo; el resto es uso normal. */}
                      {lossText(m) && <span className="movement-loss">{lossText(m)}</span>}
                    </td>
                    <td style={{ textAlign: 'right' }} className={`movement-qty--${m.type}`}>
                      {m.type === 'in' ? '+' : '−'}{m.quantity}
                    </td>
                    <td style={{ textAlign: 'right' }}>{m.stockAfter}</td>
                    <td>{m.createdBy.firstName} {m.createdBy.lastName}</td>
                    <td className="text-secondary">{m.note || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {movementsPages > 1 && (
            <Pagination
              currentPage={movementsPage}
              totalPages={movementsPages}
              onPageChange={setMovementsPage}
              totalItems={movementsTotal}
              pageSize={MOVEMENTS_PAGE_SIZE}
              itemLabel="movimientos"
            />
          )}

          {canSeeChanges && <ProductChangesTable key={`${product.id}:${changesKey}`} productId={product.id} />}

          <ProductFormModal
            isOpen={editOpen}
            onClose={() => setEditOpen(false)}
            product={product}
            onSaved={(saved) => { setProduct(saved); setChangesKey(k => k + 1); }}
          />
          <ConfirmModal
            isOpen={confirmDeactivate}
            title="Desactivar producto"
            message={<>¿Desactivar <strong>{product.name}</strong>?</>}
            details={
              <ul>
                <li>Dejará de aparecer en el inventario, en las compras y en la lista de compras. Lo verás con «Mostrar inactivos».</li>
                <li>Su stock ({product.stock} und.) y su historial de movimientos se conservan.</li>
                <li>Puedes reactivarlo cuando quieras desde esta ficha.</li>
              </ul>
            }
            confirmLabel="Desactivar"
            loading={togglingActive}
            loadingLabel="Desactivando..."
            error={confirmDeactivate ? activeError : null}
            onConfirm={() => setActive(false)}
            onCancel={() => { setConfirmDeactivate(false); setActiveError(null); }}
          />
        </>
      )}
    </PageDetailLayout>
  );
}
