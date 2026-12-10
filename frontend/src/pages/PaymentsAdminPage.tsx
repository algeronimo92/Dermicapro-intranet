import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Ban, CalendarRange, Receipt, RefreshCw, Search, X } from 'lucide-react';
import { paymentsService, type PaymentList, type PaymentPeriod } from '../services/payments.service';
import type { Payment } from '../types';
import { DatePicker } from '../components/DatePicker';
import { Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { TableSkeleton } from '../components/ui/Skeleton';
import { AppointmentSalesCard } from '../components/payments/AppointmentSalesCard';
import { PaymentsSummary } from '../components/payments/PaymentsSummary';
import { WithdrawalsPanel } from '../components/payments/WithdrawalsPanel';
import { VoidPaymentModal } from '../components/VoidPaymentModal';
import { apiErrorMessage } from '../utils/apiError';
import { formatDate, getLocalDateString, parseLocalDate } from '../utils/dateUtils';
import { plural } from '../utils/debtTexts';
import { isDateKey } from '../utils/leadTexts';
import { formatSoles } from '../utils/money';
import { PAYMENT_METHOD_LABELS, paymentMethodLabel } from '../utils/paymentMethods';
import { PAYMENT_TYPE_LABELS, PERIOD_OPTIONS, paymentConcept, rangeText, type PeriodChoice } from '../utils/paymentsTexts';
import '../styles/payments-page.css';

const PRESETS: readonly string[] = ['today', 'week', 'month', '3months'];
const PAGE_SIZES = [15, 30, 50, 100];
const TABS = [['payments', 'Cobros'], ['withdrawals', 'Dinero devuelto']] as const;
type TabKey = typeof TABS[number][0];
const SEARCH_DELAY_MS = 350;

const EMPTY: PaymentList = {
  data: [],
  pagination: { page: 1, limit: PAGE_SIZES[0], total: 0, totalPages: 1 },
  totals: {
    collected: 0, collectedCount: 0, paidWithBalance: 0, paidWithBalanceCount: 0, byMethod: [],
    period: { collected: 0, productSales: 0, withdrawn: 0, net: 0 },
  },
  range: { dateFrom: null, dateTo: null },
};

const fullName = (person?: { firstName?: string; lastName?: string } | null) =>
  `${person?.firstName ?? ''} ${person?.lastName ?? ''}`.trim();

/**
 * Pagos de toda la clínica (sólo administración): cuánto dinero entró en un
 * periodo, la lista de pagos para revisarlos o anularlos, y el dinero devuelto.
 * Los filtros viven en la URL y los resuelve el servidor sobre todo el
 * historial; los totales también vienen del servidor.
 */
export function PaymentsAdminPage() {
  const [params, setParams] = useSearchParams();

  const tab = params.get('tab') === 'withdrawals' ? 'withdrawals' : 'payments';
  const from = isDateKey(params.get('from') ?? '') ? params.get('from')! : '';
  const to = isDateKey(params.get('to') ?? '') ? params.get('to')! : '';
  const preset = PRESETS.includes(params.get('period') ?? '') ? (params.get('period') as PaymentPeriod) : null;
  const period: PeriodChoice = from && to ? 'custom' : preset ?? 'all';
  const method = params.get('method') ?? '';
  const type = params.get('type') ?? '';
  const query = params.get('q') ?? '';
  const showVoided = params.get('voided') === '1';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const limit = PAGE_SIZES.includes(Number(params.get('limit'))) ? Number(params.get('limit')) : PAGE_SIZES[0];

  const cabinOpen = params.get('cabin') === '1';

  /**
   * Cambia filtros en la URL; todo cambio que no sea de página vuelve a la primera.
   * Con `push`, el cambio queda en el historial (cambiar de pestaña): «atrás» regresa a él.
   */
  const update = useCallback((changes: Record<string, string | null>, push = false) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (!('page' in changes)) next.delete('page');
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      return next;
    }, { replace: !push });
  }, [setParams]);

  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ payments: null, withdrawals: null });
  const listHeaderRef = useRef<HTMLDivElement>(null);
  const openTab = (key: TabKey, changes: Record<string, string | null> = {}) => {
    update({ ...changes, tab: key === 'payments' ? null : key }, true);
    tabRefs.current[key]?.focus();
  };

  const [result, setResult] = useState<PaymentList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [voidTarget, setVoidTarget] = useState<Payment | null>(null);
  const reload = () => setAttempt((n) => n + 1);

  // La búsqueda se aplica sola al dejar de escribir. Si la dirección cambia por
  // otro lado (atrás, «Quitar filtros»), la caja toma lo que diga la dirección.
  const [search, setSearch] = useState(query);
  const [urlQuery, setUrlQuery] = useState(query);
  // Lo último que esta caja escribió en la dirección: ese cambio no debe pisar lo que se sigue tecleando.
  const [sentQuery, setSentQuery] = useState(query);
  if (urlQuery !== query) {
    setUrlQuery(query);
    if (query !== sentQuery) { setSearch(query); setSentQuery(query); }
  }
  useEffect(() => {
    const typed = search.trim();
    if (typed === query) return undefined;
    const timer = window.setTimeout(() => { setSentQuery(typed); update({ q: typed }); }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search, query, update]);

  // El periodo tal como se le pide al servidor; vale para las dos pestañas.
  const requestPeriod = useMemo(
    () => (period === 'custom' ? { dateFrom: from, dateTo: to } : period === 'all' ? {} : { period }),
    [period, from, to],
  );

  // Está cargando mientras lo último que llegó no sea lo que se pide ahora.
  const periodKey = JSON.stringify([period, from, to]);
  const filtersKey = JSON.stringify([page, limit, periodKey, method, type, query, showVoided]);
  const queryKey = JSON.stringify([filtersKey, attempt]);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  // De qué consulta es lo que hay en pantalla: completa (con el reintento), sus filtros y su periodo.
  const [resultKeys, setResultKeys] = useState<{ query: string; filters: string; period: string } | null>(null);
  const loading = tab === 'payments' && settledKey !== queryKey;
  // Se está cargando otra cosa (no un «Actualizar» de lo mismo): lo que se ve aún es de la consulta anterior.
  const otherQuery = loading && resultKeys?.filters !== filtersKey;

  useEffect(() => {
    if (tab !== 'payments') return undefined;
    // Sólo cuenta la respuesta de la última consulta: una lenta no pisa a una nueva.
    let cancelled = false;
    paymentsService.getPayments({
      page, limit,
      ...requestPeriod,
      paymentMethod: method || undefined,
      paymentType: type || undefined,
      search: query || undefined,
      includeVoided: showVoided || undefined,
    })
      .then((response) => {
        if (cancelled) return;
        setResult(response);
        setResultKeys({ query: queryKey, filters: filtersKey, period: periodKey });
        setError(null);
        // La página pedida ya no existe (se anuló un pago o cambió un filtro): a la última.
        if (response.data.length === 0 && response.pagination.total > 0 && page > response.pagination.totalPages) {
          update({ page: String(response.pagination.totalPages) });
        }
      })
      .catch((err) => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudieron cargar los pagos.')); })
      .finally(() => { if (!cancelled) setSettledKey(queryKey); });
    return () => { cancelled = true; };
    // queryKey resume todos los filtros (y el reintento).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, queryKey]);

  const loaded = result !== null;
  const list = result ?? EMPTY;
  // Si la consulta falló, lo que hay en pantalla es de otros filtros: no se muestra como si fuera de estos.
  const stale = !!error && resultKeys?.query !== queryKey;

  const choosePeriod = (choice: PeriodChoice) => {
    if (choice === 'custom') {
      // Parte de lo que se estaba viendo; si era todo, del primer día de este mes a hoy.
      const today = getLocalDateString();
      update({ period: null, from: list.range.dateFrom ?? `${today.slice(0, 8)}01`, to: list.range.dateTo ?? today });
    } else update({ period: choice === 'all' ? null : choice, from: null, to: null });
  };
  // Una fecha vacía o al revés no se aplica: se queda la anterior.
  const changeDate = (key: 'from' | 'to', value: string) => {
    const next = { from, to, [key]: value };
    if (isDateKey(next.from) && isDateKey(next.to) && next.from <= next.to) update({ [key]: value });
  };

  const { data: payments, pagination, totals, range } = list;
  const filtered = !!query || !!method || !!type;
  const hasFilters = filtered || showVoided;
  const rangeLabel = rangeText(range);
  // Las fechas que aplicó el servidor, mientras sean de este periodo. «Dinero devuelto» no las trae:
  // usa las de la última respuesta de Cobros si es del mismo periodo y, si no, el nombre del periodo.
  const periodLabel = period === 'all' ? rangeText({ dateFrom: null, dateTo: null })
    : resultKeys?.period === periodKey && !stale ? rangeLabel
      : loading ? 'Cargando…'
        : PERIOD_OPTIONS.find((option) => option.value === period)?.label ?? '';
  const balanceOnly = method === 'account_credit';
  const listCount = showVoided
    ? <><strong>{plural(pagination.total, 'pago', 'pagos')}</strong>, con anulados</>
    : totals.paidWithBalanceCount > 0 && !method
      ? <><strong>{plural(pagination.total, 'pago', 'pagos')}</strong> · {totals.paidWithBalanceCount} con saldo a favor ({totals.paidWithBalanceCount === 1 ? 'no es ingreso' : 'no son ingreso'})</>
      : <strong>{plural(pagination.total, 'pago', 'pagos')}</strong>;
  const seeBalancePayments = () => {
    update({ method: 'account_credit' });
    // La lista queda varias pantallas más abajo: se lleva la vista y el foco a su cabecera.
    listHeaderRef.current?.scrollIntoView({ block: 'start' });
    listHeaderRef.current?.focus({ preventScroll: true });
  };
  const onTabKey = (e: ReactKeyboardEvent, key: TabKey) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    openTab(key === 'payments' ? 'withdrawals' : 'payments');
  };
  const today = new Date();

  return (
    <div className="pay-page">
      <header className="page-header">
        <div className="page-header__text">
          <h1>Pagos</h1>
          <p className="page-header__subtitle">
            Cuánto dinero entró, los pagos registrados (para revisarlos o anularlos) y el dinero devuelto a pacientes.
          </p>
        </div>
        {tab === 'payments' && (
          <button type="button" className="btn btn-secondary pay-refresh" onClick={reload} disabled={loading} aria-label="Actualizar">
            <RefreshCw size={15} strokeWidth={2} aria-hidden="true" />
            <span>Actualizar</span>
          </button>
        )}
      </header>

      {/* ── Periodo: lo primero, porque manda sobre los totales y la lista ── */}
      <section className="pay-period" aria-label="Periodo">
        <div className="pay-period__choices" role="group" aria-label="Periodo">
          {PERIOD_OPTIONS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`pay-period__choice${period === value ? ' pay-period__choice--active' : ''}`}
              aria-pressed={period === value}
              data-testid={`payments-period-${value}`}
              onClick={() => choosePeriod(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <div className="pay-period__dates">
            <DatePicker label="Desde" value={from} onChange={(value) => changeDate('from', value)} maxDate={parseLocalDate(to)} clearable={false} />
            <DatePicker label="Hasta" value={to} onChange={(value) => changeDate('to', value)} minDate={parseLocalDate(from)} maxDate={today} clearable={false} />
          </div>
        ) : (
          <p className="pay-period__range" data-testid="payments-range">
            <CalendarRange size={15} strokeWidth={2} aria-hidden="true" />
            {periodLabel}
          </p>
        )}
      </section>

      <div role="tablist" aria-label="Qué ver" className="pay-tabs">
        {TABS.map(([key, title]) => (
          <button
            key={key}
            ref={(node) => { tabRefs.current[key] = node; }}
            type="button"
            role="tab"
            id={`pay-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`pay-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            data-testid={`payments-tab-${key}`}
            className={`pay-tab${tab === key ? ' pay-tab--active' : ''}`}
            onClick={() => { if (tab !== key) openTab(key); }}
            onKeyDown={(e) => onTabKey(e, key)}
          >
            {title}
          </button>
        ))}
      </div>

      {tab === 'withdrawals' && (
        <div role="tabpanel" id="pay-panel-withdrawals" aria-labelledby="pay-tab-withdrawals" className="pay-panel">
          <WithdrawalsPanel period={requestPeriod} />
        </div>
      )}

      {tab === 'payments' && (
        <div role="tabpanel" id="pay-panel-payments" aria-labelledby="pay-tab-payments" className="pay-panel">
          {!stale && <PaymentsSummary
            totals={totals}
            rangeLabel={rangeLabel}
            filtered={filtered}
            balanceOnly={balanceOnly}
            loading={loading}
            onSeeBalancePayments={seeBalancePayments}
            onSeeAllPayments={() => update({ method: null })}
            onSeeWithdrawals={() => openTab('withdrawals', { q: null, method: null, type: null, voided: null })}
          />}
          {!stale && list.appointmentSales && (
            <AppointmentSalesCard
              sales={list.appointmentSales}
              rangeLabel={rangeLabel}
              loading={loading}
              eventsOpen={cabinOpen}
              onToggleEvents={(open) => update({ cabin: open ? '1' : null, page: page > 1 ? String(page) : null })}
            />
          )}

          {/* ── Lista ── */}
          <section className="pay-card pay-list" aria-label="Pagos">
            <div className="pay-filters">
              <label className="pay-search">
                <Search size={16} strokeWidth={2} aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar paciente por nombre o DNI"
                  aria-label="Buscar paciente por nombre o DNI"
                />
              </label>
              <Select
                aria-label="Método de pago"
                value={method}
                onChange={(e) => update({ method: e.target.value })}
                options={[{ value: '', label: 'Todos los métodos' }, ...Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => ({ value, label }))]}
              />
              <Select
                aria-label="Tipo de pago"
                value={type}
                onChange={(e) => update({ type: e.target.value })}
                options={[{ value: '', label: 'Todos los tipos' }, ...Object.entries(PAYMENT_TYPE_LABELS).map(([value, label]) => ({ value, label }))]}
              />
              <label className="pay-check">
                <input type="checkbox" checked={showVoided} onChange={(e) => update({ voided: e.target.checked ? '1' : null })} />
                Mostrar anulados
              </label>
            </div>

            <div className="pay-list__header" ref={listHeaderRef} tabIndex={-1}>
              <span aria-live="polite">
                {error ? 'No se pudo cargar la lista'
                  : !loaded || otherQuery ? 'Cargando…'
                    : <>{listCount} · {rangeLabel.toLowerCase()}</>}
              </span>
              {hasFilters && (
                <button type="button" className="pay-clear" onClick={() => { setSearch(''); update({ q: null, method: null, type: null, voided: null }); }}>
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

            {!loaded && !error && <TableSkeleton rows={8} columns={7} />}

            {loaded && !error && payments.length === 0 && (
              <div className="pay-empty">
                <Receipt size={28} strokeWidth={1.5} aria-hidden="true" />
                <p>{hasFilters ? 'Ningún pago cumple esos filtros en este periodo.' : 'No hay pagos registrados en este periodo.'}</p>
                {period !== 'all' && <button type="button" className="pay-link" onClick={() => choosePeriod('all')}>Ver todo el historial</button>}
              </div>
            )}

            {payments.length > 0 && !stale && (
              <div className={`pay-table-wrap${loading ? ' pay-table-wrap--loading' : ''}`}>
                <table className="pay-table">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th className="sticky-col">Paciente</th>
                      <th className="pay-table__num">Monto</th>
                      <th>Método</th>
                      <th>Concepto</th>
                      <th>Registró</th>
                      <th><span className="pay-sr">Estado y acciones</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((payment) => (
                      <PaymentRow key={payment.id} payment={payment} onVoid={() => setVoidTarget(payment)} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {payments.length > 0 && !stale && (
              <Pagination
                className="pager--in-card"
                currentPage={pagination.page}
                totalPages={pagination.totalPages}
                onPageChange={(next) => update({ page: next > 1 ? String(next) : null })}
                totalItems={pagination.total}
                pageSize={limit}
                onPageSizeChange={(size) => update({ limit: size === PAGE_SIZES[0] ? null : String(size) })}
                pageSizeOptions={PAGE_SIZES}
                itemLabel="pagos"
              />
            )}
          </section>
        </div>
      )}

      {voidTarget && (
        <VoidPaymentModal
          payment={voidTarget}
          patientName={fullName(voidTarget.patient) || undefined}
          onClose={() => setVoidTarget(null)}
          onVoided={() => { setVoidTarget(null); reload(); }}
        />
      )}
    </div>
  );
}

/**
 * A dónde lleva hacer clic en un pago: su orden de pago; si no tiene (reservas,
 * saldo a favor, otros), la cita asociada; y si tampoco, las órdenes de pago
 * del paciente.
 */
function paymentDestination(p: Pick<Payment, 'paymentOrderId' | 'appointmentId' | 'patientId'>): { to: string; label: string } | null {
  if (p.paymentOrderId) return { to: `/payment-orders/${p.paymentOrderId}`, label: 'Ver orden de pago' };
  if (p.appointmentId) return { to: `/appointments/${p.appointmentId}`, label: 'Ver cita' };
  if (p.patientId) return { to: `/patients/${p.patientId}/payment-orders`, label: 'Ver órdenes de pago del paciente' };
  return null;
}

function PaymentRow({ payment: p, onVoid }: { payment: Payment; onVoid: () => void }) {
  const navigate = useNavigate();
  const destination = paymentDestination(p);
  const open = (e: ReactMouseEvent | ReactKeyboardEvent) => {
    if (!destination) return;
    // Ctrl/Cmd o clic central: en otra pestaña, como un enlace normal.
    if ('button' in e && (e.ctrlKey || e.metaKey || e.button === 1)) {
      window.open(destination.to, '_blank', 'noopener');
      return;
    }
    navigate(destination.to);
  };
  const voided = !!p.voidedAt;
  // Pagado con saldo a favor: mueve la deuda, pero no es dinero que entra.
  const withBalance = p.paymentMethod === 'account_credit';
  const patientName = fullName(p.patient) || '—';
  const classes = ['pay-row', destination && 'pay-row--link', voided && 'pay-row--voided', withBalance && 'pay-row--balance'].filter(Boolean).join(' ');

  return (
    <tr
      className={classes}
      data-testid="payment-row"
      onClick={open}
      onAuxClick={(e) => { if (e.button === 1) open(e); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(e); }}
      tabIndex={destination ? 0 : undefined}
      title={destination?.label}
    >
      <td className="pay-cell--date">{formatDate(p.paymentDate, { day: '2-digit', month: 'short', year: 'numeric' })}</td>
      <td className="sticky-col">
        <span className="pay-row__name">{patientName}</span>
        {p.patient?.dni && <span className="pay-row__sub">DNI {p.patient.dni}</span>}
      </td>
      <td className="pay-table__num">
        <span className="pay-row__amount">{formatSoles(p.amountPaid)}</span>
        {withBalance && !voided && <span className="pay-row__sub">no es ingreso</span>}
      </td>
      <td className="pay-cell--method">
        <span className={`pay-badge${withBalance ? ' pay-badge--balance' : ''}`}>{paymentMethodLabel(p.paymentMethod)}</span>
      </td>
      <td className="pay-cell--concept">
        <span className="pay-row__concept">{paymentConcept(p)}</span>
        {p.paymentOrderId && <span className="pay-row__sub pay-row__order">#{p.paymentOrderId.slice(-8).toUpperCase()}</span>}
      </td>
      <td className="pay-cell--by"><span className="pay-row__by-label">Registró: </span>{fullName(p.createdBy) || '—'}</td>
      <td className="pay-cell--action">
        {voided ? (
          <span className="pay-voided" title={p.voidReason ?? undefined}>
            <span className="pay-badge pay-badge--void">Anulado</span>
            {p.voidReason && <span className="pay-row__sub pay-voided__reason">{p.voidReason}</span>}
          </span>
        ) : (
          <button
            type="button"
            className="pay-void-btn"
            onClick={(e) => { e.stopPropagation(); onVoid(); }}
            onAuxClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            aria-label={`Anular pago de ${patientName} por ${formatSoles(p.amountPaid)}`}
          >
            <Ban size={13} strokeWidth={2.25} aria-hidden="true" />
            Anular
          </button>
        )}
      </td>
    </tr>
  );
}
