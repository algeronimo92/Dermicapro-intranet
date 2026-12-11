import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { AlertTriangle, CheckCircle2, History, Minus, Package, Plus, ScanLine, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { PageDetailLayout } from '../../components/templates';
import { Select } from '../../components/Select';
import { SalePatientPicker } from '../../components/productSales/SalePatientPicker';
import { SaleReviewModal, type SaleReviewData } from '../../components/productSales/SaleReviewModal';
import {
  clearSaleDraft,
  loadSaleDraft,
  saveSaleDraft,
  type CustomerMode,
  type SaleDraft,
} from '../../components/productSales/saleDraft';
import {
  MAX_CUSTOMER_NAME,
  MAX_SALE_ITEMS,
  MAX_SALE_NOTE,
  MAX_SALE_PAYMENTS,
  MAX_SALE_QUANTITY,
  productSalesService,
  SALE_PAYMENT_METHODS,
  stockShortages,
  type ProductSeller,
  type SalePatient,
  type SalePaymentMethod,
  type SellableProduct,
} from '../../services/productSales.service';
import { replayMismatchId } from '../../services/inventory.service';
import { apiErrorMessage } from '../../utils/apiError';
import { newClientRequestId } from '../../utils/clientRequestId';
import { formatDateTime } from '../../utils/dateUtils';
import { paymentMethodLabel } from '../../utils/paymentMethods';
import { matchesProductQuery } from '../../utils/productSearch';
import {
  cartTotalCents,
  clampQuantity,
  formatCents,
  lineTotalCents,
  parseAmountCents,
  paymentBalance,
  sanitizeAmountText,
  settleRowAmount,
  toCents,
} from '../../utils/productSaleMath';

interface Line {
  product: SellableProduct;
  quantity: number;
  /** El servidor avisó que no alcanzaba el stock de este producto. */
  short?: boolean;
}

interface PaymentRow {
  key: number;
  method: SalePaymentMethod;
  amount: string;
}

type Phase = 'loading' | 'offer' | 'ready';

const MAX_SUGGESTIONS = 8;
const AUTOSAVE_MS = 400;

const productDetail = (p: Pick<SellableProduct, 'brand' | 'presentation'>) => [p.brand, p.presentation].filter(Boolean).join(' · ');

/** Un corte de señal al guardar deja sin respuesta: no se sabe si la venta quedó. */
function saveErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err) && !err.response) {
    return 'Se perdió la conexión y no sabemos si la venta se guardó. Revisa la señal y vuelve a tocar «Registrar venta» sin cambiar nada: si ya se había guardado, te llevamos a ella sin duplicarla.';
  }
  return apiErrorMessage(err, 'No se pudo registrar la venta. Intenta de nuevo.');
}

let paymentKey = 0;
const newPayment = (method: SalePaymentMethod, amount = ''): PaymentRow => ({ key: ++paymentKey, method, amount });

export function ProductSaleFormPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const roleName = typeof user?.role === 'string' ? user.role : (user?.role?.name ?? '');
  const isAdmin = roleName === 'admin';

  const [phase, setPhase] = useState<Phase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [products, setProducts] = useState<SellableProduct[]>([]);
  const [commissionPerUnit, setCommissionPerUnit] = useState(0);
  const [draftOffer, setDraftOffer] = useState<SaleDraft | null>(null);
  const [notices, setNotices] = useState<string[]>([]);

  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [customerMode, setCustomerMode] = useState<CustomerMode>('none');
  const [patient, setPatient] = useState<SalePatient | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [payments, setPayments] = useState<PaymentRow[]>(() => [newPayment('cash')]);
  const [note, setNote] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [sellers, setSellers] = useState<ProductSeller[]>([]);

  // Un identificador por venta: reintentar tras un corte no la duplica.
  const [clientRequestId, setClientRequestId] = useState(newClientRequestId);
  const [registeredBefore, setRegisteredBefore] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const doneRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    productSalesService.getSellableProducts()
      .then(res => {
        if (cancelled) return;
        setProducts(res.data);
        setCommissionPerUnit(res.commissionPerUnit);
        const draft = userId ? loadSaleDraft(userId) : null;
        if (draft) {
          setDraftOffer(draft);
          setPhase('offer');
        } else {
          setPhase('ready');
        }
      })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudieron cargar los productos. Recarga la página para intentar de nuevo.')); });
    return () => { cancelled = true; };
  }, [userId]);

  // Sólo administración puede atribuir la venta a otra persona. Si la lista no
  // carga, la venta queda a su nombre.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    productSalesService.getSellers()
      .then(list => { if (!cancelled) setSellers(list); })
      .catch(() => { /* sin lista: vende a su nombre */ });
    return () => { cancelled = true; };
  }, [isAdmin]);

  // Borrador en cada cambio (en el celular el aviso de cierre no es fiable).
  useEffect(() => {
    if (phase !== 'ready' || !userId || doneRef.current) return;
    const timer = setTimeout(() => {
      if (doneRef.current) return;
      saveSaleDraft(userId, {
        clientRequestId,
        lines: lines.map(l => ({ productId: l.product.id, quantity: l.quantity })),
        payments: payments.map(p => ({ method: p.method, amount: p.amount })),
        customerMode,
        patient,
        customerName,
        note,
        sellerId,
      });
    }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [phase, userId, clientRequestId, lines, payments, customerMode, patient, customerName, note, sellerId]);

  const resumeDraft = (draft: SaleDraft) => {
    const byId = new Map(products.map(p => [p.id, p]));
    const found: string[] = [];
    const kept: Line[] = [];
    for (const l of draft.lines) {
      const product = byId.get(l.productId);
      if (!product) continue;
      if (product.stock < 1) {
        found.push(`«${product.name}» se agotó y se quitó de la venta.`);
        continue;
      }
      const quantity = clampQuantity(l.quantity, product.stock, MAX_SALE_QUANTITY);
      if (quantity < l.quantity) found.push(`De «${product.name}» solo quedan ${product.stock}: se ajustó la cantidad.`);
      kept.push({ product, quantity });
    }
    const missing = draft.lines.filter(l => !byId.has(l.productId)).length;
    if (missing > 0) found.push(`${missing} producto(s) del borrador ya no se venden (sin precio o desactivados) y se quitaron.`);
    setClientRequestId(draft.clientRequestId);
    setLines(kept);
    setPayments(draft.payments.length > 0 ? draft.payments.map(p => newPayment(p.method, p.amount)) : [newPayment('cash')]);
    setCustomerMode(draft.customerMode);
    setPatient(draft.patient);
    setCustomerName(draft.customerName);
    setNote(draft.note);
    setSellerId(isAdmin ? draft.sellerId : '');
    setNotices(found);
    setDraftOffer(null);
    setPhase('ready');
  };

  const startOver = () => {
    if (userId) clearSaleDraft(userId);
    setClientRequestId(newClientRequestId());
    setDraftOffer(null);
    setPhase('ready');
  };

  const inCart = useMemo(() => new Map(lines.map(l => [l.product.id, l.quantity])), [lines]);

  const suggestions = useMemo(() => {
    if (!search.trim()) return [];
    return products.filter(p => matchesProductQuery(p, search)).slice(0, MAX_SUGGESTIONS);
  }, [products, search]);

  /** Suma 1 del producto (o lo agrega). Devuelve el motivo si no se pudo. */
  const addProduct = (product: SellableProduct): string | null => {
    if (product.stock < 1) return `«${product.name}» está agotado.`;
    const current = inCart.get(product.id) ?? 0;
    if (current >= Math.min(product.stock, MAX_SALE_QUANTITY)) return `Ya están en la venta las ${current} unidades de «${product.name}» que hay en stock.`;
    if (current === 0 && lines.length >= MAX_SALE_ITEMS) return `Una venta admite hasta ${MAX_SALE_ITEMS} productos distintos.`;
    setError(null);
    setLines(prev => (current > 0
      ? prev.map(l => (l.product.id === product.id ? { ...l, quantity: l.quantity + 1, short: false } : l))
      : [...prev, { product, quantity: 1 }]));
    return null;
  };

  const pick = (product: SellableProduct) => {
    const problem = addProduct(product);
    setSearchMessage(problem);
    if (!problem) setSearch('');
    searchRef.current?.focus();
  };

  // Enter en el buscador (lo manda también el lector de código de barras): el
  // código exacto o la única coincidencia. El foco se queda para seguir escaneando.
  const handleSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = e.currentTarget.value.trim();
    if (!code) return;
    const target = products.find(p => p.barcode === code) ?? (suggestions.length === 1 ? suggestions[0] : undefined);
    if (target) pick(target);
    else setSearchMessage(suggestions.length > 1 ? 'Hay varios productos que coinciden: toca el que corresponde.' : `Ningún producto de venta coincide con «${code}».`);
  };

  const setQuantity = (productId: string, quantity: number) =>
    setLines(prev => prev.map(l => (l.product.id === productId
      ? { ...l, quantity: Math.min(Math.max(0, quantity), Math.min(l.product.stock, MAX_SALE_QUANTITY)), short: false }
      : l)));

  const removeLine = (productId: string) => setLines(prev => prev.filter(l => l.product.id !== productId));

  const totalCents = cartTotalCents(lines.map(l => ({ unitPrice: l.product.salePrice, quantity: l.quantity })));
  const units = lines.reduce((sum, l) => sum + l.quantity, 0);
  const amounts = payments.map(p => p.amount);
  const balance = paymentBalance(totalCents, amounts);

  const updatePayment = (key: number, patch: Partial<PaymentRow>) =>
    setPayments(prev => prev.map(p => (p.key === key ? { ...p, ...patch } : p)));

  const settleRow = (index: number) => {
    const row = payments[index];
    if (row) updatePayment(row.key, { amount: settleRowAmount(totalCents, amounts, index) });
  };

  const addPaymentRow = () => {
    const used = new Set(payments.map(p => p.method));
    const method = SALE_PAYMENT_METHODS.find(m => !used.has(m)) ?? 'cash';
    // El nuevo método se lleva lo que falta: lo usual es «una parte en efectivo y el resto con Yape».
    const rest = balance.remainingCents > 0 ? (balance.remainingCents / 100).toFixed(2) : '';
    setPayments(prev => [...prev, newPayment(method, rest)]);
  };

  // Por qué todavía no se puede cobrar (o null si ya se puede).
  const blockedReason = (() => {
    if (lines.length === 0) return 'Agrega al menos un producto.';
    const badLine = lines.find(l => l.quantity < 1 || l.quantity > l.product.stock);
    if (badLine) {
      return badLine.product.stock < 1
        ? `«${badLine.product.name}» se agotó: quítalo de la venta.`
        : `Indica la cantidad de «${badLine.product.name}» (entre 1 y ${badLine.product.stock}).`;
    }
    if (customerMode === 'patient' && !patient) return 'Elige el paciente o cambia a «Sin cliente».';
    if (customerMode === 'name' && !customerName.trim()) return 'Escribe el nombre del cliente o cambia a «Sin cliente».';
    if (balance.invalidRows.length > 0) return 'Escribe el monto de cada pago (o quita el que no se usa).';
    if (balance.status === 'missing') return `Falta cobrar ${formatCents(balance.remainingCents)}.`;
    if (balance.status === 'over') return `Los pagos pasan el total por ${formatCents(-balance.remainingCents)}: corrige los montos (no se da vuelto desde aquí).`;
    return null;
  })();

  const sellerName = (() => {
    const chosen = sellerId ? sellers.find(s => s.id === sellerId) : null;
    return chosen ? `${chosen.firstName} ${chosen.lastName}` : `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
  })();

  const reviewData: SaleReviewData = {
    lines: lines.map(l => ({ productId: l.product.id, name: l.product.name, detail: productDetail(l.product), unitPrice: l.product.salePrice, quantity: l.quantity })),
    totalCents,
    payments: payments.map(p => ({ method: p.method, cents: parseAmountCents(p.amount) ?? 0 })),
    customer: customerMode === 'patient' && patient
      ? `${patient.firstName} ${patient.lastName} (paciente)`
      : customerMode === 'name' && customerName.trim() ? customerName.trim() : null,
    sellerName,
    commissionPerUnit,
    note,
  };

  const openReview = () => {
    if (blockedReason) {
      setError(blockedReason);
      return;
    }
    setError(null);
    setReviewOpen(true);
  };

  const register = async () => {
    setSaving(true);
    setError(null);
    try {
      const { sale, replayed } = await productSalesService.create({
        clientRequestId,
        items: lines.map(l => ({ productId: l.product.id, quantity: l.quantity })),
        payments: payments.map(p => ({ method: p.method, amount: (parseAmountCents(p.amount) ?? 0) / 100 })),
        ...(customerMode === 'patient' && patient && { patientId: patient.id }),
        ...(customerMode === 'name' && customerName.trim() && { customerName: customerName.trim() }),
        ...(note.trim() && { note: note.trim() }),
        ...(isAdmin && sellerId && { sellerId }),
      });
      doneRef.current = true;
      if (userId) clearSaleDraft(userId);
      navigate(`/product-sales/${sale.id}`, { replace: true, state: { registered: true, replayed } });
    } catch (err) {
      const shortages = stockShortages(err);
      const existing = replayMismatchId(err);
      if (shortages && shortages.length > 0) {
        // El stock cambió mientras se armaba la venta: se marca lo que no alcanza.
        const byId = new Map(shortages.map(s => [s.productId, s.stock]));
        const withStock = (p: SellableProduct) => (byId.has(p.id) ? { ...p, stock: byId.get(p.id) ?? 0 } : p);
        setProducts(prev => prev.map(withStock));
        setLines(prev => prev.map(l => (byId.has(l.product.id) ? { ...l, product: withStock(l.product), short: true } : l)));
        setReviewOpen(false);
        setError(`No alcanza el stock de ${shortages.map(s => `«${s.name}» (quedan ${s.stock})`).join(', ')}. Ajusta las cantidades marcadas.`);
      } else if (existing) {
        // Esa venta ya quedó registrada con lo de antes; lo de ahora sería otra venta.
        setClientRequestId(newClientRequestId());
        setRegisteredBefore(existing);
        setReviewOpen(false);
        setError(saveErrorMessage(err));
      } else {
        setError(saveErrorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const balanceText = balance.status === 'exact'
    ? 'Cuadra con el total'
    : balance.status === 'missing' ? `Falta ${formatCents(balance.remainingCents)}`
      : balance.status === 'over' ? `Sobra ${formatCents(-balance.remainingCents)}` : 'Sin productos';

  return (
    <PageDetailLayout
      title="Nueva venta"
      subtitle="Productos al precio del catálogo, cobrados completos en el momento"
      onBack={() => navigate('/product-sales')}
      backLabel="Ventas"
      isLoading={phase === 'loading' && !loadError}
      error={loadError}
    >
      {phase === 'offer' && draftOffer && (
        <section className="sale-card sale-draft-offer" aria-labelledby="sale-draft-title">
          <History size={22} aria-hidden />
          <div>
            <h2 id="sale-draft-title">Tienes una venta sin terminar</h2>
            <p className="sale-hint">
              Guardada en este equipo el {formatDateTime(draftOffer.savedAt, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}:{' '}
              {draftOffer.lines.length} producto(s).
            </p>
            <div className="sale-actions-row">
              <button type="button" className="action-btn primary" onClick={() => resumeDraft(draftOffer)}>Retomar la venta</button>
              <button type="button" className="action-btn secondary" onClick={startOver}>Empezar de nuevo</button>
            </div>
          </div>
        </section>
      )}

      {phase === 'ready' && (
        <div className="sale-form">
          <div className="sale-form__main">
            {notices.map(text => <div key={text} className="alert alert-warning" role="status">{text}</div>)}

            <section className="sale-card" aria-labelledby="sale-products-title">
              <h2 id="sale-products-title">Productos</h2>
              <div className="sale-search">
                <label htmlFor="sale-search" className="field-label">Buscar o escanear</label>
                <div className="sale-search__field">
                  <ScanLine size={16} aria-hidden className="sale-search__icon" />
                  <input
                    id="sale-search" ref={searchRef} type="text" className="form-input" value={search}
                    onChange={(e) => { setSearch(e.target.value); setSearchMessage(null); }} onKeyDown={handleSearchKey}
                    placeholder="Nombre, marca o código de barras" autoComplete="off" autoFocus disabled={saving}
                  />
                </div>
                {searchMessage && <p className="sale-field-error" role="alert">{searchMessage}</p>}
                {suggestions.length > 0 && (
                  <ul className="sale-results" aria-label="Productos encontrados">
                    {suggestions.map(p => {
                      const inSale = inCart.get(p.id) ?? 0;
                      const soldOut = p.stock < 1;
                      return (
                        <li key={p.id}>
                          <button type="button" onClick={() => pick(p)} disabled={saving || soldOut} aria-disabled={soldOut}>
                            <span className="sale-results__name">{p.name}</span>
                            <span className="sale-results__meta">
                              {[productDetail(p), soldOut ? 'Agotado' : `Stock ${p.stock}`].filter(Boolean).join(' · ')}
                              {inSale > 0 && ` · ya hay ${inSale} en la venta`}
                            </span>
                            <span className="sale-results__price">{formatCents(toCents(p.salePrice))}</span>
                            {soldOut && <span className="badge badge-error sale-results__badge">Agotado</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {search.trim() && suggestions.length === 0 && (
                  <p className="sale-hint">Ningún producto de venta coincide. Solo se venden los productos activos con precio de venta.</p>
                )}
              </div>

              {lines.length === 0 ? (
                <div className="sale-empty">
                  <Package size={28} strokeWidth={1.4} aria-hidden />
                  Busca o escanea los productos que se lleva el cliente.
                </div>
              ) : (
                <ul className="sale-cart" aria-label="Productos de la venta">
                  {lines.map(l => {
                    const max = Math.min(l.product.stock, MAX_SALE_QUANTITY);
                    const over = l.quantity > l.product.stock;
                    return (
                      <li key={l.product.id} className={`sale-cart__line${l.short || over ? ' is-short' : ''}`}>
                        <span className="sale-cart__product">
                          {l.product.photoUrl ? <img src={l.product.photoUrl} alt="" /> : <Package size={20} strokeWidth={1.4} aria-hidden />}
                          <span>
                            <span className="sale-cart__name">{l.product.name}</span>
                            <span className="sale-muted">
                              {[productDetail(l.product), `${formatCents(toCents(l.product.salePrice))} c/u`].filter(Boolean).join(' · ')}
                            </span>
                            {(l.short || over) && (
                              <span className="sale-cart__warn">
                                <AlertTriangle size={14} aria-hidden />
                                {l.product.stock < 1 ? 'Se agotó: quítalo de la venta.' : `Solo quedan ${l.product.stock}.`}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="sale-stepper" role="group" aria-label={`Cantidad de ${l.product.name}`}>
                          <button type="button" onClick={() => setQuantity(l.product.id, l.quantity - 1)} disabled={saving || l.quantity <= 1} aria-label={`Quitar una unidad de ${l.product.name}`}>
                            <Minus size={16} aria-hidden />
                          </button>
                          <input
                            inputMode="numeric" value={l.quantity === 0 ? '' : String(l.quantity)}
                            onChange={(e) => setQuantity(l.product.id, Number(e.target.value.replace(/\D/g, '').slice(0, 4)) || 0)}
                            onBlur={() => { if (l.quantity < 1 && l.product.stock > 0) setQuantity(l.product.id, 1); }}
                            onFocus={(e) => e.target.select()}
                            aria-label={`Unidades de ${l.product.name} (máximo ${max})`} disabled={saving}
                          />
                          <button type="button" onClick={() => setQuantity(l.product.id, l.quantity + 1)} disabled={saving || l.quantity >= max} aria-label={`Agregar una unidad de ${l.product.name}`}>
                            <Plus size={16} aria-hidden />
                          </button>
                        </span>
                        <strong className="sale-cart__total sale-num">
                          {formatCents(lineTotalCents({ unitPrice: l.product.salePrice, quantity: l.quantity }))}
                        </strong>
                        <button type="button" className="icon-btn-plain sale-cart__remove" onClick={() => removeLine(l.product.id)} aria-label={`Quitar ${l.product.name} de la venta`} disabled={saving}>
                          <Trash2 size={16} aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="sale-card" aria-labelledby="sale-customer-title">
              <h2 id="sale-customer-title">Cliente (opcional)</h2>
              <div className="sale-segmented" role="radiogroup" aria-label="A quién se vende">
                {([['none', 'Sin cliente'], ['patient', 'Paciente'], ['name', 'Otro nombre']] as const).map(([value, label]) => (
                  <label key={value} className={customerMode === value ? 'is-active' : undefined}>
                    <input type="radio" name="sale-customer" value={value} checked={customerMode === value} onChange={() => setCustomerMode(value)} disabled={saving} />
                    {label}
                  </label>
                ))}
              </div>
              {customerMode === 'patient' && <SalePatientPicker value={patient} onChange={setPatient} disabled={saving} />}
              {customerMode === 'name' && (
                <label className="sale-field" htmlFor="sale-customer-name">
                  <span className="field-label">Nombre del cliente</span>
                  <input
                    id="sale-customer-name" type="text" className="form-input" value={customerName} maxLength={MAX_CUSTOMER_NAME}
                    onChange={(e) => setCustomerName(e.target.value)} placeholder="Ej: María Pérez" disabled={saving}
                  />
                </label>
              )}
            </section>
          </div>

          <aside className="sale-form__side">
            <section className="sale-card sale-summary" aria-labelledby="sale-pay-title">
              <h2 id="sale-pay-title">Cobro</h2>
              <div className="sale-summary__total">
                <span>Total{units > 0 && ` · ${units} unidad(es)`}</span>
                <strong>{formatCents(totalCents)}</strong>
              </div>

              <ul className="sale-payments" aria-label="Pagos">
                {payments.map((p, index) => {
                  const invalid = balance.invalidRows.includes(index) && p.amount.trim() !== '';
                  return (
                    <li key={p.key} className="sale-payment">
                      <Select
                        aria-label={`Método del pago ${index + 1}`}
                        value={p.method}
                        onChange={(e) => updatePayment(p.key, { method: e.target.value as SalePaymentMethod })}
                        options={SALE_PAYMENT_METHODS.map(m => ({ value: m, label: paymentMethodLabel(m) }))}
                        disabled={saving}
                      />
                      <span className="sale-payment__amount">
                        <span aria-hidden>S/</span>
                        <input
                          inputMode="decimal" className="form-input" value={p.amount} placeholder="0.00"
                          onChange={(e) => updatePayment(p.key, { amount: sanitizeAmountText(e.target.value) })}
                          aria-label={`Monto del pago ${index + 1} en soles`} aria-invalid={invalid || undefined} disabled={saving}
                        />
                      </span>
                      {payments.length > 1 && (
                        <button type="button" className="icon-btn-plain" onClick={() => setPayments(prev => prev.filter(x => x.key !== p.key))} aria-label={`Quitar el pago ${index + 1}`} disabled={saving}>
                          <Trash2 size={16} aria-hidden />
                        </button>
                      )}
                      {totalCents > 0 && balance.remainingCents !== 0 && (
                        <button type="button" className="link-btn sale-payment__settle" onClick={() => settleRow(index)} disabled={saving}>
                          {payments.length === 1 ? `Cobrar todo (${formatCents(totalCents)})` : 'Completar con este método'}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {payments.length < MAX_SALE_PAYMENTS && (
                <button type="button" className="link-btn" onClick={addPaymentRow} disabled={saving}>+ Pagar con otro método también</button>
              )}

              <p className={`sale-balance sale-balance--${balance.status}`} aria-live="polite">
                {balance.status === 'exact' ? <CheckCircle2 size={16} aria-hidden /> : balance.status !== 'empty' && <AlertTriangle size={16} aria-hidden />}
                <span>Pagado {formatCents(balance.paidCents)} · <strong>{balanceText}</strong></span>
              </p>

              {isAdmin && sellers.length > 0 && (
                <div className="sale-field">
                  <span className="field-label" id="sale-seller-label">Vendedor (gana la comisión)</span>
                  <Select
                    aria-label="Vendedor"
                    value={sellerId}
                    onChange={(e) => setSellerId(e.target.value)}
                    options={[
                      { value: '', label: `Yo (${user?.firstName ?? ''} ${user?.lastName ?? ''})`.trim() },
                      ...sellers.filter(s => s.id !== userId).map(s => ({ value: s.id, label: `${s.firstName} ${s.lastName} · ${s.role.displayName}` })),
                    ]}
                    disabled={saving}
                  />
                </div>
              )}

              <label className="sale-field" htmlFor="sale-note">
                <span className="field-label">Nota (opcional)</span>
                <input
                  id="sale-note" type="text" className="form-input" value={note} maxLength={MAX_SALE_NOTE}
                  onChange={(e) => setNote(e.target.value)} placeholder="Ej: pagó con billete de 100" disabled={saving}
                />
              </label>

              {commissionPerUnit > 0 && units > 0 && (
                <p className="sale-hint">
                  Comisión para {sellerName}: {formatCents(toCents(commissionPerUnit) * units)} ({formatCents(toCents(commissionPerUnit))} por unidad).
                </p>
              )}

              {error && !reviewOpen && (
                <div className="alert alert-error" role="alert">
                  {error}
                  {registeredBefore && <> <Link to={`/product-sales/${registeredBefore}`}>Ver la venta registrada</Link></>}
                </div>
              )}

              <div className="sale-summary__actions">
                <button type="button" className="action-btn primary" onClick={openReview} disabled={saving || blockedReason !== null}>
                  Revisar y cobrar
                </button>
                {blockedReason && lines.length > 0 && <p className="sale-hint" role="status">{blockedReason}</p>}
                <button type="button" className="action-btn secondary" onClick={() => navigate('/product-sales')} disabled={saving}>
                  Salir
                </button>
                <span className="sale-hint">Tu avance se guarda en este equipo hasta que registres la venta.</span>
              </div>
            </section>
          </aside>
        </div>
      )}

      <SaleReviewModal
        isOpen={reviewOpen}
        data={reviewData}
        saving={saving}
        error={error}
        onClose={() => setReviewOpen(false)}
        onConfirm={() => { void register(); }}
      />
    </PageDetailLayout>
  );
}
