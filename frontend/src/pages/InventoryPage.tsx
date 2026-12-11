import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Package } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { Input } from '../components/Input';
import { Select } from '../components/Select';
import { Pagination } from '../components/Pagination';
import { PageListLayout } from '../components/templates';
import { StockQuantity } from '../components/StockBadge';
import {
  CATEGORY_LABELS,
  KIND_FILTER_OPTIONS,
  categoryOptions,
  formatPrice,
  apiErrorMessage,
  inventoryService,
  Product,
  ProductKind,
  type LastCount,
} from '../services/inventory.service';
import { lastCountText } from '../components/inventory/ProductLastCount';
import '../styles/inventory.css';
import '../styles/inventory-returns.css';

const PAGE_SIZE = 24;

export function InventoryPage() {
  const navigate = useNavigate();
  // Lo que puede hacer lo decide Empleados -> Privilegios (products / inventory_movements).
  // Los productos se crean al registrar una compra; aquí se consultan y editan.
  const { modules } = useAuth();
  const { edit: canEdit, purchase: canPurchase } = modules.inventory;

  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [brands, setBrands] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastCount, setLastCount] = useState<LastCount | null | undefined>(undefined);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [kind, setKind] = useState<ProductKind | ''>('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [lowStock, setLowStock] = useState(false);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [page, setPage] = useState(1);

  // Cambiar un filtro vuelve a la primera página.
  const filterSetter = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPage(1); };

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(search); if (search !== debouncedSearch) setPage(1); }, 300);
    return () => clearTimeout(t);
    // Sólo reacciona a lo que se escribe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  // «Cargando» mientras la lista en pantalla no es la de los filtros actuales.
  const requestKey = JSON.stringify([page, debouncedSearch, kind, category, brand, lowStock, includeInactive]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let cancelled = false;
    inventoryService.getProducts({
      page, limit: PAGE_SIZE, search: debouncedSearch, kind, category, brand, lowStock, includeInactive,
    })
      .then(res => {
        if (cancelled) return;
        setProducts(res.data);
        setTotal(res.total);
        setTotalPages(Math.max(1, res.totalPages));
        setLastCount(res.lastCount ?? null);
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'Error al cargar el inventario')); })
      .finally(() => { if (!cancelled) setLoadedKey(requestKey); });
    return () => { cancelled = true; };
  }, [requestKey, page, debouncedSearch, kind, category, brand, lowStock, includeInactive]);

  const loadBrands = useCallback(() => {
    inventoryService.getBrands().then(setBrands).catch(() => setBrands([]));
  }, []);
  useEffect(loadBrands, [loadBrands]);

  // El Excel sale con los mismos filtros que la lista (salvo marca y «solo
  // stock bajo», que el archivo no admite).
  const downloadExcel = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      await inventoryService.downloadProductsExcel({ search: debouncedSearch.trim(), kind, category, includeInactive });
    } catch (err) {
      setDownloadError(apiErrorMessage(err, 'No se pudo descargar el Excel. Inténtalo de nuevo en un momento.'));
    } finally {
      setDownloading(false);
    }
  };

  const countInfo = lastCount === undefined ? null : lastCountText(lastCount);

  return (
    <PageListLayout
      title="Inventario"
      actions={
        <button type="button" className="action-btn secondary inventory-download" onClick={downloadExcel} disabled={downloading}>
          <Download size={16} aria-hidden /> {downloading ? 'Descargando...' : 'Descargar Excel'}
        </button>
      }
      filters={
        <>
          <Input
            type="text"
            placeholder="Buscar por nombre, marca o código..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="search-input"
          />
          <Select
            value={kind}
            onChange={(e) => { setKind(e.target.value as ProductKind | ''); setCategory(''); setPage(1); }}
            options={KIND_FILTER_OPTIONS}
            aria-label="Tipo de producto"
          />
          <Select
            value={category}
            onChange={(e) => filterSetter(setCategory)(e.target.value)}
            options={[{ value: '', label: 'Todas las categorías' }, ...categoryOptions(kind)]}
          />
          <Select
            value={brand}
            onChange={(e) => filterSetter(setBrand)(e.target.value)}
            options={[{ value: '', label: 'Todas las marcas' }, ...brands.map(b => ({ value: b, label: b }))]}
          />
          <label className="checkbox-modern" style={{ cursor: 'pointer', flexShrink: 0 }}>
            <input type="checkbox" checked={lowStock} onChange={(e) => filterSetter(setLowStock)(e.target.checked)} />
            <span className="checkbox-custom" />
            <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>
              Solo stock bajo
            </span>
          </label>
          {canEdit && (
            <label className="checkbox-modern" style={{ cursor: 'pointer', flexShrink: 0 }}>
              <input type="checkbox" checked={includeInactive} onChange={(e) => filterSetter(setIncludeInactive)(e.target.checked)} />
              <span className="checkbox-custom" />
              <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>
                Mostrar inactivos
              </span>
            </label>
          )}
        </>
      }
      total={total}
      totalLabel={total === 1 ? 'producto' : 'productos'}
      isLoading={loading}
      error={error}
    >
      {downloadError && <div className="alert alert-error inventory-download__error" role="alert">{downloadError}</div>}
      {countInfo && (
        <p className={`inventory-last-count${countInfo.stale ? ' is-stale' : ''}`}>
          {countInfo.text}
          {lastCount && '. El stock que ves es el de ese conteo más las compras y devoluciones registradas después.'}
        </p>
      )}
      {products.length === 0 ? (
        <div className="inventory-empty">
          {debouncedSearch || kind || category || brand || lowStock
            ? 'No hay productos con esos filtros.'
            : `Todavía no hay productos. Se crean al registrar una compra${canPurchase ? ' (pestaña Compras)' : ''}.`}
        </div>
      ) : (
        <div className="inventory-grid">
          {products.map(p => (
            <button
              key={p.id}
              type="button"
              className={`product-card${p.isActive ? '' : ' is-inactive'}`}
              onClick={() => navigate(`/inventory/${p.id}`)}
            >
              <div className="product-photo">
                {p.photoUrl ? <img src={p.photoUrl} alt="" loading="lazy" /> : <Package size={40} strokeWidth={1.4} />}
              </div>
              <div className="product-card__body">
                {p.brand && <span className="product-card__brand">{p.brand}</span>}
                <span className="product-card__name">{p.name}</span>
                <span className="product-card__meta">
                  {[p.presentation, CATEGORY_LABELS[p.category]].filter(Boolean).join(' · ')}
                  {!p.isActive && ' · Inactivo'}
                </span>
                <div className="product-card__footer">
                  <StockQuantity product={p} />
                  {p.salePrice !== null && <span className="product-card__price">{formatPrice(p.salePrice)}</span>}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} itemLabel="productos" />
      )}
    </PageListLayout>
  );
}
