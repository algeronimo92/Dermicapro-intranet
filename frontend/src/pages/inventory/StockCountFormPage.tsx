import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { CloudOff, Info } from 'lucide-react';
import { PageDetailLayout } from '../../components/templates';
import { Select } from '../../components/Select';
import { Modal } from '../../components/Modal';
import {
  apiErrorMessage,
  categoryOptions,
  inventoryService,
  KIND_FILTER_OPTIONS,
  newClientRequestId,
  type PreviousCount,
  type Product,
  type ProductKind,
  type StockCountConflict,
  type StockCountDraftItems,
} from '../../services/inventory.service';
import { notifyInventoryChanged } from '../../services/notifications.service';
import { formatDateTime, formatTime } from '../../utils/dateUtils';

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);
const time = (value: string | Date) => formatTime(value);
const dayMonth = (value: string) => formatDateTime(value, { day: '2-digit', month: 'short' });

/** Una fila contada: lo escrito y el stock del sistema que se veía al escribirlo. */
interface Entry {
  counted: string;
  expected: number;
}

type View = 'all' | 'pending' | 'counted' | 'difference' | 'review';
type SaveState = { status: 'idle' } | { status: 'saving' } | { status: 'saved'; at: Date } | { status: 'error' };

const AUTOSAVE_MS = 700;
const RETRY_MS = 8000;

const toDraftItems = (entries: Record<string, Entry>): StockCountDraftItems =>
  Object.fromEntries(Object.entries(entries).map(([id, e]) => [id, { counted: Number(e.counted), expected: e.expected }]));

/**
 * Conteo de inventario: se cuenta todo el inventario, escribiendo junto a cada
 * producto lo que hay en el estante. El avance se guarda solo en el perfil de
 * la persona (borrador) y se retoma si se cierra la sesión. Al guardar, los
 * productos con menos unidades que el sistema quedan ajustados a lo contado.
 * No se puede contar de más: lo que entra se registra en Compras.
 *
 * Si el stock de un producto cambia después de contarlo (entró una compra),
 * esa fila se marca para volver a contarla: ajustar sobre un número viejo
 * borraría ese movimiento.
 */
export function StockCountFormPage() {
  const navigate = useNavigate();

  const [products, setProducts] = useState<Product[]>([]);
  const [previous, setPrevious] = useState<PreviousCount | null>(null);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [conflicts, setConflicts] = useState<Set<string>>(new Set());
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
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Un identificador por conteo: reintentar tras un corte no lo duplica.
  const [clientRequestId] = useState(newClientRequestId);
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
        const changed = new Set<string>();
        for (const [id, item] of Object.entries(draft.items)) {
          const product = byId.get(id);
          if (!product) continue; // se desactivó o ya no existe
          restored[id] = { counted: String(item.counted), expected: item.expected };
          if (product.stock !== item.expected) changed.add(id);
        }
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
    return () => { cancelled = true; };
  }, []);

  // ----- Guardado automático del avance -----
  const latest = useRef({ entries, note });
  useEffect(() => { latest.current = { entries, note }; }, [entries, note]);
  const retry = useRef<() => void>(() => undefined);
  const dirty = useRef(false);
  const finished = useRef(false); // el conteo ya se registró o se descartó
  const timer = useRef<number | undefined>(undefined);
  const inFlight = useRef<Promise<void> | null>(null);

  const saveDraft = useCallback((): Promise<void> => {
    window.clearTimeout(timer.current);
    if (finished.current || !dirty.current) return inFlight.current ?? Promise.resolve();
    // Un guardado a la vez: el siguiente sale cuando termina el que está en curso.
    const run = (inFlight.current ?? Promise.resolve()).then(async () => {
      if (finished.current || !dirty.current) return;
      dirty.current = false;
      setSaveState({ status: 'saving' });
      try {
        const { entries: e, note: n } = latest.current;
        await inventoryService.saveStockCountDraft(toDraftItems(e), n.trim() || undefined);
        if (!finished.current) setSaveState({ status: 'saved', at: new Date() });
      } catch {
        dirty.current = true;
        if (!finished.current) {
          setSaveState({ status: 'error' });
          timer.current = window.setTimeout(() => retry.current(), RETRY_MS);
        }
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

  // Al salir de la pantalla o al ocultarse la pestaña, se guarda lo pendiente.
  useEffect(() => {
    const flush = () => { if (document.visibilityState === 'hidden') void saveDraft(); };
    document.addEventListener('visibilitychange', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      void saveDraft();
    };
  }, [saveDraft]);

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

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter(p => {
      if (kind && p.kind !== kind) return false;
      if (category && p.category !== category) return false;
      const entry = entries[p.id];
      const keep = sticky.has(p.id);
      if (view === 'pending' && entry && !keep) return false;
      if (view === 'counted' && !entry) return false;
      if (view === 'difference' && !(entry && Number(entry.counted) < p.stock) && !keep) return false;
      if (view === 'review' && !conflicts.has(p.id) && !over.has(p.id) && !keep) return false;
      return !q || [p.name, p.brand, p.presentation, p.barcode].some(v => v?.toLowerCase().includes(q));
    });
  }, [products, search, kind, category, view, entries, conflicts, over, sticky]);

  const changeView = (next: View) => { setView(next); setSticky(new Set()); };

  const update = (id: string, value: string) => {
    const product = byId.get(id);
    if (!product) return;
    const digits = value.replace(/\D/g, '').slice(0, 7);
    setError(null);
    setSticky(prev => (prev.has(id) ? prev : new Set(prev).add(id)));
    setEntries(prev => {
      const next = { ...prev };
      if (digits === '') delete next[id];
      // Lo que se escribe ahora se contó contra el stock que hoy muestra la fila.
      else next[id] = { counted: digits, expected: product.stock };
      return next;
    });
    setConflicts(prev => {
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

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // Que no quede un guardado del borrador a medias: llegaría después de registrar.
      window.clearTimeout(timer.current);
      await inFlight.current;
      finished.current = true;
      const { id } = await inventoryService.createStockCount({
        clientRequestId,
        note: note.trim() || undefined,
        items: rows.map(r => ({ productId: r.product.id, expectedStock: entries[r.product.id].expected, countedStock: r.countedStock })),
      });
      notifyInventoryChanged();
      navigate(`/inventory/counts/${id}`, { replace: true, state: { registered: true } });
    } catch (err) {
      finished.current = false;
      setConfirmOpen(false);
      const data = axios.isAxiosError(err) ? err.response?.data : undefined;
      const changed = data?.conflicts as StockCountConflict[] | undefined;
      if (changed?.length) {
        // Se actualiza el stock del sistema de esas filas para volver a contarlas.
        const stockById = new Map(changed.map(c => [c.productId, c.stock]));
        setProducts(prev => prev.map(p => (stockById.has(p.id) ? { ...p, stock: stockById.get(p.id)! } : p)));
        setConflicts(new Set(changed.map(c => c.productId)));
        changeView('review');
      } else if (data?.missing) {
        // Entró un producto nuevo mientras se contaba: se recarga la lista.
        inventoryService.getAllActiveProducts().then(setProducts).catch(() => undefined);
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

  const canSave = pending === 0 && toFix.size === 0 && total > 0;
  const viewOptions = [
    { value: 'all', label: `Todos (${total})` },
    { value: 'pending', label: `Pendientes (${pending})` },
    { value: 'counted', label: `Contados (${rows.length})` },
    { value: 'difference', label: `Con diferencia (${withDifference.length})` },
    ...(toFix.size > 0 || view === 'review' ? [{ value: 'review', label: `Por corregir (${toFix.size})` }] : []),
  ];

  return (
    <PageDetailLayout
      title="Conteo de inventario"
      subtitle="Cuenta todos los productos. El avance se guarda solo y puedes retomarlo después"
      onBack={() => navigate('/inventory/counts')}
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
          <button type="button" className="link-btn" onClick={() => setDiscardOpen(true)} disabled={saving}>
            Descartar y empezar de cero
          </button>
        </div>
      )}

      <div className="count-progress" role="status" aria-live="polite">
        <div className="count-progress__text">
          <strong>{rows.length} de {total}</strong> contados
          {pending > 0 && <> · faltan {pending}</>}
          <span className={`count-progress__save${saveState.status === 'error' ? ' is-error' : ''}`}>
            {saveState.status === 'saving' && 'Guardando avance…'}
            {saveState.status === 'saved' && `Avance guardado ${time(saveState.at)}`}
            {saveState.status === 'error' && <><CloudOff size={14} aria-hidden /> Sin conexión: el avance se guardará al volver</>}
          </span>
        </div>
        <div className="count-progress__bar" aria-hidden>
          <span style={{ width: `${percent}%` }} />
        </div>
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

      {error && <div className="alert alert-error" role="alert">{error}</div>}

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
              const before = previous?.items[p.id];
              const rowClass = conflict || tooMany ? 'is-conflict' : value !== '' ? 'is-changed' : '';
              return (
                <tr key={p.id} className={rowClass}>
                  <td className="bulk-table__product">
                    <span className="bulk-table__name">{p.name}</span>
                    <span className="bulk-table__meta">
                      {conflict
                        ? `El stock cambió desde que lo contaste (era ${entries[p.id]?.expected}): vuelve a contarlo`
                        : tooMany
                          ? `No puede ser más que el sistema (${p.stock}). Si llegó mercadería, regístrala en Compras`
                          : [p.brand, p.presentation].filter(Boolean).join(' · ')}
                    </span>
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
                      aria-label={`Contado de ${p.name}`} aria-invalid={tooMany || undefined} disabled={saving}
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
        </span>
        <div className="bulk-footer__actions">
          <button type="button" className="action-btn secondary" onClick={() => navigate('/inventory/counts')} disabled={saving}>
            {rows.length > 0 ? 'Seguir después' : 'Cancelar'}
          </button>
          <button
            type="button" className="action-btn primary" onClick={() => setConfirmOpen(true)}
            disabled={saving || !canSave}
            title={canSave ? undefined : pending > 0 ? `Faltan ${pending} productos por contar` : 'Hay productos por corregir'}
          >
            Revisar y guardar
          </button>
        </div>
      </div>

      <Modal isOpen={confirmOpen} onClose={() => { if (!saving) setConfirmOpen(false); }} title="Guardar conteo" size="medium">
        <p>
          Se registran los <strong>{rows.length}</strong> productos contados.{' '}
          {withDifference.length === 0
            ? 'Todos cuadran con el sistema: el stock no cambia.'
            : `${withDifference.length} se ajustarán a lo contado:`}
        </p>
        {withDifference.length > 0 && (
          <ul className="count-confirm">
            {withDifference.map(r => (
              <li key={r.product.id}>
                <span>{r.product.name}</span>
                <span>
                  {r.product.stock} → <strong>{r.countedStock}</strong>{' '}
                  <span className="count-diff is-shortage">({signed(r.difference)})</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <label className="count-confirm__note">
          <span className="field-label">Nota (opcional)</span>
          <input
            type="text" value={note} maxLength={300} onChange={(e) => { setNote(e.target.value); scheduleSave(); }}
            placeholder="Ej: conteo de cierre" className="filter-select-modern" disabled={saving}
          />
        </label>
        <div className="modal-actions">
          <button type="button" className="action-btn secondary" onClick={() => setConfirmOpen(false)} disabled={saving}>
            Volver
          </button>
          <button type="button" className="action-btn primary" onClick={save} disabled={saving}>
            {saving ? 'Guardando...' : 'Guardar conteo'}
          </button>
        </div>
      </Modal>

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
    </PageDetailLayout>
  );
}
