import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Package, Trash2 } from 'lucide-react';
import { PageDetailLayout } from '../../components/templates';
import { Select } from '../../components/Select';
import { ReturnReviewModal } from '../../components/inventory/ReturnReviewModal';
import {
  isLostResponse,
  returnLineError,
  reviewReturnLines,
  supplierSuggestions,
  type ReturnLineDraft,
} from '../../components/inventory/ReturnRules';
import {
  apiErrorMessage,
  inventoryService,
  newClientRequestId,
  replayMismatchId,
  RETURN_REASON_LABELS,
  todayKey,
  type Product,
  type SupplierReturnReason,
} from '../../services/inventory.service';
import { notifyInventoryChanged } from '../../services/notifications.service';
import { matchesProductQuery } from '../../utils/productSearch';
import '../../styles/inventory-returns.css';

interface Line extends ReturnLineDraft {
  product: Product;
}

const MAX_SUGGESTIONS = 8;
const REASON_ENTRIES = Object.entries(RETURN_REASON_LABELS).map(([value, label]) => ({ value, label }));
const REASON_OPTIONS = [{ value: '', label: 'Elige el motivo' }, ...REASON_ENTRIES];
const LINE_REASON_OPTIONS = [{ value: '', label: 'El motivo general' }, ...REASON_ENTRIES];

const LOST_RESPONSE = 'No sabemos si la devolución se guardó: se cortó la conexión. Revisa la señal y vuelve a pulsar «Registrar devolución»; si ya se había guardado, te llevamos a ella sin repetirla.';

/** Registrar una devolución al proveedor: resta stock y guarda por qué. */
export function SupplierReturnFormPage() {
  const navigate = useNavigate();
  const id = useId();

  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [returnDate, setReturnDate] = useState(todayKey());
  const [reason, setReason] = useState<SupplierReturnReason | ''>('');
  const [supplierName, setSupplierName] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  // Un identificador por devolución: reintentar tras un corte no la duplica.
  const [clientRequestId, setClientRequestId] = useState(newClientRequestId);
  // La devolución que quedó registrada cuando un reintento traía otra cosa.
  const [registeredBefore, setRegisteredBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getAllActiveProducts()
      .then(list => { if (!cancelled) setProducts(list); })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudieron cargar los productos')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    // Proveedores ya usados, para no escribir el mismo de tres maneras. Si no
    // cargan, el campo sigue siendo texto libre.
    inventoryService.getSupplierReturns({ limit: 100 })
      .then(res => { if (!cancelled) setSuppliers(supplierSuggestions(res.data.map(r => r.supplierName))); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const inReturn = useMemo(() => new Set(lines.map(l => l.product.id)), [lines]);

  // Sin tildes y con varias palabras («crema avene»). Sólo se puede devolver
  // lo que hay en stock; lo ya agregado no se repite.
  const matches = useMemo(
    () => (search.trim() ? products.filter(p => matchesProductQuery(p, search)) : []),
    [products, search],
  );
  const suggestions = useMemo(
    () => matches.filter(p => p.stock > 0 && !inReturn.has(p.id)).slice(0, MAX_SUGGESTIONS),
    [matches, inReturn],
  );
  const alreadyAdded = matches.filter(p => inReturn.has(p.id));
  const withoutStock = matches.filter(p => p.stock <= 0 && !inReturn.has(p.id));

  const addProduct = (product: Product) => {
    flushSync(() => {
      setError(null);
      setLines(prev => [...prev, { product, quantity: '1', reason: '' }]);
      setSearch('');
    });
    document.querySelector<HTMLInputElement>(`[data-qty="${product.id}"]`)?.select();
  };

  const focusLine = (productId: string) => {
    setSearch('');
    document.querySelector<HTMLInputElement>(`[data-qty="${productId}"]`)?.select();
  };

  const handleSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = e.currentTarget.value.trim();
    const byBarcode = code ? suggestions.find(p => p.barcode === code) : undefined;
    const target = byBarcode ?? (suggestions.length === 1 ? suggestions[0] : undefined);
    if (target) addProduct(target);
  };

  const setQuantity = (productId: string, value: string) =>
    setLines(prev => prev.map(l => l.product.id === productId ? { ...l, quantity: value.replace(/\D/g, '') } : l));

  const setLineReason = (productId: string, value: string) =>
    setLines(prev => prev.map(l => l.product.id === productId ? { ...l, reason: value as SupplierReturnReason | '' } : l));

  const removeLine = (productId: string) => setLines(prev => prev.filter(l => l.product.id !== productId));

  // «Otro» (general o de algún producto) pide explicar en la nota.
  const needsNote = reason === 'other' || lines.some(l => l.reason === 'other');
  const totalUnits = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
  const review = useMemo(() => (reason ? reviewReturnLines(lines, reason) : []), [lines, reason]);

  // Primero se revisa: una devolución no se modifica después.
  const openReview = () => {
    if (!reason) return setError('Elige el motivo de la devolución');
    if (!returnDate) return setError('Indica la fecha de la devolución');
    if (needsNote && !note.trim()) return setError('Con el motivo «Otro», explica en la nota por qué se devuelve');
    if (lines.length === 0) return setError('Agrega al menos un producto a devolver');
    const invalid = lines.find(l => returnLineError(l));
    if (invalid) return setError(`«${invalid.product.name}»: ${returnLineError(invalid)}`);
    setError(null);
    setReviewError(null);
    setReviewOpen(true);
  };

  const save = async () => {
    if (!reason) return;
    setSaving(true);
    setReviewError(null);
    try {
      const { id: returnId } = await inventoryService.createSupplierReturn({
        clientRequestId,
        returnDate,
        reason,
        supplierName: supplierName.trim() || undefined,
        note: note.trim() || undefined,
        items: lines.map(l => ({ productId: l.product.id, quantity: Number(l.quantity), ...(l.reason && { reason: l.reason }) })),
      });
      // También si el servidor dice que ya estaba registrada (reintento): es la misma.
      notifyInventoryChanged();
      navigate(`/inventory/returns/${returnId}`, { replace: true, state: { registered: true } });
    } catch (err) {
      const existing = replayMismatchId(err);
      if (existing) {
        setClientRequestId(newClientRequestId());
        setRegisteredBefore(existing);
        setReviewOpen(false);
        setError(apiErrorMessage(err, 'Esta devolución ya estaba registrada'));
        return;
      }
      setReviewError(isLostResponse(err) ? LOST_RESPONSE : apiErrorMessage(err, 'No se pudo registrar la devolución'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageDetailLayout
      title="Registrar devolución"
      subtitle="Productos que se devuelven al proveedor: se descuentan del stock y queda el motivo"
      onBack={() => navigate('/inventory/returns')}
      backLabel="Devoluciones"
      isLoading={loading}
      error={loadError}
    >
      <div className="purchase-form">
        <section className="purchase-card">
          <h2>Datos de la devolución</h2>
          <div className="return-form__grid">
            <div className="return-form__field">
              <label className="field-label" htmlFor={`${id}-date`}>Fecha *</label>
              <input
                id={`${id}-date`} type="date" value={returnDate} max={todayKey()} onChange={(e) => setReturnDate(e.target.value)}
                className="filter-select-modern" disabled={saving}
              />
            </div>
            <div className="return-form__field">
              <Select
                label="Motivo general *"
                value={reason}
                onChange={(e) => { setError(null); setReason(e.target.value as SupplierReturnReason | ''); }}
                options={REASON_OPTIONS}
              />
            </div>
            <div className="return-form__field">
              <label className="field-label" htmlFor={`${id}-supplier`}>Proveedor (opcional)</label>
              <input
                id={`${id}-supplier`} type="text" value={supplierName} maxLength={150} onChange={(e) => setSupplierName(e.target.value)}
                placeholder="Ej: Distribuidora Dermo" className="filter-select-modern" disabled={saving}
                list={`${id}-suppliers`} autoComplete="off"
              />
              <datalist id={`${id}-suppliers`}>
                {suppliers.map(s => <option key={s} value={s} />)}
              </datalist>
            </div>
            <div className="return-form__field return-form__note">
              <label className="field-label" htmlFor={`${id}-note`}>Nota {needsNote ? '*' : '(opcional)'}</label>
              <input
                id={`${id}-note`} type="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)}
                placeholder={needsNote ? '¿Por qué se devuelve?' : 'Ej: vencen en enero, caja golpeada'}
                className="filter-select-modern" disabled={saving}
              />
            </div>
          </div>
          <p className="return-form__hint">
            Sólo para lo que vuelve al proveedor. Lo que se rompe, vence o se regala en la clínica se anota al contar.
          </p>
        </section>

        <section className="purchase-card">
          <h2>Productos</h2>
          <div className="purchase-search">
            <label className="inventory-sr-only" htmlFor={`${id}-search`}>Buscar producto o escanear código de barras</label>
            <input
              id={`${id}-search`} type="search" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={handleSearchKey}
              placeholder="Buscar producto o escanear código de barras…" className="filter-select-modern"
              disabled={saving} autoComplete="off"
            />
            {suggestions.length > 0 && (
              <ul className="purchase-search__results">
                {suggestions.map(p => (
                  <li key={p.id}>
                    <button type="button" onClick={() => addProduct(p)}>
                      <span className="purchase-search__name">{p.name}</span>
                      <span className="purchase-search__meta">
                        {[p.brand, p.presentation].filter(Boolean).join(' · ')} · Stock {p.stock}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {search.trim() && suggestions.length === 0 && (
              <div className="purchase-invoice__hint return-search__empty" role="status">
                {alreadyAdded.length > 0 ? (
                  <>
                    Ya está en esta devolución:{' '}
                    {alreadyAdded.slice(0, 3).map(p => (
                      <button key={p.id} type="button" className="link-btn" onClick={() => focusLine(p.id)}>{p.name}</button>
                    ))}
                    . Cambia su cantidad abajo.
                  </>
                ) : withoutStock.length > 0 ? (
                  <>«{withoutStock[0].name}» no tiene stock: no hay unidades que devolver.</>
                ) : (
                  <>Ningún producto activo coincide.</>
                )}
              </div>
            )}
          </div>

          {lines.length === 0 ? (
            <div className="inventory-empty purchase-lines__empty">
              <Package size={28} strokeWidth={1.4} aria-hidden /> Busca y agrega los productos que se devuelven.
            </div>
          ) : (
            <div className="table-container">
              {/* En celular cada línea se ve como tarjeta (inventory-returns.css). */}
              <table className="table purchase-lines return-lines">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Motivo</th>
                    <th style={{ textAlign: 'right' }}>Stock actual</th>
                    <th style={{ textAlign: 'right' }}>Cantidad devuelta</th>
                    <th style={{ textAlign: 'right' }}>Quedará</th>
                    <th aria-label="Quitar" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map(l => {
                    const after = l.product.stock - (Number(l.quantity) || 0);
                    const lineError = returnLineError(l);
                    return (
                      <tr key={l.product.id} className={lineError && l.quantity !== '' ? 'is-invalid' : undefined}>
                        <td className="return-lines__product">
                          <span className="bulk-table__name">{l.product.name}</span>
                          <span className="bulk-table__meta">{[l.product.brand, l.product.presentation].filter(Boolean).join(' · ')}</span>
                        </td>
                        <td data-label="Motivo" className="return-lines__reason">
                          <Select
                            value={l.reason}
                            onChange={(e) => setLineReason(l.product.id, e.target.value)}
                            options={LINE_REASON_OPTIONS}
                            size="sm"
                            aria-label={`Motivo de ${l.product.name}`}
                          />
                        </td>
                        <td data-label="Stock actual" className="return-lines__num">{l.product.stock}</td>
                        <td data-label="Devuelve" className="return-lines__num">
                          <input
                            data-qty={l.product.id} inputMode="numeric" value={l.quantity}
                            onChange={(e) => setQuantity(l.product.id, e.target.value)}
                            onFocus={(e) => e.target.select()}
                            className="bulk-cell bulk-cell--qty return-lines__qty" aria-label={`Cantidad devuelta de ${l.product.name}`} disabled={saving}
                            aria-invalid={Boolean(lineError)}
                          />
                        </td>
                        <td data-label="Quedará" className={`return-lines__num return-lines__after${after < 0 ? ' bulk-table__after is-error' : ''}`}>
                          {after}
                          {lineError && l.quantity !== '' && <span className="return-lines__error">{lineError}</span>}
                        </td>
                        <td className="return-lines__remove">
                          <button type="button" className="icon-btn-plain" onClick={() => removeLine(l.product.id)} aria-label={`Quitar ${l.product.name}`} disabled={saving}>
                            <Trash2 size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="bulk-footer">
          <span className="bulk-footer__summary">
            {lines.length === 0 ? 'Sin productos todavía.' : `${lines.length} producto(s) · ${totalUnits} unidad(es) a devolver`}
          </span>
          {error && (
            <div className="alert alert-error return-form__error" role="alert">
              {error}
              {registeredBefore && <> <Link to={`/inventory/returns/${registeredBefore}`}>Ver la devolución registrada</Link></>}
            </div>
          )}
          <div className="bulk-footer__actions">
            <button type="button" className="action-btn secondary" onClick={() => navigate('/inventory/returns')} disabled={saving}>
              Cancelar
            </button>
            <button type="button" className="action-btn primary" onClick={openReview} disabled={saving || lines.length === 0}>
              Revisar y registrar
            </button>
          </div>
        </div>
      </div>

      {reviewOpen && reason && returnDate && (
        <ReturnReviewModal
          isOpen
          onClose={() => setReviewOpen(false)}
          onConfirm={save}
          lines={review}
          returnDate={returnDate}
          generalReason={reason}
          supplierName={supplierName}
          note={note}
          saving={saving}
          error={reviewError}
        />
      )}
    </PageDetailLayout>
  );
}
