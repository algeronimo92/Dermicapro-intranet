import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { CloudOff, Info, RefreshCw } from 'lucide-react';
import { PageDetailLayout } from '../../components/templates';
import { Select } from '../../components/Select';
import { Modal } from '../../components/Modal';
import { CountConfirmModal } from '../../components/inventory/CountConfirmModal';
import {
  classifyDraftSaveError,
  countSaveProblem,
  fitLossToShortage,
  progressAction,
  sanitizeCount,
  saveBlockedReason,
  staleEntries,
  validateLoss,
  type LossDraft,
} from '../../components/inventory/CountRules';
import { useAuth } from '../../contexts/AuthContext';
import {
  apiErrorMessage,
  categoryOptions,
  inventoryService,
  KIND_FILTER_OPTIONS,
  newClientRequestId,
  replayMismatchId,
  type PreviousCount,
  type Product,
  type ProductKind,
  type StockCountConflict,
  type StockCountDraftItems,
  type StockCountStatus,
} from '../../services/inventory.service';
import { notifyInventoryChanged } from '../../services/notifications.service';
import { matchesProductQuery } from '../../utils/productSearch';
import { formatDateTime, formatTime } from '../../utils/dateUtils';
import '../../styles/inventory-counts.css';

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);
const time = (value: string | Date) => formatTime(value);
const dayMonth = (value: string) => formatDateTime(value, { day: '2-digit', month: 'short' });

/** Una fila contada: lo escrito y el stock del sistema que se veía al escribirlo. */
interface Entry {
  counted: string;
  expected: number;
}

type View = 'all' | 'pending' | 'counted' | 'difference' | 'review';
type SaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved'; at: Date }
  | { status: 'offline' }
  | { status: 'rejected'; message: string };

const AUTOSAVE_MS = 700;
const RETRY_MS = 8000;
// Espera antes de volver a pedir el stock cuando una fila queda con más de lo
// que dice el sistema: que termine de escribir el número.
const OVER_CHECK_MS = 800;

const toDraftItems = (entries: Record<string, Entry>, losses: Record<string, LossDraft>): StockCountDraftItems =>
  Object.fromEntries(Object.entries(entries).map(([id, e]) => [id, {
    counted: Number(e.counted),
    expected: e.expected,
    // Las bajas anotadas también viajan en el borrador: no se pierden al recargar.
    ...(losses[id] && { loss: { ...losses[id] } }),
  }]));

/**
 * Conteo de inventario: se cuenta todo el inventario, escribiendo junto a cada
 * producto lo que hay en el estante. El avance se guarda solo en el perfil de
 * la persona (borrador) y se retoma si se cierra la sesión. Al guardar, los
 * productos con menos unidades que el sistema quedan ajustados a lo contado, y
 * en cada faltante se puede anotar (opcional) qué parte fue una baja con motivo.
 * No se puede contar de más: lo que entra se registra en Compras.
 *
 * Si el stock de un producto cambia después de contarlo (entró una compra),
 * esa fila se marca para volver a contarla: ajustar sobre un número viejo
 * borraría ese movimiento. El stock se vuelve a pedir al volver a la pestaña y
 * cuando una fila queda con más de lo que dice el sistema, antes de decir que
 * falta registrar una compra que quizá otra persona ya registró.
 */
export function StockCountFormPage() {
  const navigate = useNavigate();
  const { modules } = useAuth();
  const canPurchase = modules.inventory.purchase;

  const [products, setProducts] = useState<Product[]>([]);
  const [previous, setPrevious] = useState<PreviousCount | null>(null);
  const [status, setStatus] = useState<StockCountStatus | null>(null);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [conflicts, setConflicts] = useState<Set<string>>(new Set());
  // Filas con más de lo que dice el sistema ya comprobadas contra el stock fresco.
  const [verifiedOver, setVerifiedOver] = useState<Set<string>>(new Set());
  const [refreshingStock, setRefreshingStock] = useState(false);
  const [resumedAt, setResumedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<ProductKind | ''>('');
  const [category, setCategory] = useState('');
  const [view, setView] = useState<View>('all');
  // Filas tocadas desde que se eligió la vista: no desaparecen de «Pendientes»
  // mientras se escribe su cantidad.
  const [sticky, setSticky] = useState<Set<string>>(new Set());

  const [note, setNote] = useState('');
  const [losses, setLosses] = useState<Record<string, LossDraft>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Un identificador por conteo: reintentar tras un corte no lo duplica.
  const [clientRequestId, setClientRequestId] = useState(newClientRequestId);
  // El conteo que quedó registrado cuando un reintento traía otras cantidades.
  const [registeredBefore, setRegisteredBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });

  // ----- Carga: productos, borrador de la persona y conteo anterior -----
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      inventoryService.getAllActiveProducts(),
      inventoryService.getStockCountDraft(),
      // El conteo anterior es sólo una referencia: si falla, se cuenta igual.
      inventoryService.getPreviousCount().catch(() => null),
    ])
      .then(([list, draft, prev]) => {
        if (cancelled) return;
        setProducts(list);
        setPrevious(prev);
        if (!draft) return;
        const byId = new Map(list.map(p => [p.id, p]));
        const restored: Record<string, Entry> = {};
        const restoredLosses: Record<string, LossDraft> = {};
        const changed = new Set<string>();
        for (const [id, item] of Object.entries(draft.items)) {
          const product = byId.get(id);
          if (!product) continue; // se desactivó o ya no existe
          restored[id] = { counted: String(item.counted), expected: item.expected };
          if (product.stock !== item.expected) changed.add(id);
          // La baja vale sólo si el faltante sigue igual que cuando se anotó.
          else if (item.loss && item.counted < item.expected) {
            const fitted = fitLossToShortage({ ...item.loss, reason: item.loss.reason as LossDraft['reason'] }, item.expected - item.counted);
            if (fitted) restoredLosses[id] = fitted;
          }
        }
        setLosses(restoredLosses);
        // Si quedó algo por corregir (stock que cambió o contado de más), se
        // retoma por ahí; si no, por lo que falta contar.
        const needsFix = changed.size > 0 || Object.entries(restored).some(([id, e]) => Number(e.counted) > byId.get(id)!.stock);
        setEntries(restored);
        setConflicts(changed);
        setNote(draft.note ?? '');
        if (Object.keys(restored).length > 0) {
          setResumedAt(draft.updatedAt);
          setView(needsFix ? 'review' : 'pending');
        }
      })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudo cargar el inventario')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    // Quién más está contando hoy: sólo un aviso, si falla se cuenta igual.
    inventoryService.getStockCountStatus().then(s => { if (!cancelled) setStatus(s); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  // ----- Guardado automático del avance -----
  const latest = useRef({ entries, note, losses });
  useEffect(() => { latest.current = { entries, note, losses }; }, [entries, note, losses]);
  const retry = useRef<() => void>(() => undefined);
  const dirty = useRef(false);
  const finished = useRef(false); // el conteo ya se registró o se descartó
  const unmounted = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const inFlight = useRef<Promise<void> | null>(null);
  const lastSaveFailed = useRef(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);

  const saveDraft = useCallback((): Promise<void> => {
    window.clearTimeout(timer.current);
    if (finished.current || !dirty.current) return inFlight.current ?? Promise.resolve();
    // Un guardado a la vez: el siguiente sale cuando termina el que está en curso.
    const run = (inFlight.current ?? Promise.resolve()).then(async () => {
      if (finished.current || !dirty.current) return;
      dirty.current = false;
      setSaveState({ status: 'saving' });
      try {
        const { entries: e, note: n, losses: l } = latest.current;
        await inventoryService.saveStockCountDraft(toDraftItems(e, l), n.trim() || undefined);
        lastSaveFailed.current = false;
        const at = new Date();
        if (!finished.current) {
          setLastSavedAt(at);
          setSaveState({ status: 'saved', at });
        }
      } catch (err) {
        dirty.current = true;
        lastSaveFailed.current = true;
        if (finished.current) return;
        const failure = classifyDraftSaveError(err, RETRY_MS);
        if (failure.kind === 'rejected') {
          // Reintentar no lo arregla: se vuelve a intentar cuando la persona cambie algo.
          setSaveState({ status: 'rejected', message: failure.message });
          return;
        }
        setSaveState({ status: 'offline' });
        // Sin señal se sigue intentando aunque se haya salido de la pantalla:
        // es la única copia del avance. Un rechazo no se reintenta.
        timer.current = window.setTimeout(() => retry.current(), failure.kind === 'rate' ? failure.retryInMs : RETRY_MS);
      }
    });
    const tracked: Promise<void> = run.finally(() => { if (inFlight.current === tracked) inFlight.current = null; });
    inFlight.current = tracked;
    return tracked;
  }, []);

  useEffect(() => { retry.current = () => { void saveDraft(); }; }, [saveDraft]);

  const scheduleSave = useCallback(() => {
    dirty.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void saveDraft(); }, AUTOSAVE_MS);
  }, [saveDraft]);

  // ----- Stock del sistema al día -----
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const refreshStock = useCallback((): Promise<void> => {
    if (refreshInFlight.current) return refreshInFlight.current;
    setRefreshingStock(true);
    const run = (async () => {
      let overIds: string[] = [];
      try {
        const fresh = await inventoryService.getAllActiveProducts();
        if (unmounted.current) return;
        const freshStock = new Map(fresh.map(p => [p.id, p.stock]));
        const current = latest.current.entries;
        // Lo escrito no se toca: sólo se marca para recontar lo que cambió.
        const stale = staleEntries(current, freshStock);
        setProducts(fresh);
        if (stale.length) setConflicts(prev => new Set([...prev, ...stale]));
        overIds = Object.entries(current)
          .filter(([id, e]) => freshStock.has(id) && freshStock.get(id) === e.expected && Number(e.counted) > e.expected)
          .map(([id]) => id);
      } catch {
        // Sin el stock fresco se muestra el aviso de siempre (regístrala en Compras).
        overIds = Object.entries(latest.current.entries).filter(([, e]) => Number(e.counted) > e.expected).map(([id]) => id);
      } finally {
        if (!unmounted.current) {
          setVerifiedOver(new Set(overIds));
          setRefreshingStock(false);
        }
      }
    })();
    const tracked = run.finally(() => { refreshInFlight.current = null; });
    refreshInFlight.current = tracked;
    return tracked;
  }, []);

  // Al ocultarse la pestaña se guarda lo pendiente; al volver se pide el stock
  // (mientras tanto pudo entrar una compra desde otro equipo).
  useEffect(() => {
    // En desarrollo (StrictMode) el efecto se monta dos veces.
    unmounted.current = false;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void saveDraft();
      else if (!finished.current) void refreshStock();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      unmounted.current = true;
      void saveDraft();
    };
  }, [saveDraft, refreshStock]);

  // Avance sin guardar: el navegador pregunta antes de cerrar la pestaña.
  const unsaved = saveState.status === 'offline' || saveState.status === 'rejected';
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsaved]);

  // ----- Datos derivados -----
  const byId = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const rows = useMemo(() => products.flatMap(p => {
    const entry = entries[p.id];
    return entry ? [{ product: p, countedStock: Number(entry.counted), difference: Number(entry.counted) - p.stock }] : [];
  }), [products, entries]);
  // Un conteo sólo confirma o baja el stock: contar de más no es un conteo,
  // es mercadería que entra por Compras. Esas filas bloquean el guardado.
  const over = useMemo(() => new Set(rows.filter(r => r.difference > 0).map(r => r.product.id)), [rows]);
  const withDifference = rows.filter(r => r.difference < 0);
  const shortage = withDifference.reduce((sum, r) => sum - r.difference, 0);
  const total = products.length;
  const pending = total - rows.length;
  const percent = total === 0 ? 0 : Math.round((rows.length / total) * 100);
  const toFix = new Set([...conflicts, ...over]);

  // Una fila con más de lo que dice el sistema: antes de afirmar que falta la
  // compra, se vuelve a pedir el stock (quizá otra persona ya la registró).
  const unverifiedOver = [...over].filter(id => !verifiedOver.has(id) && !conflicts.has(id)).sort().join(',');
  useEffect(() => {
    if (!unverifiedOver) return;
    const t = window.setTimeout(() => { void refreshStock(); }, OVER_CHECK_MS);
    return () => window.clearTimeout(t);
  }, [unverifiedOver, refreshStock]);

  const visible = useMemo(() => products.filter(p => {
    if (kind && p.kind !== kind) return false;
    if (category && p.category !== category) return false;
    const entry = entries[p.id];
    const keep = sticky.has(p.id);
    if (view === 'pending' && entry && !keep) return false;
    if (view === 'counted' && !entry) return false;
    if (view === 'difference' && !(entry && Number(entry.counted) < p.stock) && !keep) return false;
    if (view === 'review' && !conflicts.has(p.id) && !over.has(p.id) && !keep) return false;
    return matchesProductQuery(p, search);
  }), [products, search, kind, category, view, entries, conflicts, over, sticky]);

  const changeView = (next: View) => { setView(next); setSticky(new Set()); };

  const update = (id: string, value: string) => {
    const product = byId.get(id);
    if (!product) return;
    const digits = sanitizeCount(value);
    setError(null);
    setSticky(prev => (prev.has(id) ? prev : new Set(prev).add(id)));
    setEntries(prev => {
      const next = { ...prev };
      if (digits === '') delete next[id];
      // Lo que se escribe ahora se contó contra el stock que hoy muestra la fila.
      else next[id] = { counted: digits, expected: product.stock };
      return next;
    });
    // La baja anotada sigue al faltante: si ya no hay faltante, se quita.
    setLosses(prev => {
      if (!prev[id]) return prev;
      const fitted = digits === '' ? null : fitLossToShortage(prev[id], product.stock - Number(digits));
      const next = { ...prev };
      if (fitted) next[id] = fitted;
      else delete next[id];
      return next;
    });
    setConflicts(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setVerifiedOver(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    scheduleSave();
  };

  // Enter y flechas bajan o suben de fila, como en una hoja de cálculo.
  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>, index: number) => {
    let delta = 0;
    if (e.key === 'Enter' || e.key === 'ArrowDown') delta = e.key === 'Enter' && e.shiftKey ? -1 : 1;
    else if (e.key === 'ArrowUp') delta = -1;
    if (!delta) return;
    e.preventDefault();
    const next = visible[index + delta];
    if (next) document.querySelector<HTMLInputElement>(`[data-count="${next.id}"]`)?.select();
  };

  const confirmRows = withDifference.map(r => ({
    productId: r.product.id, name: r.product.name, expected: entries[r.product.id].expected, counted: r.countedStock,
  }));
  const lossesInvalid = confirmRows.some(r => losses[r.productId] && validateLoss(losses[r.productId], r.expected - r.counted) !== null);

  const save = async () => {
    setSaving(true);
    setError(null);
    setConfirmError(null);
    try {
      // Que no quede un guardado del borrador a medias: llegaría después de registrar.
      window.clearTimeout(timer.current);
      await inFlight.current;
      finished.current = true;
      const { id } = await inventoryService.createStockCount({
        clientRequestId,
        note: note.trim() || undefined,
        items: rows.map(r => {
          const loss = losses[r.product.id];
          return {
            productId: r.product.id,
            expectedStock: entries[r.product.id].expected,
            countedStock: r.countedStock,
            ...(loss && r.difference < 0
              ? { lossQuantity: Number(loss.quantity), lossReason: loss.reason || undefined, lossNote: loss.note.trim() || undefined }
              : {}),
          };
        }),
      });
      notifyInventoryChanged();
      navigate(`/inventory/counts/${id}`, { replace: true, state: { registered: true } });
    } catch (err) {
      finished.current = false;
      const existing = replayMismatchId(err);
      if (existing) {
        // Ese conteo ya se registró (y ajustó el stock) con lo de antes: lo de
        // ahora sería otro conteo, contra el stock nuevo.
        setClientRequestId(newClientRequestId());
        setRegisteredBefore(existing);
        setConfirmOpen(false);
        setError(apiErrorMessage(err, 'Este conteo ya estaba registrado'));
        void refreshStock();
        return;
      }
      const problem = countSaveProblem(err);
      if (problem === 'unknown-outcome') {
        // El mismo identificador viaja en el reintento: si ya se guardó, el
        // servidor devuelve ese conteo en vez de duplicarlo.
        setConfirmError('No sabemos si el conteo se guardó: se cortó la conexión. Revisa tu señal y vuelve a pulsar «Guardar conteo»; si ya estaba guardado, te llevamos a él sin duplicarlo.');
        return;
      }
      if (problem === 'other') {
        setConfirmError(apiErrorMessage(err, 'No se pudo registrar el conteo'));
        return;
      }
      setConfirmOpen(false);
      if (problem === 'conflicts') {
        const data = axios.isAxiosError(err) ? err.response?.data : undefined;
        const changed = data?.conflicts as StockCountConflict[];
        // Se actualiza el stock del sistema de esas filas para volver a contarlas.
        const stockById = new Map(changed.map(c => [c.productId, c.stock]));
        setProducts(prev => prev.map(p => (stockById.has(p.id) ? { ...p, stock: stockById.get(p.id)! } : p)));
        setConflicts(new Set(changed.map(c => c.productId)));
        changeView('review');
      } else {
        // La lista cambió mientras se contaba (un producto nuevo, uno repetido):
        // se recarga y se va a lo que falta.
        void refreshStock();
        changeView('pending');
      }
      setError(apiErrorMessage(err, 'No se pudo registrar el conteo'));
    } finally {
      setSaving(false);
    }
  };

  const discard = async () => {
    setSaving(true);
    try {
      window.clearTimeout(timer.current);
      await inFlight.current;
      finished.current = true;
      await inventoryService.discardStockCountDraft();
      navigate('/inventory/counts', { replace: true });
    } catch (err) {
      finished.current = false;
      setDiscardOpen(false);
      setError(apiErrorMessage(err, 'No se pudo descartar el conteo'));
    } finally {
      setSaving(false);
    }
  };

  /** Salir: si el avance no está guardado, se pregunta antes. */
  const leave = (to: string) => {
    if (unsaved) setLeaveTo(to);
    else navigate(to);
  };

  /** Guarda el avance y abre Registrar compra con ese producto; al registrar, vuelve aquí. */
  const goToPurchase = async (productId: string) => {
    dirty.current = true;
    await saveDraft();
    if (lastSaveFailed.current) {
      setError('No se pudo guardar tu avance, así que no te llevamos a Compras todavía: revisa la conexión y vuelve a intentarlo.');
      return;
    }
    navigate(`/inventory/purchases/new?products=${encodeURIComponent(productId)}&returnTo=count`);
  };

  const canSave = pending === 0 && toFix.size === 0 && total > 0;
  const blockedReason = canSave ? null : saveBlockedReason({ total, pending, toFix: toFix.size });
  const action = progressAction({ toFix: toFix.size, pending, counted: rows.length, canSave });
  const viewOptions = [
    { value: 'all', label: `Todos (${total})` },
    { value: 'pending', label: `Pendientes (${pending})` },
    { value: 'counted', label: `Contados (${rows.length})` },
    { value: 'difference', label: `Con diferencia (${withDifference.length})` },
    ...(toFix.size > 0 || view === 'review' ? [{ value: 'review', label: `Por corregir (${toFix.size})` }] : []),
  ];
  const others = status?.othersInProgress ?? [];
  const openConfirm = () => { setConfirmError(null); setConfirmOpen(true); };

  return (
    <PageDetailLayout
      title="Conteo de inventario"
      subtitle="Cuenta todos los productos. Al guardar, el stock de cada uno se actualiza a lo que cuentes. El avance se guarda solo y puedes retomarlo después"
      onBack={() => leave('/inventory/counts')}
      backLabel="Conteos"
      isLoading={loading}
      error={loadError}
    >
      {resumedAt && (
        <div className="alert alert-info count-resume" role="status">
          <span>
            Retomaste tu conteo en curso (último avance: {dayMonth(resumedAt)}, {time(resumedAt)}).
            {conflicts.size > 0 && ` El stock de ${conflicts.size} producto(s) cambió desde que los contaste: vuelve a contarlos.`}
          </span>
        </div>
      )}

      {(others.length > 0 || (status?.doneToday && status.last && !resumedAt)) && (
        <div className="alert alert-warning count-others" role="status">
          {others.map(o => (
            <span key={`${o.name}-${o.updatedAt}`}>
              {o.name} también está contando hoy: lleva {o.countedCount} de {total || '…'}, último avance a las {time(o.updatedAt)}.
            </span>
          ))}
          {status?.doneToday && status.last && !resumedAt && (
            <span>
              Hoy ya contó {status.last.createdBy.firstName} {status.last.createdBy.lastName} a las {time(status.last.createdAt)}.
            </span>
          )}
          <span className="count-others__hint">Pónganse de acuerdo para no contar todo el inventario dos veces.</span>
        </div>
      )}

      <div className="count-progress" role="status" aria-live="polite">
        <div className="count-progress__text">
          <strong>{rows.length} de {total}</strong> contados
          {pending > 0 && <> · faltan {pending}</>}
          {toFix.size > 0 && <span className="count-progress__fix"> · {toFix.size} por corregir</span>}
          <span className={`count-progress__save${unsaved ? ' is-error' : ''}`}>
            {saveState.status === 'saving' && 'Guardando avance…'}
            {saveState.status === 'saved' && `Avance guardado ${time(saveState.at)}`}
            {saveState.status === 'offline' && <><CloudOff size={14} aria-hidden /> Sin conexión: el avance se guardará al volver</>}
            {saveState.status === 'rejected' && <>No se pudo guardar el avance: {saveState.message}</>}
          </span>
        </div>
        <div className="count-progress__bar" aria-hidden>
          <span style={{ width: `${percent}%` }} />
        </div>
        {action && (
          <button
            type="button"
            className={`count-progress__action${action.kind === 'save' ? ' is-save' : ''}`}
            onClick={() => (action.kind === 'save' ? openConfirm() : changeView(action.kind))}
            disabled={saving}
          >
            {action.label}
          </button>
        )}
      </div>

      <div className="bulk-toolbar count-toolbar">
        <input
          type="text" value={search} onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar producto o código…" className="filter-select-modern bulk-toolbar__search" aria-label="Buscar producto"
        />
        <Select
          value={view}
          onChange={(e) => changeView(e.target.value as View)}
          options={viewOptions}
          aria-label="Qué filas mostrar"
        />
        <Select
          value={kind}
          onChange={(e) => { setKind(e.target.value as ProductKind | ''); setCategory(''); }}
          options={KIND_FILTER_OPTIONS}
          aria-label="Tipo de producto"
        />
        <Select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          options={[{ value: '', label: 'Todas las categorías' }, ...categoryOptions(kind)]}
          aria-label="Categoría"
        />
      </div>

      {view === 'review' && toFix.size > 0 && (
        <div className="count-review-bar">
          <span>¿Alguien registró una compra mientras contabas? Trae el stock de ahora sin perder lo escrito.</span>
          <button type="button" className="action-btn secondary" onClick={() => { void refreshStock(); }} disabled={refreshingStock || saving}>
            <RefreshCw size={16} aria-hidden /> {refreshingStock ? 'Actualizando…' : 'Actualizar stock del sistema'}
          </button>
        </div>
      )}

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
          {registeredBefore && <> <Link to={`/inventory/counts/${registeredBefore}`}>Ver el conteo registrado</Link></>}
        </div>
      )}

      <div className="bulk-sheet">
        <table className="bulk-table count-table">
          <thead>
            <tr>
              <th className="bulk-table__product">Producto</th>
              <th className="bulk-table__num count-table__prev">
                {previous ? `Conteo anterior (${dayMonth(previous.createdAt)})` : 'Conteo anterior'}
              </th>
              <th className="bulk-table__num">En sistema</th>
              <th className="bulk-table__num">Contado</th>
              <th className="bulk-table__num count-table__diff">Diferencia</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr><td colSpan={5} className="table-empty">
                {products.length === 0
                  ? 'No hay productos activos.'
                  : view === 'pending' && pending === 0
                    ? 'No queda nada pendiente: ya puedes revisar y guardar.'
                    : 'Ningún producto coincide con los filtros.'}
              </td></tr>
            ) : visible.map((p, i) => {
              const value = entries[p.id]?.counted ?? '';
              const diff = value === '' ? null : Number(value) - p.stock;
              const conflict = conflicts.has(p.id);
              const tooMany = !conflict && diff !== null && diff > 0;
              const checked = verifiedOver.has(p.id);
              const before = previous?.items[p.id];
              const rowClass = conflict || tooMany ? 'is-conflict' : value !== '' ? 'is-changed' : '';
              return (
                <tr key={p.id} className={rowClass}>
                  <td className="bulk-table__product">
                    <span className="bulk-table__name">{p.name}</span>
                    {conflict ? (
                      <span className="bulk-table__meta count-row-msg">
                        El stock cambió desde que lo contaste (era {entries[p.id]?.expected}, ahora {p.stock}): vuelve a contarlo.
                        {Number(value) === p.stock && (
                          <button type="button" className="link-btn count-row-msg__action" onClick={() => update(p.id, value)} disabled={saving}>
                            Sí, hay {p.stock}
                          </button>
                        )}
                      </span>
                    ) : tooMany ? (
                      <span className="bulk-table__meta count-row-msg">
                        {!checked ? (
                          'Comprobando el stock del sistema…'
                        ) : (
                          <>
                            Hay más de lo que dice el sistema ({p.stock}). El conteo no sube stock: si llegó mercadería, regístrala en Compras.
                            {canPurchase ? (
                              <button type="button" className="action-btn secondary count-row-msg__action" onClick={() => { void goToPurchase(p.id); }} disabled={saving}>
                                Registrar la compra de este producto
                              </button>
                            ) : (
                              <span className="count-row-msg__hint"> Avisa a quien registra las compras.</span>
                            )}
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="bulk-table__meta">{[p.brand, p.presentation].filter(Boolean).join(' · ')}</span>
                    )}
                    {before !== undefined && (
                      <span className="bulk-table__meta count-table__prev-inline">Conteo anterior: {before}</span>
                    )}
                    {diff !== null && !conflict && !tooMany && (
                      <span className={`bulk-table__meta count-table__diff-inline count-diff${diff ? ' is-shortage' : ''}`}>
                        {diff === 0 ? 'Cuadra' : `Diferencia ${signed(diff)}`}
                      </span>
                    )}
                  </td>
                  <td className="bulk-table__num count-table__prev">{before ?? <span className="text-secondary">—</span>}</td>
                  <td className="bulk-table__num">{p.stock}</td>
                  <td className="bulk-table__num">
                    <input
                      data-count={p.id} inputMode="numeric" value={value} placeholder="—"
                      onChange={(e) => update(p.id, e.target.value)} onKeyDown={(e) => handleKey(e, i)}
                      onFocus={(e) => e.target.select()} className="bulk-cell bulk-cell--qty count-cell"
                      aria-label={`Contado de ${p.name}`} aria-invalid={tooMany || conflict || undefined} disabled={saving}
                    />
                  </td>
                  <td className={`bulk-table__num count-table__diff count-diff${diff && !conflict && !tooMany ? ' is-shortage' : ''}`}>
                    {diff === null || conflict || tooMany ? '' : diff === 0 ? 'Cuadra' : signed(diff)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="bulk-footer">
        <span className="bulk-footer__summary">
          {rows.length === 0 ? (
            <span className="bulk-footer__hint">
              <Info size={16} aria-hidden />
              <span>
                Escribe cuántas unidades hay de cada producto (0 si no queda ninguna). No puede ser más de lo que dice el sistema.
                <span className="bulk-footer__keys"> Con teclado, <kbd>Enter</kbd> pasa a la siguiente fila.</span>
              </span>
            </span>
          ) : (
            <span>
              <strong className="bulk-footer__count">{rows.length} de {total}</strong> contados · {withDifference.length} con diferencia
            </span>
          )}
          {shortage > 0 && <span className="count-diff is-shortage"> · −{shortage} faltante(s)</span>}
          {rows.length > 0 && pending > 0 && (
            <button type="button" className="link-btn" onClick={() => changeView('pending')}>
              {pending === 1 ? 'Ver el que falta' : `Ver los ${pending} que faltan`}
            </button>
          )}
          {toFix.size > 0 && (
            <button type="button" className="link-btn" onClick={() => changeView('review')}>
              {toFix.size === 1 ? 'Ver el que hay que corregir' : `Ver los ${toFix.size} por corregir`}
            </button>
          )}
          {(rows.length > 0 || resumedAt) && (
            <button type="button" className="link-btn count-discard" onClick={() => setDiscardOpen(true)} disabled={saving}>
              Descartar conteo
            </button>
          )}
        </span>
        <div className="bulk-footer__actions">
          {blockedReason && rows.length > 0 && <span className="count-save-reason">{blockedReason}</span>}
          <button type="button" className="action-btn secondary" onClick={() => leave('/inventory/counts')} disabled={saving}>
            {rows.length > 0 ? 'Seguir después' : 'Cancelar'}
          </button>
          <button
            type="button" className="action-btn primary" onClick={openConfirm}
            disabled={saving || !canSave}
            title={blockedReason ?? undefined}
          >
            Revisar y guardar
          </button>
        </div>
      </div>

      <CountConfirmModal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => { void save(); }}
        saving={saving}
        countedCount={rows.length}
        shortages={confirmRows}
        losses={losses}
        onLossChange={(productId, value) => {
          setLosses(prev => {
            const next = { ...prev };
            if (value) next[productId] = value;
            else delete next[productId];
            return next;
          });
          scheduleSave();
        }}
        lossesInvalid={lossesInvalid}
        note={note}
        onNoteChange={(value) => { setNote(value); scheduleSave(); }}
        error={confirmError}
      />

      <Modal isOpen={discardOpen} onClose={() => { if (!saving) setDiscardOpen(false); }} title="Descartar conteo en curso" size="small">
        <p>Se borra el avance de {rows.length} producto(s) contado(s). El stock no cambia. Esta acción no se puede deshacer.</p>
        <div className="modal-actions">
          <button type="button" className="action-btn secondary" onClick={() => setDiscardOpen(false)} disabled={saving}>
            Volver
          </button>
          <button type="button" className="action-btn primary" onClick={discard} disabled={saving}>
            {saving ? 'Descartando...' : 'Descartar'}
          </button>
        </div>
      </Modal>

      <Modal isOpen={leaveTo !== null} onClose={() => setLeaveTo(null)} title="Tu avance no está guardado" size="small">
        <p>
          {lastSavedAt
            ? `Lo que contaste desde las ${time(lastSavedAt)} todavía no se guardó.`
            : 'Lo que contaste todavía no se guardó.'}
          {' '}Si sales ahora, puedes perderlo.
        </p>
        <div className="modal-actions">
          <button type="button" className="action-btn secondary" onClick={() => { const to = leaveTo; setLeaveTo(null); if (to) navigate(to); }}>
            Salir igual
          </button>
          <button type="button" className="action-btn primary" onClick={() => { setLeaveTo(null); dirty.current = true; void saveDraft(); }}>
            Quedarme e intentar guardar
          </button>
        </div>
      </Modal>
    </PageDetailLayout>
  );
}
