import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Pagination } from '../../components/Pagination';
import { Select } from '../../components/Select';
import { PageListLayout } from '../../components/templates';
import {
  customerLabel,
  productSalesService,
  SALE_PAYMENT_METHODS,
  type ProductSaleFilters,
  type ProductSaleSummary,
  type ProductSaleTotals,
  type ProductSeller,
  type SalePaymentMethod,
} from '../../services/productSales.service';
import { apiErrorMessage } from '../../utils/apiError';
import { formatDateTime, getLocalDateString } from '../../utils/dateUtils';
import { formatSoles } from '../../utils/money';
import { paymentMethodLabel } from '../../utils/paymentMethods';

const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  { value: '', label: 'Vigentes y anuladas' },
  { value: 'active', label: 'Solo vigentes' },
  { value: 'voided', label: 'Solo anuladas' },
];

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('es-PE')} ${n === 1 ? one : many}`;

export function ProductSalesPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Desde la ficha del paciente («Ver en Ventas»): solo sus compras.
  const patientId = searchParams.get('patientId') ?? '';
  const { modules, user } = useAuth();
  const roleName = typeof user?.role === 'string' ? user.role : (user?.role?.name ?? '');
  const isAdmin = roleName === 'admin';

  const [sales, setSales] = useState<ProductSaleSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [totals, setTotals] = useState<ProductSaleTotals | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [method, setMethod] = useState<'' | SalePaymentMethod>('');
  const [status, setStatus] = useState<'' | 'active' | 'voided'>('');
  const [sellers, setSellers] = useState<ProductSeller[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  // El filtro por vendedor es de administración; si la lista no carga, no se muestra.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    productSalesService.getSellers()
      .then(list => { if (!cancelled) setSellers(list); })
      .catch(() => { /* sin filtro por vendedor */ });
    return () => { cancelled = true; };
  }, [isAdmin]);

  useEffect(() => {
    let cancelled = false;
    // Un rango al revés se corrige solo en vez de dar error.
    const [start, end] = from && to && from > to ? [to, from] : [from, to];
    const filters: ProductSaleFilters = {
      page, limit: PAGE_SIZE, search: debouncedSearch, from: start || undefined, to: end || undefined,
      sellerId: sellerId || undefined, method: method || undefined, status: status || undefined,
      patientId: patientId || undefined,
    };
    productSalesService.list(filters)
      .then(res => {
        if (cancelled) return;
        setSales(res.data);
        setTotal(res.total);
        setTotals(res.totals);
        setTotalPages(res.totalPages);
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudieron cargar las ventas. Revisa la conexión y recarga la página.')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, debouncedSearch, from, to, sellerId, method, status, patientId]);

  const filtered = Boolean(debouncedSearch || from || to || sellerId || method || status || patientId);
  const clearFilters = () => {
    setSearch('');
    setFrom('');
    setTo('');
    setSellerId('');
    setMethod('');
    setStatus('');
    setPage(1);
    if (patientId) setSearchParams({}, { replace: true });
  };
  const onFilter = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(1); };
  const today = getLocalDateString();

  return (
    <PageListLayout
      title="Ventas de productos"
      actions={modules.productSales.sell && (
        <Button variant="primary" onClick={() => navigate('/product-sales/new')}>
          <Plus size={16} aria-hidden /> Nueva venta
        </Button>
      )}
      filters={
        <div className="sales-filters">
          <Input
            type="text" placeholder="Buscar por número, cliente, DNI o producto..." value={search}
            onChange={(e) => setSearch(e.target.value)} className="search-input" aria-label="Buscar ventas"
          />
          <label htmlFor="sales-from">
            <span className="field-label">Desde</span>
            <input id="sales-from" type="date" value={from} max={to || today} className="filter-select-modern" onChange={(e) => onFilter(setFrom)(e.target.value)} />
          </label>
          <label htmlFor="sales-to">
            <span className="field-label">Hasta</span>
            <input id="sales-to" type="date" value={to} min={from || undefined} max={today} className="filter-select-modern" onChange={(e) => onFilter(setTo)(e.target.value)} />
          </label>
          {isAdmin && sellers.length > 0 && (
            <Select
              value={sellerId} onChange={(e) => onFilter(setSellerId)(e.target.value)} aria-label="Vendedor"
              options={[{ value: '', label: 'Todos los vendedores' }, ...sellers.map(s => ({ value: s.id, label: `${s.firstName} ${s.lastName}` }))]}
            />
          )}
          <Select
            value={method} onChange={(e) => onFilter(setMethod)(e.target.value as '' | SalePaymentMethod)} aria-label="Método de pago"
            options={[{ value: '', label: 'Todos los métodos' }, ...SALE_PAYMENT_METHODS.map(m => ({ value: m, label: paymentMethodLabel(m) }))]}
          />
          <Select value={status} onChange={(e) => onFilter(setStatus)(e.target.value as '' | 'active' | 'voided')} options={STATUS_OPTIONS} aria-label="Estado de la venta" />
          {patientId && (
            <span className="sales-filters__chip">
              Solo compras de {sales[0]?.patient ? `${sales[0].patient.firstName} ${sales[0].patient.lastName}` : 'un paciente'}
              <button type="button" className="link-btn" onClick={() => { setSearchParams({}, { replace: true }); setPage(1); }}>Ver todos</button>
            </span>
          )}
          {filtered && <button type="button" className="link-btn" onClick={clearFilters}>Limpiar filtros</button>}
        </div>
      }
      total={total}
      totalLabel={total === 1 ? 'venta' : 'ventas'}
      isLoading={loading}
      error={error}
    >
      {totals && totals.sales > 0 && (
        <div className="sales-totals" role="status">
          <span>{filtered ? 'En lo filtrado' : 'En total'} (sin anuladas):</span>
          <span><strong>{formatSoles(totals.amount)}</strong> cobrado</span>
          <span><strong>{plural(totals.sales, 'venta', 'ventas')}</strong></span>
          <span><strong>{plural(totals.units, 'unidad', 'unidades')}</strong></span>
          {totals.byMethod.map(m => (
            <span key={m.method} className="sales-totals__method">{paymentMethodLabel(m.method)} {formatSoles(m.amount)}</span>
          ))}
        </div>
      )}

      {sales.length === 0 ? (
        <div className="sale-empty">
          {filtered
            ? 'Ninguna venta coincide con los filtros. Cambia o limpia los filtros para ver todas.'
            : modules.productSales.sell
              ? 'Todavía no hay ventas de productos. Registra la primera con «Nueva venta».'
              : 'Todavía no hay ventas de productos.'}
        </div>
      ) : (
        <div className="table-container">
          <table className="table sales-table">
            <thead>
              <tr>
                <th>Venta</th>
                <th>Fecha</th>
                <th>Cliente</th>
                <th>Productos</th>
                <th className="sale-num">Unidades</th>
                <th>Pago</th>
                <th>Vendedor</th>
                <th className="sale-num">Total</th>
              </tr>
            </thead>
            <tbody>
              {sales.map(s => (
                <tr key={s.id} className={`sales-row${s.voided ? ' is-voided' : ''}`} onClick={() => navigate(`/product-sales/${s.id}`)}>
                  <td>
                    <Link to={`/product-sales/${s.id}`} className="sales-row__link" onClick={(e) => e.stopPropagation()}>{s.number}</Link>
                    {s.voided && <span className="badge badge-error sales-row__badge">Anulada</span>}
                  </td>
                  <td className="sales-row__date">{formatDateTime(s.createdAt, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{customerLabel(s) ?? <span className="sale-muted">Sin cliente</span>}</td>
                  <td className="sales-row__products">{s.productNames.join(', ')}</td>
                  <td className="sale-num">{s.unitCount}</td>
                  <td>{s.methods.map(paymentMethodLabel).join(', ')}</td>
                  <td>{s.seller.firstName} {s.seller.lastName}</td>
                  <td className="sale-num sales-row__total">{formatSoles(s.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} itemLabel="ventas" />
      )}
    </PageListLayout>
  );
}
