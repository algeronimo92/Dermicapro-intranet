import { Fragment, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, CalendarDays, ChevronDown, ChevronRight, Download, HandCoins, Search, Wallet } from 'lucide-react';
import {
  debtsService,
  type DebtAgeBucket,
  type DebtAppointmentStatus,
  type DebtItem,
  type DebtListResponse,
  type DebtSituation,
  type DebtSort,
  type PatientDebt,
} from '../services/debts.service';
import { Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { TableSkeleton } from '../components/ui/Skeleton';
import { apiErrorMessage } from '../utils/apiError';
import { formatDate, formatDateTime } from '../utils/dateUtils';
import '../styles/debts-page.css';

const SITUATION_LABELS: Record<DebtSituation, string> = {
  unpaid: 'Sin ningún pago',
  partial: 'Pagando por partes',
};

/** Cómo quedó una cita ya pasada, cuando no fue una atención normal. */
const PAST_STATUS_NOTES: Record<DebtAppointmentStatus, string> = {
  attended: 'atendida',
  reserved: 'sin marcar como atendida',
  in_progress: 'en atención',
  no_show: 'no asistió',
};

const SITUATION_OPTIONS = [
  { value: '', label: 'Todas las situaciones' },
  { value: 'unpaid', label: SITUATION_LABELS.unpaid },
  { value: 'partial', label: SITUATION_LABELS.partial },
];

const AGE_OPTIONS = [
  { value: '', label: 'Cualquier antigüedad' },
  { value: '0-30', label: 'Hasta 30 días' },
  { value: '31-60', label: '31 a 60 días' },
  { value: '61-90', label: '61 a 90 días' },
  { value: '90+', label: 'Más de 90 días' },
];

const SORT_OPTIONS = [
  { value: 'debt', label: 'Mayor deuda primero' },
  { value: 'oldest', label: 'Deuda más antigua primero' },
  { value: 'lastPayment', label: 'Más tiempo sin pagar primero' },
];

const SEARCH_DELAY_MS = 350;
const SHORT_DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };

const money = (amount: number) =>
  `S/ ${amount.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const daysText = (days: number) => (days === 0 ? 'hoy' : `hace ${plural(days, 'día', 'días')}`);

/** Días de calendario desde una fecha hasta hoy. */
function daysSince(iso: string): number {
  const then = new Date(iso);
  const today = new Date();
  const a = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const b = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

const percentPaid = (paid: number, total: number) =>
  total > 0 ? Math.min(100, Math.max(0, Math.round((paid / total) * 100))) : 0;

function SummaryCard({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'unpaid' | 'partial' }) {
  return (
    <div className={`debts-card${tone ? ` debts-card--${tone}` : ''}`}>
      <span className="debts-card__label">{label}</span>
      <span className="debts-card__value">{value}</span>
      {sub && <span className="debts-card__sub">{sub}</span>}
    </div>
  );
}

function DebtItemRow({ item }: { item: DebtItem }) {
  return (
    <li className="debts-item">
      <div className="debts-item__main">
        {item.treatments.length === 0 ? (
          <span className="debts-item__treatment">Orden de pago sin tratamientos</span>
        ) : item.treatments.map((t) => (
          <span key={t.serviceInstanceId} className="debts-item__treatment">
            {t.serviceName}
            <span className="debts-item__sessions">
              {' · '}{t.attendedSessions} de {plural(t.totalSessions, 'sesión hecha', 'sesiones hechas')}
              {t.concluded && ' · tratamiento concluido'}
            </span>
            {t.sessions.length > 0 && (
              <span className="debts-item__visits">
                {t.sessions.map((visit) => (
                  <Link
                    key={`${visit.appointmentId}-${visit.sessionNumber}`}
                    to={`/appointments/${visit.appointmentId}`}
                    className={`debts-visit debts-visit--${visit.status}`}
                  >
                    {visit.sessionNumber ? `Sesión ${visit.sessionNumber}` : 'Sesión'}: {formatDate(visit.date, SHORT_DAY)}
                    {' · '}{new Date(visit.date) > new Date() ? 'agendada' : PAST_STATUS_NOTES[visit.status]}
                  </Link>
                ))}
              </span>
            )}
          </span>
        ))}
        <span className="debts-item__meta">
          {item.kind === 'unbilled' ? (
            <>
              <span className="debts-tag debts-tag--unpaid">Sin orden de pago</span>
              {' '}vendido el {formatDate(item.since, SHORT_DAY)}
            </>
          ) : (
            <>
              <Link to={`/payment-orders/${item.id}`} className="debts-item__link">Orden de pago</Link>
              {' '}del {formatDate(item.since, SHORT_DAY)}
            </>
          )}
        </span>
      </div>
      <div className="debts-item__figures">
        <span className="debts-item__debt">debe {money(item.debt)}</span>
        <span className="debts-item__of">
          {item.paid > 0 ? `pagó ${money(item.paid)} de ${money(item.total)}` : `de ${money(item.total)}`}
        </span>
      </div>
    </li>
  );
}

function DebtorRow({ debtor, open, onToggle }: { debtor: PatientDebt; open: boolean; onToggle: () => void }) {
  const navigate = useNavigate();
  const { patient } = debtor;
  const name = `${patient.firstName} ${patient.lastName}`;
  const pct = percentPaid(debtor.paid, debtor.total);
  const detailId = `debt-detail-${patient.id}`;

  return (
    <Fragment>
      <tr className={`debts-row${open ? ' debts-row--open' : ''}`} onClick={onToggle}>
        <td>
          <div className="debts-row__patient">
            <button
              type="button"
              className="debts-row__toggle"
              aria-expanded={open}
              aria-controls={detailId}
              aria-label={`${open ? 'Ocultar' : 'Ver'} el detalle de la deuda de ${name}`}
              onClick={(e) => { e.stopPropagation(); onToggle(); }}
            >
              {open ? <ChevronDown size={16} strokeWidth={2} /> : <ChevronRight size={16} strokeWidth={2} />}
            </button>
            <div className="debts-row__who">
              <Link
                to={`/patients/${patient.id}`}
                className="debts-row__name"
                title="Ver la ficha del paciente"
                onClick={(e) => e.stopPropagation()}
              >
                {name}
              </Link>
              <span className="debts-row__meta">DNI {patient.dni}{patient.phone ? ` · ${patient.phone}` : ''}</span>
              <span className={`debts-tag debts-tag--${debtor.situation}`}>{SITUATION_LABELS[debtor.situation]}</span>
            </div>
          </div>
        </td>
        <td className="debts-row__debt" data-label="Debe">{money(debtor.debt)}</td>
        <td data-label="Pagado">
          <span className="debts-row__paid">{money(debtor.paid)} de {money(debtor.total)}</span>
          <span className="debts-bar" role="img" aria-label={`Pagado ${pct}%`}>
            <span className="debts-bar__fill" style={{ width: `${pct}%` }} />
          </span>
        </td>
        <td data-label="Sesiones">
          <span className="debts-row__sessions">{debtor.attendedSessions} de {debtor.totalSessions}</span>
          <span className="debts-row__meta">{debtor.attendedSessions === 1 ? 'hecha' : 'hechas'}</span>
        </td>
        <td data-label="Cita">
          {debtor.lastAppointment ? (
            <>
              <span>{formatDate(debtor.lastAppointment.scheduledDate, SHORT_DAY)}</span>
              <span className="debts-row__meta">
                {debtor.lastAppointment.status === 'attended'
                  ? daysText(daysSince(debtor.lastAppointment.scheduledDate))
                  : PAST_STATUS_NOTES[debtor.lastAppointment.status]}
              </span>
            </>
          ) : (
            <span className="debts-row__meta">Sin citas pasadas</span>
          )}
          {debtor.nextAppointment && (
            <span className="debts-row__meta">Próxima: {formatDate(debtor.nextAppointment.scheduledDate, SHORT_DAY)}</span>
          )}
        </td>
        <td data-label="Último pago">
          {debtor.lastPaymentAt ? (
            <>
              <span>{formatDate(debtor.lastPaymentAt, SHORT_DAY)}</span>
              <span className="debts-row__meta">{daysText(daysSince(debtor.lastPaymentAt))}</span>
            </>
          ) : (
            <span className="debts-row__meta">Sin pagos</span>
          )}
        </td>
        <td data-label="Debe desde">
          <span>{formatDate(debtor.oldestSince, SHORT_DAY)}</span>
          <span className="debts-row__meta">{daysText(debtor.daysOwing)}</span>
        </td>
      </tr>
      {open && (
        <tr className="debts-detail" id={detailId}>
          <td colSpan={7}>
            <ul className="debts-detail__items">
              {debtor.items.map((item) => <DebtItemRow key={`${item.kind}-${item.id}`} item={item} />)}
            </ul>
            <div className="debts-detail__footer">
              <div className="debts-detail__facts">
                <span>
                  <CalendarDays size={14} strokeWidth={1.75} aria-hidden="true" />
                  {debtor.nextAppointment ? (
                    <>
                      Próxima cita:{' '}
                      <Link to={`/appointments/${debtor.nextAppointment.id}`}>
                        {formatDateTime(debtor.nextAppointment.scheduledDate, { ...SHORT_DAY, hour: '2-digit', minute: '2-digit' })}
                      </Link>
                    </>
                  ) : 'Sin próxima cita'}
                </span>
                <span>
                  <Wallet size={14} strokeWidth={1.75} aria-hidden="true" />
                  Saldo a favor: {money(debtor.accountBalance)}
                </span>
                {debtor.soldBy.length > 0 && <span>Vendió: {debtor.soldBy.join(', ')}</span>}
              </div>
              <div className="debts-detail__actions">
                <Link to={`/patients/${patient.id}`} className="btn btn-secondary btn-sm">Ver paciente</Link>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => navigate(`/patients/${patient.id}/payment-orders`)}
                >
                  Ir a cobrar
                </button>
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/** Deudas pendientes: quién debe en toda la clínica. Sólo consulta; se cobra en las órdenes de pago del paciente. */
export function DebtsPage() {
  const [result, setResult] = useState<DebtListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [situation, setSituation] = useState<DebtSituation | ''>('');
  const [age, setAge] = useState<DebtAgeBucket | ''>('');
  const [sort, setSort] = useState<DebtSort>('debt');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [attempt, setAttempt] = useState(0);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());

  // La búsqueda se aplica al dejar de escribir.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchText.trim());
      setPage(1);
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  // Está cargando mientras lo último que llegó no sea lo que se pide ahora.
  const queryKey = JSON.stringify([search, situation, age, sort, page, limit, attempt]);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const loading = settledKey !== queryKey;

  useEffect(() => {
    // Sólo cuenta la respuesta de la última consulta: una lenta no pisa a una nueva.
    let cancelled = false;
    debtsService.list({ search, situation, age, sort, page, limit })
      .then((response) => {
        if (cancelled) return;
        setResult(response);
        setError(null);
        // La API devuelve la última página si se pidió una que ya no existe.
        if (response.page !== page) setPage(response.page);
        else setSettledKey(queryKey);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(apiErrorMessage(err, 'No se pudieron cargar las deudas pendientes'));
        setSettledKey(queryKey);
      });
    return () => { cancelled = true; };
  }, [search, situation, age, sort, page, limit, queryKey]);

  const retry = () => setAttempt((n) => n + 1);

  const download = async () => {
    setDownloading(true);
    setError(null);
    try {
      await debtsService.downloadExcel({ search, situation, age, sort });
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo descargar la lista'));
    } finally {
      setDownloading(false);
    }
  };

  const toggle = (patientId: string) => {
    setOpenIds((current) => {
      const next = new Set(current);
      if (next.has(patientId)) next.delete(patientId);
      else next.add(patientId);
      return next;
    });
  };

  const clearFilters = () => {
    setSearchText('');
    setSearch('');
    setSituation('');
    setAge('');
    setPage(1);
  };

  const summary = result?.summary;
  const hasFilters = Boolean(search || situation || age);
  const debtors = result?.data ?? [];
  const nobodyOwes = summary !== undefined && summary.patients === 0;

  return (
    <div className="page-container debts-page">
      <div className="page-header page-header--detail">
        <div className="page-header__text">
          <h1>Deudas pendientes</h1>
          <p className="page-header__subtitle">
            Pacientes que todavía deben: los que no han pagado su tratamiento y los que lo están pagando por partes.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={download}
          disabled={downloading || !result || result.total === 0}
        >
          <Download size={16} strokeWidth={2} aria-hidden="true" />
          {downloading ? 'Descargando…' : 'Descargar Excel'}
        </button>
      </div>

      <div className="debts-cards">
        <SummaryCard label="Total por cobrar" value={summary ? money(summary.totalDebt) : '—'} />
        <SummaryCard
          label="Pacientes que deben"
          value={summary ? String(summary.patients) : '—'}
        />
        <SummaryCard
          tone="unpaid"
          label="Sin ningún pago"
          value={summary ? money(summary.unpaid.debt) : '—'}
          sub={summary ? plural(summary.unpaid.patients, 'paciente', 'pacientes') : undefined}
        />
        <SummaryCard
          tone="partial"
          label="Pagando por partes"
          value={summary ? money(summary.partial.debt) : '—'}
          sub={summary ? plural(summary.partial.patients, 'paciente', 'pacientes') : undefined}
        />
      </div>

      <div className="debts-filters">
        <label className="debts-search">
          <span className="sr-only">Buscar paciente</span>
          <Search size={16} strokeWidth={2} aria-hidden="true" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Nombre, DNI o teléfono"
          />
        </label>
        <Select
          aria-label="Situación"
          options={SITUATION_OPTIONS}
          value={situation}
          onChange={(e) => { setSituation(e.target.value as DebtSituation | ''); setPage(1); }}
        />
        <Select
          aria-label="Antigüedad de la deuda"
          options={AGE_OPTIONS}
          value={age}
          onChange={(e) => { setAge(e.target.value as DebtAgeBucket | ''); setPage(1); }}
        />
        <Select
          aria-label="Orden"
          options={SORT_OPTIONS}
          value={sort}
          onChange={(e) => { setSort(e.target.value as DebtSort); setPage(1); }}
        />
      </div>

      {error && (
        <p className="debts-error" role="alert">
          <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
          {error}
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Reintentar</button>
        </p>
      )}

      <div className="debts-sheet">
        <div className="debts-sheet__header">
          {loading && !result ? 'Cargando…' : result && (
            <>
              <strong>{plural(result.filtered.patients, 'paciente', 'pacientes')}</strong>
              {' · '}{result.filtered.patients === 1 ? 'debe' : 'deben'} {money(result.filtered.debt)}
              {hasFilters && (
                <button type="button" className="debts-sheet__clear" onClick={clearFilters}>Quitar filtros</button>
              )}
            </>
          )}
        </div>

        {loading && !result && <TableSkeleton rows={8} columns={7} />}

        {result && debtors.length === 0 && (
          <div className="debts-empty">
            <HandCoins size={28} strokeWidth={1.5} aria-hidden="true" />
            <p>{nobodyOwes ? 'Nadie debe: todos los tratamientos están pagados.' : 'Ningún paciente con deuda cumple esos filtros.'}</p>
          </div>
        )}

        {debtors.length > 0 && (
          <div className={`debts-table-wrap${loading ? ' debts-table-wrap--loading' : ''}`}>
            <table className="debts-table">
              <thead>
                <tr>
                  <th>Paciente</th>
                  <th className="debts-table__num">Debe</th>
                  <th>Pagado</th>
                  <th>Sesiones</th>
                  <th>Última cita</th>
                  <th>Último pago</th>
                  <th>Debe desde</th>
                </tr>
              </thead>
              <tbody>
                {debtors.map((debtor) => (
                  <DebtorRow
                    key={debtor.patient.id}
                    debtor={debtor}
                    open={openIds.has(debtor.patient.id)}
                    onToggle={() => toggle(debtor.patient.id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {result && result.total > 0 && (
        <Pagination
          currentPage={result.page}
          totalPages={result.totalPages}
          onPageChange={setPage}
          totalItems={result.total}
          pageSize={limit}
          onPageSizeChange={(size) => { setLimit(size); setPage(1); }}
          itemLabel="pacientes"
        />
      )}
    </div>
  );
}
