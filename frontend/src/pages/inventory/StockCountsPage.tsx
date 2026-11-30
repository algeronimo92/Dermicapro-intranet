import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { Button } from '../../components/Button';
import { DatePicker } from '../../components/DatePicker';
import { Modal } from '../../components/Modal';
import { Pagination } from '../../components/Pagination';
import { Select } from '../../components/Select';
import { PageListLayout } from '../../components/templates';
import { daysAgoText, lastCountText } from '../../components/inventory/CountRules';
import { formatDateTime, formatTime } from '../../utils/dateUtils';
import {
  apiErrorMessage,
  inventoryService,
  type InventoryPerson,
  type StockCountStatus,
  type StockCountSummary,
} from '../../services/inventory.service';
import '../../styles/inventory-counts.css';

const PAGE_SIZE = 20;
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;
/** «hoy 09:42», «ayer 18:10» o «27 nov, 18:10»: un borrador puede ser de otro día. */
const whenText = (value: string) => {
  const day = daysAgoText(value);
  return day === 'hoy' || day === 'ayer'
    ? `${day} a las ${formatTime(value)}`
    : `el ${formatDateTime(value, { day: '2-digit', month: 'short' })} a las ${formatTime(value)}`;
};

/** Historial de conteos de inventario y sus diferencias. */
export function StockCountsPage() {
  const navigate = useNavigate();
  const { modules } = useAuth();
  const [counts, setCounts] = useState<StockCountSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<StockCountStatus | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [createdById, setCreatedById] = useState('');
  const [people, setPeople] = useState<InventoryPerson[] | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);

  // El aviso del día es un extra: si falla, la lista se muestra igual.
  useEffect(() => {
    let cancelled = false;
    inventoryService.getStockCountStatus()
      .then(s => { if (!cancelled) setStatus(s); })
      .catch(() => undefined);
    // Filtro por persona: si no se puede cargar la lista, simplemente no se muestra.
    inventoryService.getInventoryPeople()
      .then(list => { if (!cancelled) setPeople(list); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getStockCounts({ page, limit: PAGE_SIZE, from: from || undefined, to: to || undefined, createdById: createdById || undefined })
      .then(res => {
        if (cancelled) return;
        setCounts(res.data);
        setTotal(res.total);
        setTotalPages(res.totalPages);
        setError(null);
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudieron cargar los conteos')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, from, to, createdById]);

  const others = status?.othersInProgress ?? [];
  const filtered = Boolean(from || to || createdById);
  // Avisar (no bloquear) antes de empezar otro conteo completo el mismo día.
  const startCount = () => {
    if (!status?.draft && (status?.doneToday || others.length > 0)) setConfirmNew(true);
    else navigate('/inventory/counts/new');
  };
  const setFilter = (apply: () => void) => { apply(); setPage(1); };

  return (
    <PageListLayout
      title="Conteos de inventario"
      actions={modules.inventory.count && (
        <Button variant="primary" onClick={startCount}>
          {status?.draft ? 'Continuar conteo' : '+ Nuevo conteo'}
        </Button>
      )}
      total={total}
      totalLabel={total === 1 ? 'conteo' : 'conteos'}
      isLoading={loading}
      error={error}
    >
      {/* El conteo es, por ahora, lo único que descuenta lo usado o vendido:
          las ventas a clientes todavía no se registran en el sistema. */}
      <p className="count-explainer">
        <strong>Al guardar un conteo, el stock de cada producto se actualiza a lo contado.</strong>{' '}
        Por ahora así se descuenta lo que se usó o se vendió, porque las ventas a clientes todavía no se registran en el sistema.
        Lo que llega se suma con una compra.
      </p>
      {status && (
        <div className={`count-today${status.doneToday ? ' is-done' : ''}`} role="status">
          <span className="count-today__state">
            {status.doneToday && status.last
              ? `Conteo de hoy: hecho por ${fullName(status.last.createdBy)} a las ${formatTime(status.last.createdAt)}`
              : 'Conteo de hoy: pendiente'}
          </span>
          {!status.doneToday && (
            <span className="count-today__draft">
              {lastCountText(status.last?.createdAt ?? null, status.last ? fullName(status.last.createdBy) : null)}
            </span>
          )}
          {others.map(o => (
            <span key={`${o.name}-${o.updatedAt}`} className="count-today__draft">
              {o.name} está contando: lleva {o.countedCount} producto(s), último avance a las {formatTime(o.updatedAt)}.
            </span>
          ))}
          {status.draft && (
            <span className="count-today__draft">
              Tienes un conteo en curso: {status.draft.countedCount} producto(s) contado(s), último avance {whenText(status.draft.updatedAt).replace(/\.$/, "")}.
            </span>
          )}
        </div>
      )}

      <div className="count-filters">
        <DatePicker label="Desde" value={from} onChange={(v) => setFilter(() => setFrom(v))} maxDate={new Date()} />
        <DatePicker label="Hasta" value={to} onChange={(v) => setFilter(() => setTo(v))} maxDate={new Date()} />
        {people && people.length > 0 && (
          <Select
            label="Registrado por"
            value={createdById}
            onChange={(e) => setFilter(() => setCreatedById(e.target.value))}
            options={[{ value: '', label: 'Todas las personas' }, ...people.map(p => ({ value: p.id, label: fullName(p) }))]}
          />
        )}
        {filtered && (
          <button type="button" className="link-btn count-filters__clear" onClick={() => setFilter(() => { setFrom(''); setTo(''); setCreatedById(''); })}>
            Quitar filtros
          </button>
        )}
      </div>

      {counts.length === 0 ? (
        <div className="inventory-empty">
          {filtered ? 'Ningún conteo coincide con los filtros.' : 'Todavía no hay conteos registrados.'}
        </div>
      ) : (
        <div className="table-container">
          <table className="table counts-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th style={{ textAlign: 'right' }}>Contados</th>
                <th style={{ textAlign: 'right' }}>Con diferencia</th>
                <th style={{ textAlign: 'right' }}>Faltante</th>
                <th>Registrado por</th>
              </tr>
            </thead>
            <tbody>
              {counts.map(c => (
                <tr key={c.id} className="is-clickable" onClick={() => navigate(`/inventory/counts/${c.id}`)}>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {formatDateTime(c.createdAt, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {c.note && <span className="bulk-table__meta">{c.note}</span>}
                    {c.unusualCount > 0 && (
                      <span className="count-badge count-badge--unusual">
                        {c.unusualCount === 1 ? '1 baja fuera de lo normal' : `${c.unusualCount} bajas fuera de lo normal`}
                      </span>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>{c.productCount}</td>
                  <td style={{ textAlign: 'right' }}>{c.differenceCount || <span className="text-secondary">Todo cuadra</span>}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {c.shortage > 0 ? <span className="count-diff is-shortage">−{c.shortage}</span> : <span className="text-secondary">—</span>}
                    {c.lossUnits > 0 && <span className="bulk-table__meta">{c.lossUnits} de baja con motivo</span>}
                  </td>
                  <td>{fullName(c.createdBy)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} itemLabel="conteos" />
      )}

      <Modal isOpen={confirmNew} onClose={() => setConfirmNew(false)} title="¿Contar de nuevo?" size="small">
        {status?.doneToday && status.last && (
          <p>Hoy ya contó {fullName(status.last.createdBy)} a las {formatTime(status.last.createdAt)}.</p>
        )}
        {others.map(o => (
          <p key={`${o.name}-${o.updatedAt}`}>
            {o.name} está contando ahora ({o.countedCount} producto(s), último avance a las {formatTime(o.updatedAt)}).
          </p>
        ))}
        <p>El conteo es de todo el inventario: si cuentan dos personas, el trabajo se hace dos veces.</p>
        <div className="modal-actions">
          <button type="button" className="action-btn secondary" onClick={() => setConfirmNew(false)}>Volver</button>
          <button type="button" className="action-btn primary" onClick={() => navigate('/inventory/counts/new')}>Contar igual</button>
        </div>
      </Modal>
    </PageListLayout>
  );
}
