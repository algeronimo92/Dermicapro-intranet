import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FileText } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Pagination } from '../../components/Pagination';
import { Select } from '../../components/Select';
import { PageListLayout } from '../../components/templates';
import {
  apiErrorMessage,
  formatDateOnly,
  formatInvoiceAmount,
  inventoryService,
  todayKey,
  type InventoryPerson,
  type PurchaseListFilters,
  type PurchaseSummary,
  type PurchaseTotals,
} from '../../services/inventory.service';
import '../../styles/inventory-purchases.css';

const PAGE_SIZE = 20;

const INVOICE_OPTIONS = [
  { value: '', label: 'Con y sin factura' },
  { value: 'with', label: 'Con factura' },
  { value: 'without', label: 'Sin factura' },
];

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('es-PE')} ${n === 1 ? one : many}`;

export function PurchasesPage() {
  const navigate = useNavigate();
  const { modules } = useAuth();
  const [purchases, setPurchases] = useState<PurchaseSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [totals, setTotals] = useState<PurchaseTotals | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [createdById, setCreatedById] = useState('');
  const [invoiceFilter, setInvoiceFilter] = useState<'' | 'with' | 'without'>('');
  const [people, setPeople] = useState<InventoryPerson[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  // El filtro por persona es una ayuda: si la lista de personas no carga, no se muestra.
  useEffect(() => {
    let cancelled = false;
    inventoryService.getInventoryPeople()
      .then(list => { if (!cancelled) setPeople(list); })
      .catch(() => { /* sin filtro por persona */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Un rango al revés se corrige solo en vez de dar error.
    const [start, end] = from && to && from > to ? [to, from] : [from, to];
    const filters: PurchaseListFilters = {
      page, limit: PAGE_SIZE, search: debouncedSearch,
      from: start || undefined, to: end || undefined,
      createdById: createdById || undefined, invoice: invoiceFilter || undefined,
    };
    inventoryService.getPurchases(filters)
      .then(res => {
        if (cancelled) return;
        setPurchases(res.data);
        setTotal(res.total);
        setTotals(res.totals ?? null);
        setTotalPages(res.totalPages);
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudieron cargar las compras')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, debouncedSearch, from, to, createdById, invoiceFilter]);

  const filtered = Boolean(debouncedSearch || from || to || createdById || invoiceFilter);
  const clearFilters = () => {
    setSearch('');
    setFrom('');
    setTo('');
    setCreatedById('');
    setInvoiceFilter('');
    setPage(1);
  };
  const onFilter = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(1); };

  return (
    <PageListLayout
      title="Compras"
      actions={modules.inventory.purchase && (
        <Button variant="primary" onClick={() => navigate('/inventory/purchases/new')}>+ Registrar compra</Button>
      )}
      filters={
        <div className="purchases-filters">
          <Input
            type="text"
            placeholder={modules.invoices.view ? 'Buscar por producto, proveedor o nota...' : 'Buscar por producto o nota...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="search-input"
            aria-label="Buscar compras"
          />
          <label htmlFor="purchases-from">
            <span className="field-label">Desde</span>
            <input
              id="purchases-from" type="date" value={from} max={to || todayKey()} className="filter-select-modern"
              onChange={(e) => onFilter(setFrom)(e.target.value)}
            />
          </label>
          <label htmlFor="purchases-to">
            <span className="field-label">Hasta</span>
            <input
              id="purchases-to" type="date" value={to} min={from || undefined} max={todayKey()} className="filter-select-modern"
              onChange={(e) => onFilter(setTo)(e.target.value)}
            />
          </label>
          {people.length > 0 && (
            <Select
              value={createdById}
              onChange={(e) => onFilter(setCreatedById)(e.target.value)}
              options={[{ value: '', label: 'Todas las personas' },
                ...people.map(p => ({ value: p.id, label: `${p.firstName} ${p.lastName}` }))]}
              aria-label="Registrada por"
            />
          )}
          <Select
            value={invoiceFilter}
            onChange={(e) => onFilter(setInvoiceFilter)(e.target.value as '' | 'with' | 'without')}
            options={INVOICE_OPTIONS}
            aria-label="Factura"
          />
          {filtered && (
            <button type="button" className="link-btn purchases-filters__clear" onClick={clearFilters}>Limpiar filtros</button>
          )}
        </div>
      }
      total={total}
      totalLabel={total === 1 ? 'compra' : 'compras'}
      isLoading={loading}
      error={error}
    >
      {totals && totals.purchases > 0 && (
        <p className="purchases-totals" role="status">
          <span>{filtered ? 'En lo filtrado' : 'En total'}:</span>
          <span><strong>{plural(totals.purchases, 'compra', 'compras')}</strong></span>
          <span><strong>{plural(totals.units, 'unidad', 'unidades')}</strong> ingresadas</span>
          <span><strong>{totals.withoutInvoice.toLocaleString('es-PE')}</strong> sin factura</span>
        </p>
      )}

      {purchases.length === 0 ? (
        <div className="inventory-empty">
          {filtered ? 'Ninguna compra coincide con los filtros.' : 'Todavía no hay compras registradas.'}
        </div>
      ) : (
        <div className="table-container">
          <table className="table purchases-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Productos</th>
                <th style={{ textAlign: 'right' }}>Unidades</th>
                <th>Factura</th>
                <th>Registrada por</th>
              </tr>
            </thead>
            <tbody>
              {purchases.map(p => (
                <tr key={p.id} className="is-clickable" onClick={() => navigate(`/inventory/purchases/${p.id}`)}>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {/* Enlace real: con teclado también se abre el detalle. */}
                    <Link to={`/inventory/purchases/${p.id}`} className="purchases-row-link" onClick={(e) => e.stopPropagation()}>
                      {formatDateOnly(p.purchaseDate)}
                    </Link>
                  </td>
                  <td>
                    {p.productNames.join(', ')}
                    {p.productCount > p.productNames.length && <span className="text-secondary"> y {p.productCount - p.productNames.length} más</span>}
                    {p.note && <span className="purchases-note">Nota: {p.note}</span>}
                  </td>
                  <td style={{ textAlign: 'right' }}>{p.unitCount}</td>
                  <td>
                    {p.invoice ? (
                      <span className="purchase-invoice-cell">
                        <FileText size={14} aria-hidden /> {p.invoice.issuerName} · {formatInvoiceAmount(p.invoice)}
                      </span>
                    ) : p.hasInvoice ? 'Con factura' : <span className="text-secondary">Sin factura</span>}
                  </td>
                  <td>{p.createdBy.firstName} {p.createdBy.lastName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} itemLabel="compras" />
      )}
    </PageListLayout>
  );
}
