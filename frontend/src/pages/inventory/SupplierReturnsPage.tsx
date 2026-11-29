import { useEffect, useId, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/Button';
import { Select } from '../../components/Select';
import { Pagination } from '../../components/Pagination';
import { PageListLayout } from '../../components/templates';
import { lastDaysRange, RETURN_STATUS_CLASS } from '../../components/inventory/ReturnRules';
import {
  apiErrorMessage,
  formatDateOnly,
  inventoryService,
  RETURN_REASON_LABELS,
  RETURN_STATUS_LABELS,
  type InventoryPerson,
  type SupplierReturn,
  type SupplierReturnListFilters,
  type SupplierReturnReason,
} from '../../services/inventory.service';
import '../../styles/inventory-returns.css';

const PAGE_SIZE = 20;
const QUICK_RANGES = [7, 30, 90];

const STATUS_OPTIONS = [
  { value: '', label: 'Todas' },
  { value: 'pending', label: 'Pendientes de respuesta' },
  { value: 'closed', label: 'Con respuesta del proveedor' },
];
const REASON_OPTIONS = [
  { value: '', label: 'Todos los motivos' },
  ...Object.entries(RETURN_REASON_LABELS).map(([value, label]) => ({ value, label })),
];

type FilterKey = 'status' | 'reason' | 'person' | 'from' | 'to' | 'q' | 'page';

/** Historial de devoluciones al proveedor: qué salió, cuándo, por qué y qué respondió el proveedor. */
export function SupplierReturnsPage() {
  const navigate = useNavigate();
  const id = useId();
  const { modules } = useAuth();
  // Los filtros viven en la dirección: al volver del detalle siguen puestos y
  // el enlace «Pendientes» se puede compartir.
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as '' | 'pending' | 'closed';
  const reason = (params.get('reason') ?? '') as SupplierReturnReason | '';
  const person = params.get('person') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const query = params.get('q') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const [returns, setReturns] = useState<SupplierReturn[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [people, setPeople] = useState<InventoryPerson[]>([]);
  const [search, setSearch] = useState(query);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const setFilters = (changes: Partial<Record<FilterKey, string>>) => {
    setParams(() => {
      // Desde la dirección actual, no desde la de este render: el buscador
      // aplica su texto 300 ms después y no debe borrar un filtro tocado entre medio.
      const next = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      if (!('page' in changes)) next.delete('page');
      return next;
    }, { replace: true });
  };

  useEffect(() => {
    const t = setTimeout(() => { if (search.trim() !== query) setFilters({ q: search.trim() }); }, 300);
    return () => clearTimeout(t);
    // Sólo reacciona a lo que se escribe; query cambia como resultado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getInventoryPeople()
      .then(list => { if (!cancelled) setPeople(list); })
      .catch(() => { if (!cancelled) setPeople([]); });
    return () => { cancelled = true; };
  }, []);

  // «Cargando» mientras la lista en pantalla no es la de los filtros actuales.
  const requestKey = JSON.stringify([page, query, from, to, person, reason, status]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let cancelled = false;
    const filters: SupplierReturnListFilters = {
      page, limit: PAGE_SIZE, search: query, from, to, createdById: person,
      ...(reason && { reason }), ...(status && { status }),
    };
    inventoryService.getSupplierReturns(filters)
      .then(res => {
        if (cancelled) return;
        setReturns(res.data);
        setTotal(res.total);
        setTotalPages(res.totalPages);
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudieron cargar las devoluciones')); })
      .finally(() => { if (!cancelled) setLoadedKey(requestKey); });
    return () => { cancelled = true; };
  }, [requestKey, page, query, from, to, person, reason, status]);

  // Cuántas esperan respuesta del proveedor, sin importar los demás filtros:
  // es lo que se olvida si nada lo recuerda.
  useEffect(() => {
    let cancelled = false;
    inventoryService.getSupplierReturns({ status: 'pending', limit: 1 })
      .then(res => { if (!cancelled) setPendingCount(res.total); })
      .catch(() => { if (!cancelled) setPendingCount(null); });
    return () => { cancelled = true; };
  }, []);

  const activeFilters = [status, reason, person, from || to].filter(Boolean).length;
  const hasFilters = activeFilters > 0 || Boolean(query);
  const rangeIs = (days: number) => {
    const r = lastDaysRange(days);
    return from === r.from && to === r.to;
  };

  return (
    <PageListLayout
      title="Devoluciones al proveedor"
      actions={modules.inventory.return && (
        <Button variant="primary" onClick={() => navigate('/inventory/returns/new')}>+ Registrar devolución</Button>
      )}
      filters={
        <div className="returns-filters">
          <div className="returns-filters__top">
            <label className="inventory-sr-only" htmlFor={`${id}-search`}>Buscar devoluciones</label>
            <input
              id={`${id}-search`} type="search" placeholder="Buscar por producto, proveedor o nota..."
              value={search} onChange={(e) => setSearch(e.target.value)} className="filter-select-modern returns-filters__search"
            />
            <button
              type="button" className={`action-btn ${status === 'pending' ? 'primary' : 'secondary'} returns-filters__pending`}
              aria-pressed={status === 'pending'}
              onClick={() => setFilters({ status: status === 'pending' ? '' : 'pending' })}
            >
              Pendientes{pendingCount !== null ? ` (${pendingCount})` : ''}
            </button>
            <button
              type="button" className="action-btn secondary returns-filters__toggle" aria-expanded={filtersOpen}
              aria-controls={`${id}-more`} onClick={() => setFiltersOpen(o => !o)}
            >
              <SlidersHorizontal size={16} aria-hidden /> Filtros{activeFilters ? ` (${activeFilters})` : ''}
            </button>
          </div>
          <div id={`${id}-more`} className={`returns-filters__more${filtersOpen ? ' is-open' : ''}`}>
            <Select
              value={status} onChange={(e) => setFilters({ status: e.target.value })}
              options={STATUS_OPTIONS} aria-label="Estado de la devolución"
            />
            <Select
              value={reason} onChange={(e) => setFilters({ reason: e.target.value })}
              options={REASON_OPTIONS} aria-label="Motivo"
            />
            {people.length > 0 && (
              <Select
                value={person} onChange={(e) => setFilters({ person: e.target.value })}
                options={[{ value: '', label: 'Todas las personas' }, ...people.map(p => ({ value: p.id, label: `${p.firstName} ${p.lastName}` }))]}
                aria-label="Registrada por"
              />
            )}
            <div className="returns-filters__dates">
              <label className="returns-filters__date">
                <span>Desde</span>
                <input type="date" value={from} max={to || undefined} onChange={(e) => setFilters({ from: e.target.value })} className="filter-select-modern" />
              </label>
              <label className="returns-filters__date">
                <span>Hasta</span>
                <input type="date" value={to} min={from || undefined} onChange={(e) => setFilters({ to: e.target.value })} className="filter-select-modern" />
              </label>
              <div className="returns-filters__quick" role="group" aria-label="Periodo">
                {QUICK_RANGES.map(days => (
                  <button
                    key={days} type="button" className={`return-chip${rangeIs(days) ? ' is-active' : ''}`} aria-pressed={rangeIs(days)}
                    onClick={() => setFilters(lastDaysRange(days))}
                  >
                    {days} días
                  </button>
                ))}
                {(from || to) && (
                  <button type="button" className="return-chip" onClick={() => setFilters({ from: '', to: '' })}>Todas las fechas</button>
                )}
              </div>
            </div>
            {hasFilters && (
              <button type="button" className="link-btn" onClick={() => { setSearch(''); setFilters({ status: '', reason: '', person: '', from: '', to: '', q: '' }); }}>
                Quitar filtros
              </button>
            )}
          </div>
        </div>
      }
      total={total}
      totalLabel={total === 1 ? 'devolución' : 'devoluciones'}
      isLoading={loading}
      error={error}
    >
      {returns.length === 0 ? (
        <div className="inventory-empty">
          {hasFilters
            ? status === 'pending' && activeFilters === 1 && !query
              ? 'No hay devoluciones esperando respuesta del proveedor.'
              : 'Ninguna devolución coincide con los filtros.'
            : 'Todavía no hay devoluciones registradas.'}
        </div>
      ) : (
        <div className="table-container">
          <table className="table returns-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Estado</th>
                <th>Motivo</th>
                <th>Productos</th>
                <th>Proveedor</th>
                <th>Registrada por</th>
              </tr>
            </thead>
            <tbody>
              {returns.map(r => (
                <tr key={r.id} className="is-clickable" onClick={() => navigate(`/inventory/returns/${r.id}`)}>
                  <td data-label="Fecha" style={{ whiteSpace: 'nowrap' }}>
                    {/* Enlace real: con teclado también se abre el detalle. */}
                    <Link to={`/inventory/returns/${r.id}`} onClick={(e) => e.stopPropagation()} className="returns-table__link">
                      {formatDateOnly(r.returnDate)}
                    </Link>
                  </td>
                  <td data-label="Estado">
                    <span className={RETURN_STATUS_CLASS[r.status]}>{RETURN_STATUS_LABELS[r.status]}</span>
                    {r.followups[0] && (
                      <span className="bulk-table__meta">desde {formatDateOnly(r.followups[0].followupDate)}</span>
                    )}
                  </td>
                  <td data-label="Motivo">
                    <span className="return-reason">{RETURN_REASON_LABELS[r.reason]}</span>
                    {r.note && <span className="bulk-table__meta">{r.note}</span>}
                  </td>
                  <td data-label="Productos">
                    <ul className="return-items">
                      {r.items.map(item => (
                        <li key={item.id}>
                          <strong>{item.quantity}</strong> × {item.product.name}
                          {item.product.presentation && <span className="text-secondary"> · {item.product.presentation}</span>}
                          {item.reason && item.reason !== r.reason && (
                            <span className="text-secondary"> · {RETURN_REASON_LABELS[item.reason]}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td data-label="Proveedor">{r.supplierName || <span className="text-secondary">—</span>}</td>
                  <td data-label="Registrada por">{r.createdBy.firstName} {r.createdBy.lastName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <Pagination
          currentPage={page} totalPages={totalPages} onPageChange={(p) => setFilters({ page: String(p) })}
          totalItems={total} pageSize={PAGE_SIZE} itemLabel="devoluciones"
        />
      )}
    </PageListLayout>
  );
}
