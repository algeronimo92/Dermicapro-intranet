import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Ban, Banknote, Eye, EyeOff, HandCoins, Search } from 'lucide-react';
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
import { soles } from '../../utils/conclusionSummary';
import { formatDateTime } from '../../utils/dateUtils';
import { paymentMethodLabel } from '../../utils/paymentMethods';

/**
 * Dinero devuelto a pacientes contra su saldo a favor, de toda la clínica.
 * No son pagos (no entran a la caja: salen), por eso van en su propia lista.
 * Los filtros y los totales los resuelve el servidor sobre todo el historial.
 */

const EMPTY: WithdrawalList = {
  data: [],
  pagination: { page: 1, limit: 15, total: 0, totalPages: 1 },
  totals: { activeCount: 0, activeAmount: 0, voidedCount: 0 },
};

const cell: React.CSSProperties = { padding: '10px var(--spacing-md)', verticalAlign: 'top' };
const head: React.CSSProperties = {
  padding: '10px var(--spacing-md)', textAlign: 'left', fontSize: 'var(--font-size-xs)',
  fontWeight: 'var(--font-weight-bold)', color: 'var(--color-text-tertiary)', textTransform: 'uppercase',
  letterSpacing: '0.06em', whiteSpace: 'nowrap',
};
const card: React.CSSProperties = {
  background: 'var(--color-bg-primary)', border: '1px solid var(--color-border-secondary)',
  borderRadius: 'var(--radius-xl)', boxShadow: 'var(--shadow-sm)',
};
const label: React.CSSProperties = {
  fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-tertiary)',
  textTransform: 'uppercase', letterSpacing: '0.05em',
};

const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`.trim();

type Period = Pick<WithdrawalListFilters, 'period' | 'dateFrom' | 'dateTo'>;
const NO_PERIOD: Period = {};

export function WithdrawalsPanel({ period = NO_PERIOD }: { period?: Period }) {
  const [list, setList] = useState<WithdrawalList>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(15);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [method, setMethod] = useState<WithdrawalMethod | ''>('');
  const [showVoided, setShowVoided] = useState(false);
  const [voiding, setVoiding] = useState<WithdrawalListItem | null>(null);

  // Sólo cuenta la respuesta de la última petición: una anterior que llegue tarde no pisa los filtros actuales.
  const latestRequest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      const result = await balanceWithdrawalsService.list({
        page, limit,
        ...period,
        method: method || undefined,
        search: appliedSearch || undefined,
        includeVoided: showVoided || undefined,
      });
      if (request !== latestRequest.current) return;
      setList(result);
      // El servidor responde con la última página si la pedida ya no existe.
      if (result.pagination.page !== page) setPage(result.pagination.page);
    } catch (err) {
      if (request !== latestRequest.current) return;
      setError(apiErrorMessage(err, 'No se pudieron cargar los retiros de saldo.'));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [page, limit, period, method, appliedSearch, showVoided]);

  useEffect(() => { load(); }, [load]);

  const applySearch = () => { setPage(1); setAppliedSearch(search.trim()); };
  const { data, pagination, totals } = list;
  const hasPeriod = !!(period.period || period.dateFrom || period.dateTo);
  const hasFilters = !!appliedSearch || !!method || showVoided;

  return (
    <div data-testid="withdrawals-panel" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-xl)' }}>

      {/* Totales de todo lo filtrado (no sólo de la página) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 'var(--spacing-md)' }}>
        {[
          { icon: <Banknote size={20} strokeWidth={1.75} color="var(--color-error)" />, title: 'Dinero devuelto', value: soles(totals.activeAmount), sub: 'no incluye retiros anulados', testId: 'withdrawals-total' },
          { icon: <HandCoins size={20} strokeWidth={1.75} color="var(--color-primary-text)" />, title: 'Retiros', value: String(totals.activeCount), sub: hasFilters ? 'con los filtros aplicados' : hasPeriod ? 'en el periodo elegido' : 'en todo el historial' },
          { icon: <Ban size={20} strokeWidth={1.75} color="var(--color-text-tertiary)" />, title: 'Anulados', value: String(totals.voidedCount), sub: showVoided ? 'visibles en la lista' : 'ocultos' },
        ].map(({ icon, title, value, sub, testId }) => (
          <div key={title} style={{ ...card, padding: 'var(--spacing-lg)', display: 'flex', alignItems: 'center', gap: 'var(--spacing-md)' }}>
            <div style={{ width: 44, height: 44, borderRadius: 'var(--radius-lg)', background: 'var(--color-bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{icon}</div>
            <div style={{ minWidth: 0 }}>
              <p style={{ ...label, margin: 0 }}>{title}</p>
              <p data-testid={testId} style={{ margin: '2px 0 0', fontSize: 'var(--font-size-xl)', fontWeight: 'var(--font-weight-bold)', color: 'var(--color-text-primary)', lineHeight: 1.2 }}>{value}</p>
              <p style={{ margin: '2px 0 0', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>{sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Filtros */}
      <div style={{ ...card, padding: 'var(--spacing-lg)', display: 'flex', gap: 'var(--spacing-md)', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="withdrawals-search" style={label}>Paciente</label>
          <input
            id="withdrawals-search"
            type="search"
            className="form-input"
            placeholder="Nombre, apellido o DNI"
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') applySearch(); }}
          />
        </div>
        <div style={{ flex: '0 1 200px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={label}>Entregado por</span>
          <Select
            aria-label="Método de entrega"
            value={method}
            onChange={e => { setMethod(e.target.value as WithdrawalMethod | ''); setPage(1); }}
            options={[{ value: '', label: 'Todos' }, ...WITHDRAWAL_METHODS.map(m => ({ value: m, label: paymentMethodLabel(m) }))]}
          />
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => { setShowVoided(v => !v); setPage(1); }}
          aria-pressed={showVoided} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {showVoided ? <Eye size={14} strokeWidth={2.5} /> : <EyeOff size={14} strokeWidth={2.5} />}
          {showVoided ? 'Mostrando anulados' : 'Ver anulados'}
        </button>
        <button type="button" className="btn btn-primary" onClick={applySearch} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Search size={14} strokeWidth={2.5} />
          Buscar
        </button>
      </div>

      {/* Tabla */}
      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ padding: 'var(--spacing-md) var(--spacing-lg)', borderBottom: '1px solid var(--color-border-secondary)', background: 'var(--color-bg-secondary)', fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-secondary)' }}>
          {loading ? 'Cargando…' : `${pagination.total} retiro${pagination.total !== 1 ? 's' : ''}`}
        </div>

        {error && (
          <div role="alert" style={{ margin: 'var(--spacing-lg)', padding: 'var(--spacing-md)', borderRadius: 'var(--radius-lg)', background: 'var(--color-error-alpha-10)', border: '1px solid var(--color-error)', color: 'var(--color-error)', fontSize: 'var(--font-size-sm)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} strokeWidth={2} />{error}
          </div>
        )}

        {loading && data.length === 0 && <TableSkeleton rows={6} columns={7} />}

        {!loading && !error && data.length === 0 && (
          <p style={{ padding: 'var(--spacing-3xl)', margin: 0, textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
            {hasFilters ? 'Ningún retiro cumple esos filtros.' : hasPeriod ? 'No se devolvió dinero en este periodo.' : 'Todavía no se ha devuelto dinero a ningún paciente.'}
          </p>
        )}

        {data.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--font-size-sm)' }}>
              <thead>
                <tr style={{ background: 'var(--color-bg-secondary)', borderBottom: '2px solid var(--color-border-secondary)' }}>
                  {['Fecha', 'Paciente', 'Monto', 'Entregado por', 'A quién y referencia', 'Registró', 'Estado', ''].map((title, index) => (
                    <th key={index} className={title === 'Paciente' ? 'sticky-col' : undefined} style={head}>{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.map(withdrawal => {
                  const muted = withdrawal.voided ? { color: 'var(--color-text-disabled)', textDecoration: 'line-through' } : {};
                  return (
                    <tr key={withdrawal.id} data-testid="withdrawal-row" style={{ borderBottom: '1px solid var(--color-border-secondary)' }}>
                      <td style={{ ...cell, whiteSpace: 'nowrap', color: 'var(--color-text-secondary)' }}>{formatDateTime(withdrawal.createdAt)}</td>
                      <td className="sticky-col" style={cell}>
                        <Link to={`/patients/${withdrawal.patient.id}/payment-orders`} style={{ fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-primary)' }}>
                          {fullName(withdrawal.patient)}
                        </Link>
                        {withdrawal.patient.dni && <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>DNI {withdrawal.patient.dni}</div>}
                      </td>
                      <td style={{ ...cell, whiteSpace: 'nowrap', fontWeight: 'var(--font-weight-bold)', color: 'var(--color-error)', ...muted }}>
                        −{soles(withdrawal.amount)}
                        <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-normal)', color: 'var(--color-text-tertiary)', textDecoration: 'none' }}>
                          saldo que quedó: {soles(withdrawal.balanceAfter)}
                        </div>
                      </td>
                      <td style={{ ...cell, whiteSpace: 'nowrap' }}>{paymentMethodLabel(withdrawal.method)}</td>
                      <td style={{ ...cell, minWidth: 200, maxWidth: 340, color: 'var(--color-text-secondary)' }}>{withdrawal.note}</td>
                      <td style={{ ...cell, whiteSpace: 'nowrap' }}>{fullName(withdrawal.createdBy)}</td>
                      <td style={{ ...cell, minWidth: 140 }}>
                        {withdrawal.voided ? (
                          <>
                            <span style={{ color: 'var(--color-error)', fontWeight: 'var(--font-weight-semibold)' }}>Anulado</span>
                            <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
                              {withdrawal.voidedAt && formatDateTime(withdrawal.voidedAt)}
                              {withdrawal.voidedBy && ` · ${fullName(withdrawal.voidedBy)}`}
                              {withdrawal.voidReason && <div>Motivo: {withdrawal.voidReason}</div>}
                            </div>
                          </>
                        ) : (
                          <span style={{ color: 'var(--color-success-dark)', fontWeight: 'var(--font-weight-semibold)' }}>Vigente</span>
                        )}
                      </td>
                      <td style={{ ...cell, whiteSpace: 'nowrap' }}>
                        {!withdrawal.voided && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setVoiding(withdrawal)}
                            aria-label={`Anular el retiro de ${soles(withdrawal.amount)} de ${fullName(withdrawal.patient)}`}>
                            Anular
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {data.length > 0 && (
          <Pagination
            className="pager--in-card"
            currentPage={pagination.page}
            totalPages={pagination.totalPages}
            onPageChange={setPage}
            totalItems={pagination.total}
            pageSize={limit}
            onPageSizeChange={(size) => { setLimit(size); setPage(1); }}
            pageSizeOptions={[15, 30, 50, 100]}
            itemLabel="retiros"
          />
        )}
      </div>

      {voiding && (
        <VoidWithdrawalModal
          withdrawalId={voiding.id}
          amount={voiding.amount}
          onClose={() => setVoiding(null)}
          onVoided={() => { setVoiding(null); load(); }}
        />
      )}
    </div>
  );
}
