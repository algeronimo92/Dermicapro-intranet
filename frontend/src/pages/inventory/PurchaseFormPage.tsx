import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Package, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { ProductFormModal } from '../../components/ProductFormModal';
import { LowStockIcon } from '../../components/inventory/LowStockIcon';
import { PageDetailLayout } from '../../components/templates';
import { PurchaseInvoicePicker } from '../../components/inventory/PurchaseInvoicePicker';
import { Select } from '../../components/Select';
import {
  apiErrorMessage,
  inventoryService,
  newClientRequestId,
  todayKey,
  type InvoiceSummary,
  type Product,
} from '../../services/inventory.service';
import { notifyInventoryChanged } from '../../services/notifications.service';
import type { ExtractedInvoiceItem } from '../../services/invoices.service';
import { bestProductMatch } from '../../utils/productMatch';

interface Line {
  product: Product;
  quantity: string;
}

const MAX_SUGGESTIONS = 8;

/** Una línea leída de la factura y el producto del catálogo que se le parece (si alguno). */
interface ReadItem extends ExtractedInvoiceItem {
  key: string;
  productId: string; // '' = sin producto elegido
}

export function PurchaseFormPage() {
  const navigate = useNavigate();

  const { modules } = useAuth();
  const canCreateProduct = modules.inventory.create;
  const [products, setProducts] = useState<Product[]>([]);
  const [newProductOpen, setNewProductOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [purchaseDate, setPurchaseDate] = useState(todayKey());
  const [note, setNote] = useState('');
  const [invoice, setInvoice] = useState<InvoiceSummary | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  // Lo leído de la factura con IA: se propone, y la persona decide qué agregar.
  const [readItems, setReadItems] = useState<ReadItem[]>([]);
  const [newProductName, setNewProductName] = useState('');
  const [saving, setSaving] = useState(false);
  // Un identificador por compra: reintentar tras un corte no la duplica.
  const [clientRequestId] = useState(newClientRequestId);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getAllActiveProducts()
      .then(list => { if (!cancelled) setProducts(list); })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudieron cargar los productos')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const inPurchase = useMemo(() => new Set(lines.map(l => l.product.id)), [lines]);

  const suggestions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter(p => !inPurchase.has(p.id))
      .filter(p => [p.name, p.brand, p.presentation, p.barcode].some(v => v?.toLowerCase().includes(q)))
      .slice(0, MAX_SUGGESTIONS);
  }, [products, search, inPurchase]);

  const addProduct = (product: Product) => {
    // Se renderiza la fila al instante para enfocar su cantidad: con el lector
    // de código de barras se escribe la cantidad apenas se agrega el producto.
    flushSync(() => {
      setError(null);
      setLines(prev => prev.some(l => l.product.id === product.id)
        ? prev.map(l => l.product.id === product.id ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)
        : [...prev, { product, quantity: '1' }]);
      setSearch('');
    });
    document.querySelector<HTMLInputElement>(`[data-qty="${product.id}"]`)?.select();
  };

  // Enter en el buscador: un código de barras exacto o la única coincidencia.
  const handleSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = e.currentTarget.value.trim();
    const byBarcode = code ? products.find(p => p.barcode === code) : undefined;
    const target = byBarcode ?? (suggestions.length === 1 ? suggestions[0] : undefined);
    if (target) addProduct(target);
  };

  const handleItemsRead = (items: ExtractedInvoiceItem[]) => {
    setReadItems(items.map((item, i) => ({ ...item, key: `${i}-${item.description}`, productId: bestProductMatch(item, products)?.id ?? '' })));
  };

  const dismissReadItem = (key: string) => setReadItems(prev => prev.filter(item => item.key !== key));

  /** Pasa una línea leída a la compra, con su cantidad (se puede corregir en la tabla). */
  const acceptReadItem = (item: ReadItem) => {
    const product = products.find(p => p.id === item.productId);
    if (!product) return;
    const quantity = Math.max(1, Math.round(item.quantity));
    flushSync(() => {
      setError(null);
      setLines(prev => prev.some(l => l.product.id === product.id)
        ? prev.map(l => l.product.id === product.id ? { ...l, quantity: String((Number(l.quantity) || 0) + quantity) } : l)
        : [...prev, { product, quantity: String(quantity) }]);
      dismissReadItem(item.key);
    });
  };

  const setQuantity = (productId: string, value: string) =>
    setLines(prev => prev.map(l => l.product.id === productId ? { ...l, quantity: value.replace(/\D/g, '') } : l));

  const removeLine = (productId: string) => setLines(prev => prev.filter(l => l.product.id !== productId));

  const totalUnits = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
  const invalidLine = lines.find(l => !(Number(l.quantity) >= 1));

  const save = async () => {
    if (lines.length === 0) return setError('Agrega al menos un producto a la compra');
    if (invalidLine) return setError(`Indica la cantidad de «${invalidLine.product.name}»`);
    setSaving(true);
    setError(null);
    try {
      const { id } = await inventoryService.createPurchase({
        clientRequestId,
        purchaseDate,
        invoiceId: invoice?.id ?? null,
        note: note.trim() || undefined,
        items: lines.map(l => ({ productId: l.product.id, quantity: Number(l.quantity) })),
      });
      notifyInventoryChanged();
      navigate(`/inventory/purchases/${id}`, { replace: true, state: { registered: true } });
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo registrar la compra'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageDetailLayout
      title="Registrar compra"
      subtitle="Suma stock a los productos comprados y guarda su factura"
      onBack={() => navigate('/inventory/purchases')}
      backLabel="Compras"
      isLoading={loading}
      error={loadError}
    >
      <div className="purchase-form">
        <section className="purchase-card">
          <h2>Datos de la compra</h2>
          <div className="purchase-form__row">
            <label>
              <span className="field-label">Fecha de compra *</span>
              <input
                type="date" value={purchaseDate} max={todayKey()} onChange={(e) => setPurchaseDate(e.target.value)}
                className="filter-select-modern" disabled={saving}
              />
            </label>
            <label>
              <span className="field-label">Nota (opcional)</span>
              <input
                type="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)}
                placeholder="Ej: pedido quincenal" className="filter-select-modern" disabled={saving}
              />
            </label>
          </div>
        </section>

        <section className="purchase-card">
          <h2>Factura</h2>
          <PurchaseInvoicePicker value={invoice} onChange={setInvoice} onItemsRead={handleItemsRead} disabled={saving} />
        </section>

        {readItems.length > 0 && (
          <section className="purchase-card read-items" aria-label="Productos leídos de la factura">
            <div className="purchase-card__header">
              <h2>Leído de la factura</h2>
              <button type="button" className="link-btn" onClick={() => setReadItems([])} disabled={saving}>Descartar todo</button>
            </div>
            <p className="purchase-invoice__hint">
              Revisa cada línea: elige a qué producto corresponde y agrégala. Nada suma stock hasta que registres la compra.
            </p>
            <ul className="read-items__list">
              {readItems.map(item => {
                const alreadyAdded = item.productId !== '' && inPurchase.has(item.productId);
                return (
                  <li key={item.key}>
                    <div className="read-items__text">
                      <strong>{item.quantity} × {item.description}</strong>
                      {(item.code || item.unit) && (
                        <span className="bulk-table__meta">{[item.code && `Cód. ${item.code}`, item.unit].filter(Boolean).join(' · ')}</span>
                      )}
                      {!Number.isInteger(item.quantity) && (
                        <span className="bulk-table__meta read-items__warn">La cantidad no es entera: revísala al agregar.</span>
                      )}
                    </div>
                    <Select
                      value={item.productId}
                      onChange={(e) => setReadItems(prev => prev.map(r => r.key === item.key ? { ...r, productId: e.target.value } : r))}
                      options={[{ value: '', label: 'Elige el producto…' },
                        ...products.map(p => ({ value: p.id, label: [p.name, p.presentation].filter(Boolean).join(' · ') }))]}
                      size="sm"
                      aria-label={`Producto para ${item.description}`}
                    />
                    <div className="read-items__actions">
                      <button type="button" className="action-btn primary" onClick={() => acceptReadItem(item)} disabled={saving || item.productId === ''}>
                        {alreadyAdded ? 'Sumar' : 'Agregar'}
                      </button>
                      {canCreateProduct && item.productId === '' && (
                        <button type="button" className="action-btn secondary" onClick={() => { setNewProductName(item.description); setNewProductOpen(true); }} disabled={saving}>
                          Es nuevo
                        </button>
                      )}
                      <button type="button" className="icon-btn-plain" onClick={() => dismissReadItem(item.key)} aria-label={`Descartar ${item.description}`} disabled={saving}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="purchase-card">
          <div className="purchase-card__header">
            <h2>Productos</h2>
            {canCreateProduct && (
              <button type="button" className="action-btn secondary" onClick={() => setNewProductOpen(true)} disabled={saving}>
                <Plus size={16} aria-hidden /> Producto nuevo
              </button>
            )}
          </div>

          <div className="purchase-search">
            <input
              type="text" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={handleSearchKey}
              placeholder="Buscar producto o escanear código de barras…" className="filter-select-modern"
              aria-label="Buscar producto o escanear código de barras" disabled={saving}
            />
            {suggestions.length > 0 && (
              <ul className="purchase-search__results" role="listbox">
                {suggestions.map(p => (
                  <li key={p.id}>
                    <button type="button" onClick={() => addProduct(p)}>
                      <span className="purchase-search__name">{p.name} <LowStockIcon product={p} /></span>
                      <span className="purchase-search__meta">
                        {[p.brand, p.presentation].filter(Boolean).join(' · ')} · Stock {p.stock}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {search.trim() && suggestions.length === 0 && (
              <p className="purchase-invoice__hint">
                Ningún producto coincide.{' '}
                {canCreateProduct && (
                  <button type="button" className="link-btn" onClick={() => setNewProductOpen(true)} disabled={saving}>
                    Crear «{search.trim()}» como producto nuevo
                  </button>
                )}
              </p>
            )}
          </div>

          {lines.length === 0 ? (
            <div className="inventory-empty purchase-lines__empty">
              <Package size={28} strokeWidth={1.4} aria-hidden /> Busca y agrega los productos que llegaron.
            </div>
          ) : (
            <div className="table-container">
              <table className="table purchase-lines">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th style={{ textAlign: 'right' }}>Stock actual</th>
                    <th style={{ textAlign: 'right' }}>Cantidad comprada</th>
                    <th style={{ textAlign: 'right' }}>Quedará</th>
                    <th aria-label="Quitar" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map(l => (
                    <tr key={l.product.id}>
                      <td>
                        <span className="bulk-table__name">{l.product.name}</span>
                        <span className="bulk-table__meta">{[l.product.brand, l.product.presentation].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td style={{ textAlign: 'right' }}>{l.product.stock}</td>
                      <td style={{ textAlign: 'right' }}>
                        <input
                          data-qty={l.product.id} inputMode="numeric" value={l.quantity}
                          onChange={(e) => setQuantity(l.product.id, e.target.value)}
                          onFocus={(e) => e.target.select()}
                          className="bulk-cell bulk-cell--qty" aria-label={`Cantidad de ${l.product.name}`} disabled={saving}
                        />
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{l.product.stock + (Number(l.quantity) || 0)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <button type="button" className="icon-btn-plain" onClick={() => removeLine(l.product.id)} aria-label={`Quitar ${l.product.name}`} disabled={saving}>
                          <Trash2 size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <div className="bulk-footer">
          <span className="bulk-footer__summary">
            {lines.length === 0 ? 'Sin productos todavía.' : `${lines.length} producto(s) · ${totalUnits} unidad(es)`}
            {!invoice && lines.length > 0 && ' · sin factura'}
          </span>
          <div className="bulk-footer__actions">
            <button type="button" className="action-btn secondary" onClick={() => navigate('/inventory/purchases')} disabled={saving}>
              Cancelar
            </button>
            <button type="button" className="action-btn primary" onClick={save} disabled={saving || lines.length === 0}>
              {saving ? 'Registrando...' : 'Registrar compra'}
            </button>
          </div>
        </div>
      </div>

      {/* Producto que llega por primera vez: se crea su ficha (sin stock) y
          entra a esta compra con su cantidad. */}
      <ProductFormModal
        isOpen={newProductOpen}
        onClose={() => { setNewProductOpen(false); setNewProductName(''); }}
        initialName={newProductName || search.trim()}
        brands={[...new Set(products.flatMap(p => (p.brand ? [p.brand] : [])))].sort()}
        onSaved={(product) => {
          setProducts(prev => [...prev, product]);
          // Creado desde una línea leída: queda elegido en esa línea, con su cantidad por confirmar.
          const pending = newProductName ? readItems.find(item => item.description === newProductName && item.productId === '') : undefined;
          if (pending) setReadItems(prev => prev.map(item => item.key === pending.key ? { ...item, productId: product.id } : item));
          else addProduct(product);
        }}
      />
    </PageDetailLayout>
  );
}
