import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Select } from '../Select';
import { Pagination } from '../Pagination';
import { formatDateTime } from '../../utils/dateUtils';
import {
  apiErrorMessage,
  inventoryService,
  REASON_LABELS,
  type GlobalMovement,
  type InventoryPerson,
  type MovementFilters,
  type MovementReason,
  type MovementType,
  type Paginated,
  type Product,
} from '../../services/inventory.service';
import { ReportDownloadButton } from './ReportDownloadButton';
import { ReportProductSearch } from './ReportProductSearch';
import { movementLink, productLabel } from './ReportRules';

const PAGE_SIZE = 20;
// Los motivos antiguos (venta, uso interno, merma, inventario inicial) siguen
// en el historial: también se pueden filtrar.
const REASON_OPTIONS = (Object.keys(REASON_LABELS) as MovementReason[]).map(value => ({ value, label: REASON_LABELS[value] }));
const TYPE_OPTIONS = [{ value: 'in', label: 'Entradas' }, { value: 'out', label: 'Salidas' }];

interface Props {
  from: string;
  to: string;
  products: Product[];
}

/** Todo lo que entró y salió del inventario en el periodo, con filtros y descarga a Excel. */
export function ReportMovements({ from, to, products }: Props) {
  const [productId, setProductId] = useState('');
  const [reason, setReason] = useState<MovementReason | ''>('');
  const [createdById, setCreatedById] = useState('');
  const [type, setType] = useState<MovementType | ''>('');
  const [pageState, setPageState] = useState<{ key: string; page: number } | null>(null);
  const [people, setPeople] = useState<InventoryPerson[]>([]);
  const [result, setResult] = useState<{ key: string; data?: Paginated<GlobalMovement>; error?: string } | null>(null);

  // Las personas son sólo para el filtro: si fallan, la lista se ve igual.
  useEffect(() => {
    inventoryService.getInventoryPeople().then(setPeople).catch(() => undefined);
  }, []);

  const filters = useMemo<Omit<MovementFilters, 'page' | 'limit'>>(
    () => ({ from, to, productId: productId || undefined, reason: reason || undefined, createdById: createdById || undefined, type: type || undefined }),
    [from, to, productId, reason, createdById, type],
  );

  // Cambiar un filtro o el periodo vuelve a la primera página: la página
  // elegida vale sólo para los filtros con que se eligió.
  const filtersKey = JSON.stringify(filters);
  const page = pageState?.key === filtersKey ? pageState.page : 1;
  const setPage = (n: number) => setPageState({ key: filtersKey, page: n });
  const requestKey = `${filtersKey}|${page}`;

  useEffect(() => {
    let cancelled = false;
    inventoryService.getAllMovements({ ...filters, page, limit: PAGE_SIZE })
      .then(res => { if (!cancelled) setResult({ key: requestKey, data: res }); })
      .catch(err => { if (!cancelled) setResult({ key: requestKey, error: apiErrorMessage(err, 'No se pudieron cargar los movimientos') }); });
    return () => { cancelled = true; };
  }, [filters, page, requestKey]);

  // Mientras llega la página nueva se sigue viendo la anterior (atenuada).
  const loading = result?.key !== requestKey;
  const error = !loading ? result?.error ?? null : null;
  const rows = result?.data?.data ?? [];
  const total = result?.data?.total ?? 0;
  const totalPages = Math.max(1, result?.data?.totalPages ?? 1);

  const personOptions = people.map(p => ({ value: p.id, label: `${p.firstName} ${p.lastName}` }));
  const hasFilters = Boolean(productId || reason || createdById || type);

  return (
    <div className="report-movements">
      <div className="report-movements__filters">
        <ReportProductSearch products={products} value={productId} onChange={setProductId} label="Producto" labelClassName="input-label" allowAll />
        <div className="report-field">
          <Select label="Motivo" value={reason} onChange={(e) => setReason(e.target.value as MovementReason | '')} options={REASON_OPTIONS} placeholder="Todos los motivos" />
        </div>
        <div className="report-field">
          <Select label="Tipo" value={type} onChange={(e) => setType(e.target.value as MovementType | '')} options={TYPE_OPTIONS} placeholder="Entradas y salidas" />
        </div>
        {personOptions.length > 0 && (
          <div className="report-field">
            <Select label="Persona" value={createdById} onChange={(e) => setCreatedById(e.target.value)} options={personOptions} placeholder="Todas las personas" />
          </div>
        )}
      </div>

      <div className="report-toolbar">
        <span className="report-hint" aria-live="polite">
          {loading ? 'Cargando…' : `${total} ${total === 1 ? 'movimiento' : 'movimientos'}`}
          {hasFilters && !loading && (
            <>
              {' · '}
              <button
                type="button" className="report-link-btn"
                onClick={() => { setProductId(''); setReason(''); setCreatedById(''); setType(''); }}
              >
                Quitar filtros
              </button>
            </>
          )}
        </span>
        <ReportDownloadButton
          label="Descargar Excel" disabled={total === 0}
          download={() => inventoryService.downloadMovementsExcel(filters)}
        />
      </div>

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {!error && !loading && rows.length === 0 ? (
        <div className="inventory-empty">No hay movimientos con esos filtros en el periodo.</div>
      ) : (
        <ol className="report-cards report-movement-list" aria-busy={loading}>
          {rows.map(m => {
            const link = movementLink(m);
            const isIn = m.type === 'in';
            return (
              <li key={m.id} className="report-card report-movement">
                <div className="report-card__text">
                  <Link to={`/inventory/${m.product.id}`} className="report-card__name">{productLabel(m.product)}</Link>
                  <span className="report-card__meta">
                    {REASON_LABELS[m.reason]} · {formatDateTime(m.createdAt, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    {' · '}{m.createdBy.firstName} {m.createdBy.lastName}
                  </span>
                  {(link || m.note) && (
                    <span className="report-card__meta">
                      {link && <Link to={link.to}>{link.label}</Link>}
                      {link && m.note && ' · '}
                      {m.note}
                    </span>
                  )}
                </div>
                <div className="report-movement__qty">
                  <strong className={isIn ? 'is-in' : 'is-out'}>{isIn ? '+' : '−'}{m.quantity}</strong>
                  <span>queda {m.stockAfter}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} itemLabel="movimientos" />
      )}
    </div>
  );
}
