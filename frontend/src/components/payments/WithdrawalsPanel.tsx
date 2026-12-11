import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Ban, HandCoins, Search, X } from 'lucide-react';
import {
  balanceWithdrawalsService,
  WITHDRAWAL_METHODS,
  WithdrawalList,
  WithdrawalListFilters,
  WithdrawalListItem,
  WithdrawalMethod,
} from '../../services/balanceWithdrawals.service';
import { Pagination } from '../Pagination';
import { Select } from '../Select';
import { TableSkeleton } from '../ui/Skeleton';
import { VoidWithdrawalModal } from '../VoidWithdrawalModal';
import { apiErrorMessage } from '../../utils/apiError';
import { formatDate, formatTime } from '../../utils/dateUtils';
import { plural } from '../../utils/debtTexts';
import { formatSoles } from '../../utils/money';
import { paymentMethodLabel } from '../../utils/paymentMethods';

/**
 * Dinero devuelto a pacientes contra su saldo a favor, de toda la clínica.
 * No son pagos (no entran a la caja: salen), por eso van en su propia lista.
 * Los filtros y los totales los resuelve el servidor sobre todo el historial.
 */

const PAGE_SIZES = [15, 30, 50, 100];
const SEARCH_DELAY_MS = 350;

const EMPTY: WithdrawalList = {
  data: [],
  pagination: { page: 1, limit: PAGE_SIZES[0], total: 0, totalPages: 1 },
  totals: { activeCount: 0, activeAmount: 0, voidedCount: 0 },
};

const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`.trim();
const shortDate = (iso: string) => formatDate(iso, { day: '2-digit', month: 'short', year: 'numeric' });

type Period = Pick<WithdrawalListFilters, 'period' | 'dateFrom' | 'dateTo'>;
const NO_PERIOD: Period = {};

export function WithdrawalsPanel({ period = NO_PERIOD }: { period?: Period }) {
  const [result, setResult] = useState<WithdrawalList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(PAGE_SIZES[0]);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [method, setMethod] = useState<WithdrawalMethod | ''>('');
  const [showVoided, setShowVoided] = useState(false);
  const [voiding, setVoiding] = useState<WithdrawalListItem | null>(null);
  const reload = () => setAttempt((n) => n + 1);

  const applySearch = (text: string) => { setPage(1); setAppliedSearch(text.trim()); };
  // La búsqueda se aplica sola al dejar de escribir (o al instante con Enter).
  useEffect(() => {
    const typed = search.trim();
    if (typed === appliedSearch) return undefined;
    const timer = window.setTimeout(() => applySearch(typed), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search, appliedSearch]);

  // Está cargando mientras lo último que llegó no sea lo que se pide ahora.
  const periodKey = JSON.stringify([period.period, period.dateFrom, period.dateTo]);
  const filtersKey = JSON.stringify([periodKey, method, appliedSearch, showVoided, page, limit]);
  const queryKey = JSON.stringify([filtersKey, attempt]);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  // Con qué filtros se cargó lo que hay en pantalla.
  const [resultKey, setResultKey] = useState<string | null>(null);
  const loading = settledKey !== queryKey;

  useEffect(() => {
    // Sólo cuenta la respuesta de la última consulta: una lenta no pisa a una nueva.
    let cancelled = false;
    balanceWithdrawalsService.list({
      page, limit,
      ...period,
      method: method || undefined,
      search: appliedSearch || undefined,
      includeVoided: showVoided || undefined,
    })
      .then((response) => {
        if (cancelled) return;
        setResult(response);
        setResultKey(filtersKey);
        setError(null);
        // El servidor responde con la última página si la pedida ya no existe.
        if (response.pagination.page !== page) setPage(response.pagination.page);
      })
      .catch((err) => {
        if (!cancelled) setError(apiErrorMessage(err, 'No se pudo cargar el dinero devuelto. Revise su conexión y vuelva a intentar.'));
      })
      .finally(() => { if (!cancelled) setSettledKey(queryKey); });
    return () => { cancelled = true; };
    // queryKey resume todos los filtros (y el reintento).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  const loaded = result !== null;
  // Si la consulta falló, lo que hay en pantalla es de otros filtros: no se muestra como si fuera de estos.
  const stale = !!error && resultKey !== filtersKey;
  const otherQuery = loading && resultKey !== filtersKey;
  const { data, pagination, totals } = result ?? EMPTY;
  const hasPeriod = !!(period.period || period.dateFrom || period.dateTo);
  const hasFilters = !!appliedSearch || !!method || showVoided;
  const scope = hasFilters ? 'con los filtros aplicados' : hasPeriod ? 'en el periodo elegido' : 'en todo el historial';

  return (
    <div data-testid="withdrawals-panel" className="pay-panel">

      {/* Totales de todo lo filtrado (no sólo de la página) */}
      {loaded && !stale && (
        <section className={`pay-card pay-wd-totals${loading ? ' pay-summary--loading' : ''}`} aria-label="Resumen del dinero devuelto" aria-busy={loading}>
          <dl className="pay-ledger__rows">
            <div className="pay-wd-totals__main">
              <dt>Dinero devuelto <span className="pay-row__sub">no incluye devoluciones anuladas</span></dt>
              <dd data-testid="withdrawals-total">{formatSoles(totals.activeAmount)}</dd>
            </div>
            <div>
              <dt>Devoluciones <span className="pay-row__sub">{scope}</span></dt>
              <dd>{totals.activeCount}</dd>
            </div>
            <div>
              <dt>Anuladas <span className="pay-row__sub">{showVoided ? 'visibles en la lista' : 'no se muestran'}</span></dt>
              <dd>{totals.voidedCount}</dd>
            </div>
          </dl>
        </section>
      )}

      <section className="pay-card pay-list" aria-label="Dinero devuelto">
        <div className="pay-filters">
          <label className="pay-search">
            <Search size={16} strokeWidth={2} aria-hidden="true" />
            <input
              id="withdrawals-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') applySearch(search); }}
              placeholder="Buscar paciente por nombre o DNI"
              aria-label="Buscar paciente por nombre o DNI"
            />
          </label>
          <Select
            aria-label="Cómo se entregó el dinero"
            value={method}
            onChange={(e) => { setMethod(e.target.value as WithdrawalMethod | ''); setPage(1); }}
            options={[{ value: '', label: 'Todos los métodos' }, ...WITHDRAWAL_METHODS.map((m) => ({ value: m, label: paymentMethodLabel(m) }))]}
          />
          <label className="pay-check">
            <input type="checkbox" checked={showVoided} onChange={(e) => { setShowVoided(e.target.checked); setPage(1); }} />
            Mostrar anulados
          </label>
        </div>

        <div className="pay-list__header">
          <span aria-live="polite">
            {error ? 'No se pudo cargar la lista'
              : !loaded || otherQuery ? 'Cargando…'
                : <strong>{plural(pagination.total, 'devolución', 'devoluciones')}{showVoided ? ', con anuladas' : ''}</strong>}
          </span>
          {hasFilters && (
            <button type="button" className="pay-clear" onClick={() => { setSearch(''); setAppliedSearch(''); setMethod(''); setShowVoided(false); setPage(1); }}>
              <X size={13} strokeWidth={2.5} aria-hidden="true" />
              Quitar filtros
            </button>
          )}
        </div>

        {error && (
          <div role="alert" className="pay-error">
            <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
            <span>{error}</span>
            <button type="button" className="btn btn-secondary" onClick={reload}>Reintentar</button>
          </div>
        )}

        {!loaded && !error && <TableSkeleton rows={6} columns={7} />}

        {loaded && !error && data.length === 0 && (
          <div className="pay-empty">
            <HandCoins size={28} strokeWidth={1.5} aria-hidden="true" />
            <p>
              {hasFilters ? 'Ninguna devolución cumple esos filtros.' : hasPeriod ? 'No se devolvió dinero en este periodo.' : 'Todavía no se ha devuelto dinero a ningún paciente.'}
            </p>
          </div>
        )}

        {data.length > 0 && !stale && (
          <div className={`pay-table-wrap${loading ? ' pay-table-wrap--loading' : ''}`}>
            <table className="pay-table pay-table--wd">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th className="sticky-col">Paciente</th>
                  <th className="pay-table__num">Monto</th>
                  <th>Entregado por</th>
                  <th>A quién y referencia</th>
                  <th>Registró</th>
                  <th><span className="pay-sr">Estado y acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {data.map((withdrawal) => {
                  const patientName = fullName(withdrawal.patient);
                  return (
                    <tr key={withdrawal.id} data-testid="withdrawal-row" className={`pay-row${withdrawal.voided ? ' pay-row--voided' : ''}`}>
                      <td className="pay-cell--date">
                        {shortDate(withdrawal.createdAt)}
                        <span className="pay-row__sub">{formatTime(withdrawal.createdAt)}</span>
                      </td>
                      <td className="sticky-col">
                        <span className="pay-row__name">
                          <Link to={`/patients/${withdrawal.patient.id}/payment-orders`}>{patientName}</Link>
                        </span>
                        {withdrawal.patient.dni && <span className="pay-row__sub pay-row__nowrap">DNI {withdrawal.patient.dni}</span>}
                      </td>
                      <td className="pay-table__num">
                        <span className={`pay-row__amount${withdrawal.voided ? '' : ' pay-wd-amount'}`}>− {formatSoles(withdrawal.amount)}</span>
                        <span className="pay-row__sub pay-row__nowrap">saldo que quedó: {formatSoles(withdrawal.balanceAfter)}</span>
                      </td>
                      <td className="pay-cell--method"><span className="pay-badge">{paymentMethodLabel(withdrawal.method)}</span></td>
                      <td className="pay-cell--concept pay-wd-note">{withdrawal.note}</td>
                      <td className="pay-cell--by"><span className="pay-row__by-label">Registró: </span>{fullName(withdrawal.createdBy)}</td>
                      <td className="pay-cell--action">
                        {withdrawal.voided ? (
                          <span className="pay-wd-voided">
                            <span className="pay-badge pay-badge--void">Anulado</span>
                            <span className="pay-row__sub">
                              {withdrawal.voidedAt && shortDate(withdrawal.voidedAt)}
                              {withdrawal.voidedBy && ` · ${fullName(withdrawal.voidedBy)}`}
                            </span>
                            {withdrawal.voidReason && <span className="pay-row__sub">Motivo: {withdrawal.voidReason}</span>}
                          </span>
                        ) : (
                          <span className="pay-wd-state">
                            <span className="pay-badge pay-badge--ok">Vigente</span>
                            <button
                              type="button"
                              className="pay-void-btn"
                              onClick={() => setVoiding(withdrawal)}
                              aria-label={`Anular la devolución de ${formatSoles(withdrawal.amount)} de ${patientName}`}
                            >
                              <Ban size={13} strokeWidth={2.25} aria-hidden="true" />
                              Anular
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {data.length > 0 && !stale && (
          <Pagination
            className="pager--in-card"
            currentPage={pagination.page}
            totalPages={pagination.totalPages}
            onPageChange={setPage}
            totalItems={pagination.total}
            pageSize={limit}
            onPageSizeChange={(size) => { setLimit(size); setPage(1); }}
            pageSizeOptions={PAGE_SIZES}
            itemLabel="devoluciones"
          />
        )}
      </section>

      {voiding && (
        <VoidWithdrawalModal
          withdrawalId={voiding.id}
          amount={voiding.amount}
          onClose={() => setVoiding(null)}
          onVoided={() => { setVoiding(null); reload(); }}
        />
      )}
    </div>
  );
}
