import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { AlertTriangle, History, Package, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Modal } from '../../components/Modal';
import { ProductFormModal } from '../../components/ProductFormModal';
import { LowStockIcon } from '../../components/inventory/LowStockIcon';
import { PageDetailLayout } from '../../components/templates';
import { PurchaseInvoicePicker } from '../../components/inventory/PurchaseInvoicePicker';
import { isPendingInvoice, type PendingInvoiceError, type PurchaseInvoiceValue } from '../../components/inventory/pendingInvoice';
import { saveErrorInfo } from '../../utils/invoiceEntry';
import { PurchaseReviewModal } from '../../components/inventory/PurchaseReviewModal';
import { ReadInvoiceLines } from '../../components/inventory/ReadInvoiceLines';
import { SimilarProductsModal } from '../../components/inventory/SimilarProductsModal';
import {
  clearPurchaseDraft,
  loadPurchaseDraft,
  savePurchaseDraft,
  type PurchaseDraft,
} from '../../components/inventory/purchaseDraft';
import {
  initialLoadWarning,
  isInitialLoadNote,
  toReadItems,
  toggleInitialLoadNote,
  type ReadItem,
} from '../../components/inventory/purchaseLines';
import {
  apiErrorMessage,
  inventoryService,
  newClientRequestId,
  replayMismatchId,
  todayKey,
  type Product,
} from '../../services/inventory.service';
import { notifyInventoryChanged } from '../../services/notifications.service';
import { invoicesService, type ExtractedInvoiceItem } from '../../services/invoices.service';
import { matchProduct, presentationMismatch, rankProductMatches, similarProducts } from '../../utils/productMatch';
import { descriptionKey, matchesProductQuery } from '../../utils/productSearch';
import { formatDateTime } from '../../utils/dateUtils';
import '../../styles/inventory-purchases.css';

interface Line {
  product: Product;
  quantity: string;
  /** Línea de la factura de la que salió, para compararla con el producto. */
  fromInvoice?: string;
}

const MAX_SUGGESTIONS = 8;
const MAX_ITEM_QUANTITY = 100_000; // igual que el servidor
const AUTOSAVE_MS = 400;

type Phase = 'loading' | 'offer' | 'ready';

/** Pedido de crear un producto: desde el buscador (forKey null) o desde una línea leída. */
interface NewProductRequest {
  name: string;
  forKey: string | null;
}

/**
 * Un corte de señal justo al guardar deja sin respuesta: no se sabe si la
 * compra se registró. No se afirma «no se pudo»; el reintento con el mismo
 * identificador devuelve la compra si ya estaba.
 */
function saveErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err) && !err.response) {
    return 'Se perdió la conexión y no sabemos si la compra se guardó. Revisa la señal y vuelve a tocar «Registrar compra» sin cambiar nada: si ya se había guardado, te llevamos a ella sin duplicarla.';
  }
  return apiErrorMessage(err, 'No se pudo registrar la compra');
}

const addQuantity = (prev: Line[], product: Product, quantity: number, fromInvoice?: string): Line[] =>
  prev.some(l => l.product.id === product.id)
    ? prev.map(l => l.product.id === product.id
      ? { ...l, quantity: String((Number(l.quantity) || 0) + quantity), fromInvoice: l.fromInvoice ?? fromInvoice }
      : l)
    : [...prev, { product, quantity: String(quantity), ...(fromInvoice && { fromInvoice }) }];

export function PurchaseFormPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { modules, user } = useAuth();
  const userId = user?.id ?? null;
  const canCreateProduct = modules.inventory.create;

  // Lo que llega en la dirección se lee una sola vez: la ficha del producto
  // manda ?products=<id> y el conteo ?returnTo=count.
  const [urlProductIds] = useState(() => (searchParams.get('products') ?? '').split(',').map(s => s.trim()).filter(Boolean));
  const returnToCount = searchParams.get('returnTo') === 'count';
  const backTo = returnToCount ? '/inventory/counts/new' : '/inventory/purchases';

  const [products, setProducts] = useState<Product[]>([]);
  const [phase, setPhase] = useState<Phase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draftOffer, setDraftOffer] = useState<PurchaseDraft | null>(null);
  const [notices, setNotices] = useState<string[]>([]);

  const [purchaseDate, setPurchaseDate] = useState(todayKey());
  const [note, setNote] = useState('');
  // Elegida de Facturas (ya guardada) o preparada aquí (se guarda al registrar la compra).
  const [invoice, setInvoice] = useState<PurchaseInvoiceValue | null>(null);
  const [invoiceSaveError, setInvoiceSaveError] = useState<PendingInvoiceError | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  // Lo leído de la factura con IA: se propone y la persona decide qué agregar.
  const [readItems, setReadItems] = useState<ReadItem[]>([]);
  const [readTotal, setReadTotal] = useState(0);
  const [readAdded, setReadAdded] = useState(0);
  const [readBatch, setReadBatch] = useState(0);
  const [lastDismissed, setLastDismissed] = useState<{ item: ReadItem; index: number } | null>(null);
  // Lo elegido para cada línea leída: el servidor lo recuerda para el proveedor.
  const [aliases, setAliases] = useState<{ description: string; productId: string }[]>([]);
  // Un identificador por compra: reintentar tras un corte no la duplica.
  const [clientRequestId, setClientRequestId] = useState(newClientRequestId);
  // La compra que quedó registrada cuando un reintento traía otra cosa.
  const [registeredBefore, setRegisteredBefore] = useState<string | null>(null);

  const [newProduct, setNewProduct] = useState<NewProductRequest | null>(null);
  const [similar, setSimilar] = useState<(NewProductRequest & { list: Product[] }) | null>(null);
  const [discardAllOpen, setDiscardAllOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ya registrada: no volver a guardar el borrador mientras se navega.
  const doneRef = useRef(false);
  const productsRef = useRef<Product[]>([]);
  // Producto cuya cantidad se enfoca apenas aparece su fila.
  const focusRef = useRef<string | null>(null);
  const readCardRef = useRef<HTMLDivElement>(null);

  const productsById = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const inPurchase = useMemo(() => new Set(lines.map(l => l.product.id)), [lines]);

  /** Agrega los productos de ?products= (cantidad 1) a las líneas dadas. */
  const withUrlProducts = useCallback((base: Line[], catalog: Product[]): Line[] => {
    const byId = new Map(catalog.map(p => [p.id, p]));
    let next = base;
    for (const id of urlProductIds) {
      const product = byId.get(id); // un id inactivo o inexistente se ignora
      if (product && !next.some(l => l.product.id === id)) next = [...next, { product, quantity: '1' }];
    }
    const last = [...urlProductIds].reverse().find(id => byId.has(id));
    if (last) focusRef.current = last;
    return next;
  }, [urlProductIds]);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getAllActiveProducts()
      .then(list => {
        if (cancelled) return;
        setProducts(list);
        const draft = userId ? loadPurchaseDraft(userId) : null;
        if (draft) {
          setDraftOffer(draft);
          setPhase('offer');
        } else {
          setLines(prev => withUrlProducts(prev, list));
          setPhase('ready');
        }
      })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudieron cargar los productos')); });
    return () => { cancelled = true; };
  }, [userId, withUrlProducts]);

  // Foco en la cantidad del producto recién agregado (con lector de código de
  // barras se escribe la cantidad apenas aparece la fila).
  useEffect(() => {
    const id = focusRef.current;
    if (!id) return;
    focusRef.current = null;
    document.querySelector<HTMLInputElement>(`[data-qty="${id}"]`)?.select();
  }, [lines]);

  // El catálogo al día para la respuesta de los alias (que llega después).
  useEffect(() => { productsRef.current = products; }, [products]);

  // Borrador en cada cambio (no sólo al salir: en el celular el aviso de
  // cierre del navegador no es fiable). Sólo después de decidir si se retoma
  // el anterior, para no pisarlo.
  useEffect(() => {
    if (phase !== 'ready' || !userId || doneRef.current) return;
    const timer = setTimeout(() => {
      if (doneRef.current) return;
      savePurchaseDraft(userId, {
        clientRequestId,
        purchaseDate,
        note,
        // Una factura preparada lleva fotos: no cabe en el borrador. Al retomarlo
        // se vuelve a adjuntar y leer, así que tampoco se guardan sus líneas leídas.
        ...(isPendingInvoice(invoice)
          ? { invoice: null, readItems: [], readTotal: 0, readAdded: 0, aliases: [] }
          : { invoice, readItems, readTotal, readAdded, aliases }),
        lines: lines.map(l => ({ productId: l.product.id, quantity: l.quantity, ...(l.fromInvoice && { fromInvoice: l.fromInvoice }) })),
      });
    }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [phase, userId, clientRequestId, purchaseDate, note, invoice, lines, readItems, readTotal, readAdded, aliases]);

  // Lo que la persona eligió antes para este proveedor va primero, marcado
  // como propuesta (sigue pidiendo confirmación).
  const issuerRuc = invoice?.issuerRuc ?? '';
  useEffect(() => {
    if (readBatch === 0 || !/^\d{11}$/.test(issuerRuc)) return;
    let cancelled = false;
    inventoryService.getInvoiceAliases(issuerRuc)
      .then(found => {
        if (cancelled || found.length === 0) return;
        const byKey = new Map(found.map(a => [a.descriptionKey, a.productId]));
        const byId = new Map(productsRef.current.map(p => [p.id, p]));
        setReadItems(prev => prev.map(item => {
          if (item.source === 'chosen') return item;
          const product = byId.get(byKey.get(descriptionKey(item.description)) ?? '');
          if (!product) return item;
          return { ...item, productId: product.id, source: 'alias', presentationWarning: presentationMismatch(item.description, product) };
        }));
      })
      .catch(() => { /* Es sólo una ayuda: sin alias se propone por parecido. */ });
    return () => { cancelled = true; };
  }, [issuerRuc, readBatch]);

  const resumeDraft = async (draft: PurchaseDraft) => {
    const found: string[] = [];
    const kept: Line[] = draft.lines.flatMap(l => {
      const product = productsById.get(l.productId);
      return product ? [{ product, quantity: l.quantity, ...(l.fromInvoice && { fromInvoice: l.fromInvoice }) }] : [];
    });
    if (kept.length < draft.lines.length) {
      found.push(`${draft.lines.length - kept.length} producto(s) del borrador ya no están activos y se quitaron.`);
    }
    let items = draft.readItems.map(item => (item.productId && !productsById.has(item.productId)
      ? { ...item, productId: '', source: 'none' as const, presentationWarning: false } : item));
    let draftInvoice = draft.invoice;
    // La factura pudo ligarse a otra compra mientras tanto (o eliminarse).
    if (draftInvoice && modules.invoices.view) {
      try {
        const available = await inventoryService.getAvailableInvoices();
        // La lista trae como mucho 50: si viene llena y no está, no se sabe;
        // se conserva y el servidor decide al registrar.
        if (available.length < 50 && !available.some(a => a.id === draftInvoice?.id)) {
          found.push('La factura del borrador ya no está disponible (se ligó a una compra o se eliminó). Elige otra o registra la compra sin factura.');
          draftInvoice = null;
          items = [];
        }
      } catch {
        // Sin poder comprobarlo se conserva: el servidor la vuelve a validar al registrar.
      }
    } else if (draftInvoice) {
      draftInvoice = null;
      items = [];
    }
    setClientRequestId(draft.clientRequestId);
    setPurchaseDate(draft.purchaseDate);
    setNote(draft.note);
    setInvoice(draftInvoice);
    setReadItems(items);
    setReadTotal(draftInvoice ? draft.readTotal : 0);
    setReadAdded(draftInvoice ? draft.readAdded : 0);
    setAliases(draftInvoice ? draft.aliases : []);
    setLines(withUrlProducts(kept, products));
    setNotices(found);
    setDraftOffer(null);
    setPhase('ready');
  };

  const startOver = () => {
    if (userId) clearPurchaseDraft(userId);
    setClientRequestId(newClientRequestId());
    setLines(withUrlProducts([], products));
    setDraftOffer(null);
    setPhase('ready');
  };

  const suggestions = useMemo(() => {
    if (!search.trim()) return [];
    return products.filter(p => matchesProductQuery(p, search)).slice(0, MAX_SUGGESTIONS);
  }, [products, search]);

  const addProduct = (product: Product) => {
    setError(null);
    setLines(prev => addQuantity(prev, product, 1));
    setSearch('');
    focusRef.current = product.id;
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

  const clearReadItems = () => {
    setReadItems([]);
    setReadTotal(0);
    setReadAdded(0);
    setAliases([]);
    setLastDismissed(null);
  };

  // Al quitar o cambiar la factura, sus líneas leídas dejan de proponerse.
  const changeInvoice = (next: PurchaseInvoiceValue | null, options?: { keepRead?: boolean }) => {
    const key = (v: PurchaseInvoiceValue | null) => (v && !isPendingInvoice(v) ? v.id : v);
    if (!options?.keepRead && key(next) !== key(invoice)) clearReadItems();
    setInvoiceSaveError(null);
    setInvoice(next);
  };

  const handleItemsRead = (items: ExtractedInvoiceItem[]) => {
    const batch = Date.now().toString(36);
    setReadItems(toReadItems(items, item => {
      const match = matchProduct(item, products);
      return match && { productId: match.product.id, presentationWarning: match.presentationWarning };
    }, batch));
    setReadTotal(items.length);
    setReadAdded(0);
    setLastDismissed(null);
    setReadBatch(n => n + 1);
  };

  const updateReadItem = (key: string, patch: Partial<ReadItem>) =>
    setReadItems(prev => prev.map(item => (item.key === key ? { ...item, ...patch } : item)));

  const acceptReadItem = (item: ReadItem) => {
    const product = productsById.get(item.productId);
    const quantity = Number(item.quantityText);
    if (!product || !(quantity >= 1)) return;
    setError(null);
    setLines(prev => addQuantity(prev, product, quantity, item.description));
    setReadItems(prev => prev.filter(r => r.key !== item.key));
    setReadAdded(n => n + 1);
    setAliases(prev => [...prev.filter(a => a.description !== item.description), { description: item.description, productId: product.id }]);
    setLastDismissed(null);
  };

  const dismissReadItem = (key: string) => {
    const index = readItems.findIndex(item => item.key === key);
    if (index < 0) return;
    setLastDismissed({ item: readItems[index], index });
    setReadItems(prev => prev.filter(item => item.key !== key));
  };

  const undoDismiss = () => {
    if (!lastDismissed) return;
    const { item, index } = lastDismissed;
    setReadItems(prev => [...prev.slice(0, index), item, ...prev.slice(index)]);
    setLastDismissed(null);
  };

  /** Antes de crear un producto se muestran los parecidos («¿Es alguno de estos?»). */
  const requestNewProduct = (request: NewProductRequest, item?: ReadItem) => {
    const lookalikes = new Map<string, Product>();
    if (item) for (const match of rankProductMatches(item, products, 5)) lookalikes.set(match.product.id, match.product);
    for (const product of similarProducts(request.name, products, 5)) lookalikes.set(product.id, product);
    const list = [...lookalikes.values()].slice(0, 5);
    if (list.length > 0) setSimilar({ ...request, list });
    else setNewProduct(request);
  };

  const pickExisting = (product: Product) => {
    if (similar?.forKey) {
      const item = readItems.find(r => r.key === similar.forKey);
      updateReadItem(similar.forKey, {
        productId: product.id, source: 'chosen', presentationWarning: item ? presentationMismatch(item.description, product) : false,
      });
    } else {
      addProduct(product);
    }
    setSimilar(null);
  };

  const setQuantity = (productId: string, value: string) =>
    setLines(prev => prev.map(l => (l.product.id === productId ? { ...l, quantity: value.replace(/\D/g, '').slice(0, 6) } : l)));

  const removeLine = (productId: string) => setLines(prev => prev.filter(l => l.product.id !== productId));

  const totalUnits = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);

  const openReview = () => {
    // Una fecha borrada o a medio escribir en el celular deja el campo vacío.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate) || Number.isNaN(new Date(`${purchaseDate}T00:00:00Z`).getTime())) {
      return setError('Indica la fecha de compra');
    }
    if (purchaseDate > todayKey()) return setError('La fecha de compra no puede ser futura');
    if (lines.length === 0) return setError('Agrega al menos un producto a la compra');
    const invalid = lines.find(l => !(Number(l.quantity) >= 1) || Number(l.quantity) > MAX_ITEM_QUANTITY);
    if (invalid) return setError(`Indica la cantidad de «${invalid.product.name}» (entre 1 y ${MAX_ITEM_QUANTITY.toLocaleString('es-PE')})`);
    setError(null);
    setReviewOpen(true);
  };

  const register = async () => {
    setSaving(true);
    setError(null);
    try {
      const chosen = invoice ? aliases.filter(a => inPurchase.has(a.productId)) : [];
      // La factura preparada se guarda recién ahora, junto con la compra. Si la
      // compra falla después, la factura ya guardada queda elegida: reintentar
      // no la duplica.
      let invoiceId: string | null = null;
      if (isPendingInvoice(invoice)) {
        let saved: { id: string };
        try {
          saved = await invoicesService.create(invoice.form);
        } catch (err) {
          // El detalle y cómo seguir van en la tarjeta de la factura (corregirla,
          // usarla sin la foto o usar la ya registrada) sin perder lo leído.
          setInvoiceSaveError(saveErrorInfo(err, 'No se pudo guardar el comprobante'));
          setError('La compra no se registró porque no se pudo guardar su factura. Revísala en la sección Factura.');
          setReviewOpen(false);
          return;
        }
        invoiceId = saved.id;
        setInvoice({
          id: saved.id, documentType: invoice.documentType, series: invoice.series, number: invoice.number,
          issuerRuc: invoice.issuerRuc, issuerName: invoice.issuerName, issueDate: invoice.issueDate,
          currency: invoice.currency, total: invoice.total,
        });
      } else if (invoice) {
        invoiceId = invoice.id;
      }
      const { id } = await inventoryService.createPurchase({
        clientRequestId,
        purchaseDate,
        invoiceId,
        note: note.trim() || undefined,
        items: lines.map(l => ({ productId: l.product.id, quantity: Number(l.quantity) })),
        ...(chosen.length > 0 && { aliases: chosen }),
      });
      doneRef.current = true;
      if (userId) clearPurchaseDraft(userId);
      notifyInventoryChanged();
      // Desde el conteo se vuelve a él: retoma su borrador con el stock nuevo.
      if (returnToCount) navigate('/inventory/counts/new', { replace: true, state: { purchaseRegistered: id } });
      else navigate(`/inventory/purchases/${id}`, { replace: true, state: { registered: true } });
    } catch (err) {
      const existing = replayMismatchId(err);
      if (existing) {
        // Esa compra ya quedó registrada con lo de antes. Lo que está ahora en
        // pantalla, si se vuelve a registrar, es una compra nueva.
        setClientRequestId(newClientRequestId());
        setRegisteredBefore(existing);
        setReviewOpen(false);
      }
      setError(saveErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const reviewPending = () => {
    setReviewOpen(false);
    readCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const initialLoad = isInitialLoadNote(note);
  const initialWarnings = initialLoad ? lines.filter(l => l.product.stock > 0).length : 0;

  return (
    <PageDetailLayout
      title="Registrar compra"
      subtitle="Suma stock a los productos comprados y guarda su factura"
      onBack={() => navigate(backTo)}
      backLabel={returnToCount ? 'Conteo' : 'Compras'}
      isLoading={phase === 'loading' && !loadError}
      error={loadError}
    >
      {phase === 'offer' && draftOffer && (
        <section className="purchase-card draft-offer" aria-labelledby="draft-offer-title">
          <History size={22} aria-hidden />
          <div>
            <h2 id="draft-offer-title">Tienes una compra sin terminar</h2>
            <p className="purchase-invoice__hint">
              Guardada en este equipo el {formatDateTime(draftOffer.savedAt, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}:{' '}
              {draftOffer.lines.length} producto(s)
              {draftOffer.readItems.length > 0 && `, ${draftOffer.readItems.length} línea(s) de la factura por revisar`}
              {draftOffer.invoice && `, con ${draftOffer.invoice.documentType} de ${draftOffer.invoice.issuerName}`}.
            </p>
            <div className="draft-offer__actions">
              <button type="button" className="action-btn primary" onClick={() => { void resumeDraft(draftOffer); }}>
                Retomar la compra en curso
              </button>
              <button type="button" className="action-btn secondary" onClick={startOver}>Empezar de nuevo</button>
            </div>
          </div>
        </section>
      )}

      {phase === 'ready' && (
        <div className="purchase-form">
          {notices.map(text => <div key={text} className="alert alert-warning" role="status">{text}</div>)}

          <section className="purchase-card">
            <h2>Datos de la compra</h2>
            <div className="purchase-form__row">
              <label htmlFor="purchase-date">
                <span className="field-label">Fecha de compra *</span>
                <input
                  id="purchase-date" type="date" value={purchaseDate} max={todayKey()} onChange={(e) => setPurchaseDate(e.target.value)}
                  className="filter-select-modern" disabled={saving}
                />
              </label>
              <label htmlFor="purchase-note">
                <span className="field-label">Nota (opcional)</span>
                <input
                  id="purchase-note" type="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)}
                  placeholder="Ej: pedido quincenal" className="filter-select-modern" disabled={saving}
                />
              </label>
            </div>
            <label htmlFor="purchase-initial" className="initial-load">
              <input
                id="purchase-initial" type="checkbox" checked={initialLoad} disabled={saving}
                onChange={(e) => setNote(prev => toggleInitialLoadNote(prev, e.target.checked))}
              />
              <span>
                <strong>Carga inicial: lo que ya había en la clínica</strong>
                <span className="purchase-invoice__hint">
                  Solo el primer día, para productos que están en 0. Las cantidades se suman al stock, no lo reemplazan.
                </span>
                {initialLoad && (
                  <span className="purchase-invoice__hint">
                    Hazlo por estante o categoría, de 20 a 40 productos cada vez, y haz el primer conteo hoy mismo.
                  </span>
                )}
              </span>
            </label>
          </section>

          <section className="purchase-card">
            <h2>Factura</h2>
            <PurchaseInvoicePicker value={invoice} onChange={changeInvoice} saveError={invoiceSaveError} deferRegistration onItemsRead={handleItemsRead} disabled={saving} />
          </section>

          <div ref={readCardRef}>
            <ReadInvoiceLines
              items={readItems}
              readTotal={readTotal}
              addedCount={readAdded}
              products={products}
              inPurchase={inPurchase}
              maxQuantity={MAX_ITEM_QUANTITY}
              canCreateProduct={canCreateProduct}
              disabled={saving}
              lastDismissed={lastDismissed?.item ?? null}
              onUpdate={updateReadItem}
              onAccept={acceptReadItem}
              onDismiss={dismissReadItem}
              onUndoDismiss={undoDismiss}
              onDiscardAll={() => setDiscardAllOpen(true)}
              onNewProduct={(item) => requestNewProduct({ name: item.description, forKey: item.key }, item)}
            />
          </div>

          <section className="purchase-card">
            <div className="purchase-card__header">
              <h2>Productos</h2>
              {canCreateProduct && (
                <button type="button" className="action-btn secondary" onClick={() => requestNewProduct({ name: search.trim(), forKey: null })} disabled={saving}>
                  <Plus size={16} aria-hidden /> Producto nuevo
                </button>
              )}
            </div>

            <div className="purchase-search">
              <input
                type="text" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={handleSearchKey}
                placeholder="Buscar producto o escanear código de barras…" className="filter-select-modern"
                aria-label="Buscar producto o escanear código de barras" disabled={saving} autoComplete="off"
              />
              {suggestions.length > 0 && (
                <ul className="purchase-search__results">
                  {suggestions.map(p => (
                    <li key={p.id}>
                      <button type="button" onClick={() => addProduct(p)}>
                        <span className="purchase-search__name">{p.name} <LowStockIcon product={p} /></span>
                        <span className="purchase-search__meta">
                          {[p.brand, p.presentation, `Stock ${p.stock}`].filter(Boolean).join(' · ')}
                          {inPurchase.has(p.id) && ' · ya está en esta compra: toca para sumar 1'}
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
                    <button type="button" className="link-btn" onClick={() => requestNewProduct({ name: search.trim(), forKey: null })} disabled={saving}>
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
              <>
              {initialLoad && initialWarnings >= 3 && (
                <p className="initial-load-summary" role="status">
                  <AlertTriangle size={16} aria-hidden /> {initialWarnings} productos de esta lista ya tienen stock: lo que registres se les sumará. Revisa los avisos.
                </p>
              )}
              <div className="table-container">
                <table className="table purchase-lines purchase-lines--cards">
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
                    {lines.map(l => {
                      const warning = initialLoad ? initialLoadWarning(l.product.stock, Number(l.quantity) || 0) : null;
                      const warningId = `initial-warn-${l.product.id}`;
                      return (
                      <tr key={l.product.id} className={warning ? 'has-initial-warning' : undefined}>
                        <td data-label="Producto">
                          <span className="bulk-table__name">{l.product.name}</span>
                          <span className="bulk-table__meta">{[l.product.brand, l.product.presentation].filter(Boolean).join(' · ')}</span>
                          {l.fromInvoice && <span className="bulk-table__meta">Factura: «{l.fromInvoice}»</span>}
                          {warning && (
                            <span id={warningId} className="initial-load-warning">
                              <AlertTriangle size={14} aria-hidden />
                              <span>{warning}</span>
                            </span>
                          )}
                        </td>
                        <td data-label="Stock actual" style={{ textAlign: 'right' }}>{l.product.stock}</td>
                        <td data-label="Cantidad" style={{ textAlign: 'right' }}>
                          <input
                            data-qty={l.product.id} inputMode="numeric" value={l.quantity}
                            onChange={(e) => setQuantity(l.product.id, e.target.value)}
                            onFocus={(e) => e.target.select()}
                            className="bulk-cell bulk-cell--qty" aria-label={`Cantidad de ${l.product.name}`} disabled={saving}
                            aria-describedby={warning ? warningId : undefined}
                          />
                        </td>
                        <td data-label="Quedará" className={warning ? 'initial-load-after' : undefined} style={{ textAlign: 'right', fontWeight: 600 }}>{l.product.stock + (Number(l.quantity) || 0)}</td>
                        <td style={{ textAlign: 'right' }}>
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
              </>
            )}
          </section>

          {error && !reviewOpen && (
            <div className="alert alert-error" role="alert">
              {error}
              {registeredBefore && <> <Link to={`/inventory/purchases/${registeredBefore}`}>Ver la compra registrada</Link></>}
            </div>
          )}

          <div className="bulk-footer">
            <span className="bulk-footer__summary">
              {lines.length === 0 ? 'Sin productos todavía.' : `${lines.length} producto(s) · ${totalUnits} unidad(es)`}
              {!invoice && lines.length > 0 && ' · sin factura'}
              {readTotal > 0 && ` · ${readAdded} de ${readTotal} líneas de la factura agregadas`}
              <span className="purchase-draft-hint">Tu avance se guarda en este equipo hasta que registres la compra.</span>
            </span>
            <div className="bulk-footer__actions">
              <button type="button" className="action-btn secondary" onClick={() => navigate(backTo)} disabled={saving}>
                Cancelar
              </button>
              <button type="button" className="action-btn primary" onClick={openReview} disabled={saving || lines.length === 0}>
                Revisar y registrar
              </button>
            </div>
          </div>
        </div>
      )}

      <PurchaseReviewModal
        isOpen={reviewOpen}
        lines={lines.map(l => ({ product: l.product, quantity: Number(l.quantity) || 0 }))}
        purchaseDate={purchaseDate}
        invoice={invoice}
        pendingReadCount={readItems.length}
        initialLoad={initialLoad}
        saving={saving}
        error={error}
        onClose={() => setReviewOpen(false)}
        onConfirm={() => { void register(); }}
        onReviewPending={reviewPending}
      />

      <Modal isOpen={discardAllOpen} onClose={() => setDiscardAllOpen(false)} title="Descartar las líneas leídas" size="small">
        <p>
          Se quitan las {readItems.length} línea(s) de la factura que todavía no agregaste. Los productos ya agregados a
          la compra se quedan.
        </p>
        <div className="modal-actions">
          <button type="button" className="action-btn secondary" onClick={() => setDiscardAllOpen(false)}>Volver</button>
          <button type="button" className="action-btn primary" onClick={() => { setReadItems([]); setLastDismissed(null); setDiscardAllOpen(false); }}>
            Descartar
          </button>
        </div>
      </Modal>

      <SimilarProductsModal
        isOpen={similar !== null}
        name={similar?.name || 'el producto'}
        similar={similar?.list ?? []}
        onPick={pickExisting}
        onCreateNew={() => { if (similar) setNewProduct({ name: similar.name, forKey: similar.forKey }); setSimilar(null); }}
        onClose={() => setSimilar(null)}
      />

      {/* Producto que llega por primera vez: se crea su ficha (sin stock) y
          entra a esta compra o queda elegido en su línea de la factura. */}
      <ProductFormModal
        isOpen={newProduct !== null}
        onClose={() => setNewProduct(null)}
        initialName={newProduct?.name ?? ''}
        brands={[...new Set(products.flatMap(p => (p.brand ? [p.brand] : [])))].sort()}
        onSaved={(product) => {
          setProducts(prev => (prev.some(p => p.id === product.id) ? prev : [...prev, product]));
          const forKey = newProduct?.forKey;
          if (forKey) updateReadItem(forKey, { productId: product.id, source: 'chosen', presentationWarning: false });
          else addProduct(product);
        }}
      />
    </PageDetailLayout>
  );
}
