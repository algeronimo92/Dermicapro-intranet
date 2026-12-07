import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarRange, Contact, FileDown, FileSpreadsheet, Search } from 'lucide-react';
import { leadsService, type LeadListResponse, type LeadRecency, type LeadSort, type SpendTier } from '../services/leads.service';
import { Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { TableSkeleton } from '../components/ui/Skeleton';
import { formatDate, getLocalDateString } from '../utils/dateUtils';
import { plural } from '../utils/debtTexts';
import { formatSoles } from '../utils/money';
import {
  agoPhrase, dateKeyText, isDateKey, monthsAgoKey, PERIOD_MONTH_PRESETS, PERIOD_MONTHS_MAX, periodMonthsLabel,
  RECENCY_LABELS, RECENCY_ORDER, TIER_LABELS, TIER_ORDER, tierRangeText, timeAgoText, treatmentLabel,
} from '../utils/leadTexts';
import '../styles/leads-page.css';

const SORT_OPTIONS = [
  { value: 'recent', label: 'Visita más reciente primero' },
  { value: 'oldest', label: 'Más tiempo sin venir primero' },
  { value: 'name', label: 'Por nombre' },
  { value: 'registered', label: 'Registrados más recientes primero' },
  { value: 'spent', label: 'Más gastado primero' },
];

const RECENCY_OPTIONS = [
  { value: '', label: 'Cualquier última visita' },
  ...RECENCY_ORDER.map((value) => ({ value, label: RECENCY_LABELS[value] })),
];

const TIER_OPTIONS = [
  { value: '', label: 'Cualquier gasto' },
  ...TIER_ORDER.map((value) => ({ value, label: `Gasto: ${TIER_LABELS[value]}` })),
];

const PERIOD_ALL = '';
const PERIOD_CUSTOM = 'custom';
/** Al pasar a «Personalizado» sin período previo se parte de los últimos 3 meses. */
const CUSTOM_START_MONTHS = 3;

const SORTS: LeadSort[] = ['recent', 'oldest', 'name', 'registered', 'spent'];
const PAGE_SIZES = [25, 50, 100];
const SEARCH_DELAY_MS = 350;
const SHORT_DAY: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric' };

type Format = 'excel' | 'pdf';

/**
 * Leads: todas las personas registradas, qué tratamientos se hicieron y hace cuánto vinieron.
 * Sirve para volver a contactarlas; se descarga en Excel o PDF con los mismos filtros.
 * Filtros, orden y página viven en la dirección de la página.
 */
export function LeadsPage() {
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const serviceId = params.get('serviceId') ?? '';
  const recencyParam = params.get('recency') ?? '';
  const recency: LeadRecency | '' = (RECENCY_ORDER as string[]).includes(recencyParam) ? (recencyParam as LeadRecency) : '';
  const tierParam = params.get('tier') ?? '';
  const tier: SpendTier | '' = (TIER_ORDER as string[]).includes(tierParam) ? (tierParam as SpendTier) : '';
  // Período: `months` (últimos N meses, se mueve con el calendario) o `from` + `to` (fechas fijas).
  const monthsParam = Number(params.get('months'));
  const fromParam = params.get('from') ?? '';
  const toParam = params.get('to') ?? '';
  const customPeriod = isDateKey(fromParam) && isDateKey(toParam) && fromParam <= toParam;
  const months = !customPeriod && Number.isInteger(monthsParam) && monthsParam >= 1 && monthsParam <= PERIOD_MONTHS_MAX
    ? monthsParam
    : null;
  const from = customPeriod ? fromParam : '';
  const to = customPeriod ? toParam : '';
  const hasPeriod = customPeriod || months !== null;
  const sortParam = params.get('sort') ?? '';
  const sort: LeadSort = (SORTS as string[]).includes(sortParam) ? (sortParam as LeadSort) : 'recent';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const limitParam = Number(params.get('limit'));
  const limit = PAGE_SIZES.includes(limitParam) ? limitParam : PAGE_SIZES[0];

  const setView = useCallback((change: Record<string, string | number | ''>, keepPage = false) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(change)) {
        if (value === '' || value === undefined) next.delete(key);
        else next.set(key, String(value));
      }
      if (!keepPage) next.delete('page');
      return next;
    }, { replace: true });
  }, [setParams]);

  const [reloadKey, setReloadKey] = useState(0);
  // La última respuesta y la petición a la que corresponde: «cargando» es que todavía no llegó la de ahora.
  const [loaded, setLoaded] = useState<{ key: string; data: LeadListResponse | null; failed: boolean }>(
    { key: '', data: null, failed: false },
  );
  const [downloading, setDownloading] = useState<Format | null>(null);
  const [downloadFailed, setDownloadFailed] = useState<Format | null>(null);
  const [searchText, setSearchText] = useState(search);

  // La búsqueda se aplica cuando se deja de escribir.
  useEffect(() => {
    if (searchText.trim() === search) return undefined;
    const timer = setTimeout(() => setView({ search: searchText.trim() }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchText, search, setView]);

  const filters = useMemo(
    () => ({ months: months ?? '' as const, from, to, search, serviceId, recency, tier, sort }),
    [months, from, to, search, serviceId, recency, tier, sort],
  );

  const requestKey = JSON.stringify({ filters, page, limit, reloadKey });
  useEffect(() => {
    let cancelled = false;
    leadsService.list({ ...filters, page, limit })
      .then((data) => { if (!cancelled) setLoaded({ key: requestKey, data, failed: false }); })
      .catch(() => { if (!cancelled) setLoaded((prev) => ({ key: requestKey, data: prev.data, failed: true })); });
    return () => { cancelled = true; };
  }, [filters, page, limit, requestKey]);
  const result = loaded.data;
  const loading = loaded.key !== requestKey;
  const error = !loading && loaded.failed;

  const download = async (format: Format) => {
    setDownloading(format);
    setDownloadFailed(null);
    try {
      if (format === 'excel') await leadsService.downloadExcel(filters);
      else await leadsService.downloadPdf(filters);
    } catch {
      setDownloadFailed(format);
    } finally {
      setDownloading(null);
    }
  };

  const serviceOptions = useMemo(() => [
    { value: '', label: 'Cualquier tratamiento' },
    ...(result?.services ?? []).map((s) => ({ value: s.id, label: `Se hizo ${s.name}` })),
  ], [result?.services]);

  const hasFilters = Boolean(hasPeriod || search || serviceId || recency || tier);
  const clearFilters = () => {
    setSearchText('');
    setView({ months: '', from: '', to: '', search: '', serviceId: '', recency: '', tier: '' });
  };

  const today = getLocalDateString();
  const periodOptions = useMemo(() => {
    const presets = (PERIOD_MONTH_PRESETS as readonly number[]).includes(months ?? 1)
      ? [...PERIOD_MONTH_PRESETS]
      : [...PERIOD_MONTH_PRESETS, months as number].sort((a, b) => a - b); // un enlace con otro número de meses
    return [
      { value: PERIOD_ALL, label: 'Toda la historia' },
      ...presets.map((m) => ({ value: String(m), label: periodMonthsLabel(m) })),
      { value: PERIOD_CUSTOM, label: 'Personalizado…' },
    ];
  }, [months]);
  const periodValue = customPeriod ? PERIOD_CUSTOM : months !== null ? String(months) : PERIOD_ALL;
  // Las fechas que aplica el servidor (hora de la clínica); mientras llega la respuesta, las de este equipo.
  const appliedPeriod = result?.period ?? null;
  const periodFrom = customPeriod ? from : months !== null ? (appliedPeriod?.fromKey ?? monthsAgoKey(today, months)) : '';
  const periodTo = customPeriod ? to : months !== null ? (appliedPeriod?.toKey ?? today) : '';
  const changePeriod = (value: string) => {
    if (value === PERIOD_ALL) setView({ months: '', from: '', to: '' });
    else if (value === PERIOD_CUSTOM) {
      // Parte de las fechas que ya se estaban viendo: nunca queda un período a medias.
      setView({ months: '', from: periodFrom || monthsAgoKey(today, CUSTOM_START_MONTHS), to: periodTo || today });
    } else setView({ months: value, from: '', to: '' });
  };
  // Una fecha borrada o al revés no se aplica: se queda la anterior.
  const changeCustomDate = (key: 'from' | 'to', value: string) => {
    if (!isDateKey(value)) return;
    const next = { from, to, [key]: value };
    if (next.from <= next.to) setView({ months: '', ...next });
  };
  const summary = result?.summary;
  const rows = result?.data ?? [];
  const nothingToDownload = !result || result.total === 0;
  // Cuántos pacientes trae la descarga: los mismos que cumplen los filtros (no sólo la página que se ve).
  const exportCount = result?.total ?? null;
  const exportHint = result === null
    ? 'Calculando cuántos pacientes se descargarán…'
    : hasFilters
      ? `Se descargarán ${result.total} de ${result.allPatients} pacientes: sólo los que cumplen los filtros.`
      : `Se descargarán los ${plural(result.allPatients, 'paciente registrado', 'pacientes registrados')} (sin filtros).`;
  const periodHint = hasPeriod
    ? `Del ${dateKeyText(periodFrom)} al ${dateKeyText(periodTo)}: pacientes que en esas fechas se registraron, `
      + 'tuvieron una cita, compraron un tratamiento o pagaron algo.'
    : 'Todos los pacientes registrados, sin importar la fecha.';
  const firstIndex = result ? (result.page - 1) * result.limit : 0;

  return (
    <div className="page-container leads-page">
      <div className="page-header page-header--detail">
        <div className="page-header__text">
          <h1>Leads</h1>
          <p className="page-header__subtitle">
            Todas las personas registradas, qué tratamientos se hicieron y hace cuánto vinieron por última vez.
          </p>
        </div>
        <div className="leads-download">
          <div className="leads-download__buttons">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => download('excel')}
              disabled={downloading !== null || nothingToDownload}
            >
              <FileSpreadsheet size={16} strokeWidth={2} aria-hidden="true" />
              {downloading === 'excel' ? 'Descargando…' : `Descargar Excel${exportCount !== null ? ` (${exportCount})` : ''}`}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => download('pdf')}
              disabled={downloading !== null || nothingToDownload}
            >
              <FileDown size={16} strokeWidth={2} aria-hidden="true" />
              {downloading === 'pdf' ? 'Descargando…' : `Descargar PDF${exportCount !== null ? ` (${exportCount})` : ''}`}
            </button>
          </div>
          {downloadFailed && (
            <p className="leads-download__error" role="alert">
              No se pudo descargar.{' '}
              <button type="button" className="leads-link" onClick={() => download(downloadFailed)}>Intentar de nuevo</button>
            </p>
          )}
          <p className={`leads-download__hint${hasFilters ? ' leads-download__hint--filtered' : ''}`} aria-live="polite">
            {exportHint}
          </p>
        </div>
      </div>

      <div className={`leads-period${hasPeriod ? ' leads-period--active' : ''}`}>
        <div className="leads-period__controls">
          <Select
            label="Período del reporte"
            icon={<CalendarRange size={16} strokeWidth={2} aria-hidden="true" />}
            options={periodOptions}
            value={periodValue}
            onChange={(e) => changePeriod(e.target.value)}
          />
          {customPeriod && (
            <>
              <label htmlFor="leads-from" className="leads-period__date">
                <span className="field-label">Desde</span>
                <input
                  id="leads-from"
                  type="date"
                  className="leads-period__input"
                  value={from}
                  max={to}
                  onChange={(e) => changeCustomDate('from', e.target.value)}
                />
              </label>
              <label htmlFor="leads-to" className="leads-period__date">
                <span className="field-label">Hasta</span>
                <input
                  id="leads-to"
                  type="date"
                  className="leads-period__input"
                  value={to}
                  min={from}
                  onChange={(e) => changeCustomDate('to', e.target.value)}
                />
              </label>
            </>
          )}
        </div>
        <p className="leads-period__hint" aria-live="polite">{periodHint}</p>
      </div>

      <div className="leads-chips" role="group" aria-label="Última visita">
        {RECENCY_ORDER.map((value) => {
          const active = recency === value;
          const count = summary?.byRecency[value];
          return (
            <button
              key={value}
              type="button"
              className={`leads-chip${active ? ' leads-chip--active' : ''}`}
              aria-pressed={active}
              onClick={() => setView({ recency: active ? '' : value })}
            >
              {RECENCY_LABELS[value]}
              <span className="leads-chip__count">{count ?? '—'}</span>
            </button>
          );
        })}
      </div>

      <div className="leads-chips leads-chips--tiers" role="group" aria-label="Categoría por lo gastado">
        {TIER_ORDER.map((value) => {
          const active = tier === value;
          const count = summary?.byTier[value];
          return (
            <button
              key={value}
              type="button"
              className={`leads-chip leads-chip--tier${active ? ' leads-chip--active' : ''}`}
              aria-pressed={active}
              title={result ? tierRangeText(value, result.tiers) : undefined}
              onClick={() => setView({ tier: active ? '' : value })}
            >
              <span className={`leads-tier leads-tier--${value}`} aria-hidden="true" />
              {TIER_LABELS[value]}
              {result && <span className="leads-chip__range">{tierRangeText(value, result.tiers)}</span>}
              <span className="leads-chip__count">{count ?? '—'}</span>
            </button>
          );
        })}
      </div>

      <div className="leads-filters">
        <label className="leads-search">
          <span className="sr-only">Buscar paciente</span>
          <Search size={16} strokeWidth={2} aria-hidden="true" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Nombre, DNI, teléfono o correo"
          />
        </label>
        <Select
          aria-label="Tratamiento realizado"
          options={serviceOptions}
          value={serviceId}
          onChange={(e) => setView({ serviceId: e.target.value })}
        />
        <Select
          aria-label="Última visita"
          options={RECENCY_OPTIONS}
          value={recency}
          onChange={(e) => setView({ recency: e.target.value })}
        />
        <Select
          aria-label="Categoría por lo gastado"
          options={TIER_OPTIONS}
          value={tier}
          onChange={(e) => setView({ tier: e.target.value })}
        />
        <Select
          aria-label="Orden"
          options={SORT_OPTIONS}
          value={sort}
          onChange={(e) => setView({ sort: e.target.value })}
        />
      </div>

      {error && (
        <p className="leads-error" role="alert">
          <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
          <span>No se pudo cargar la lista.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReloadKey((k) => k + 1)}>
            Intentar de nuevo
          </button>
        </p>
      )}

      <div className="leads-sheet">
        <div className="leads-sheet__header">
          <span aria-live="polite">
            {loading && !result ? 'Cargando…' : result && (
              <>
                <strong>{plural(result.total, 'paciente', 'pacientes')}</strong>
                {hasFilters && ` de ${result.allPatients}`}
                {' · '}{plural(result.filtered.requestedTreatments, 'tratamiento pedido', 'tratamientos pedidos')}
                {' · '}{plural(result.filtered.completedTreatments, 'concluido', 'concluidos')}
                {' · '}{plural(result.filtered.requestedTreatments - result.filtered.completedTreatments, 'pendiente', 'pendientes')}
                {' · gastado '}<strong>{formatSoles(result.filtered.spent)}</strong>
                {result.filtered.spentInPeriod !== null && (
                  <>
                    {' · en el período: gastado '}<strong>{formatSoles(result.filtered.spentInPeriod)}</strong>
                    {`, ${plural(result.filtered.newInPeriod ?? 0, 'paciente nuevo', 'pacientes nuevos')}`}
                  </>
                )}
              </>
            )}
          </span>
          {hasFilters && (
            <button type="button" className="leads-sheet__clear" onClick={clearFilters}>Quitar filtros</button>
          )}
        </div>

        {loading && !result && <TableSkeleton rows={8} columns={4} />}

        {result && rows.length === 0 && (
          <div className="leads-empty">
            <Contact size={28} strokeWidth={1.5} aria-hidden="true" />
            <p>{hasFilters ? 'Nadie cumple estos filtros.' : 'Todavía no hay pacientes registrados.'}</p>
            {hasFilters && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>Quitar filtros</button>
            )}
          </div>
        )}

        {rows.length > 0 && (
          <div className={`leads-table-wrap${loading ? ' leads-table-wrap--loading' : ''}`} aria-busy={loading}>
            <table className="leads-table">
              <thead>
                <tr>
                  <th scope="col" className="leads-table__index">N°</th>
                  <th scope="col">Paciente</th>
                  <th scope="col">Contacto</th>
                  <th scope="col">Última visita</th>
                  <th scope="col" className="leads-table__spent">Gastado</th>
                  <th scope="col">Tratamientos realizados</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((lead, i) => {
                  const done = lead.treatments.filter((t) => t.attendedSessions > 0);
                  const bought = lead.treatments.filter((t) => t.attendedSessions === 0);
                  return (
                    <tr key={lead.patient.id} className="leads-row">
                      <td className="leads-cell leads-cell--index">{firstIndex + i + 1}</td>
                      <td className="leads-cell leads-cell--patient">
                        <Link to={`/patients/${lead.patient.id}`} className="leads-name">
                          {lead.patient.firstName} {lead.patient.lastName}
                        </Link>
                        {lead.inPeriod?.registered && <span className="leads-new">Nuevo en el período</span>}
                        <span className="leads-sub">
                          DNI {lead.patient.dni}
                          {lead.patient.age !== null && ` · ${lead.patient.age} años`}
                        </span>
                      </td>
                      <td className="leads-cell leads-cell--contact">
                        {lead.patient.phone
                          ? <a href={`tel:${lead.patient.phone}`}>{lead.patient.phone}</a>
                          : <span className="leads-sub">Sin teléfono</span>}
                        {lead.patient.email && <span className="leads-sub leads-sub--wrap">{lead.patient.email}</span>}
                      </td>
                      <td className="leads-cell leads-cell--visit">
                        {lead.lastVisitAt ? (
                          <>
                            <span className="leads-main">{timeAgoText(lead.daysSinceLastVisit)}</span>
                            <span className="leads-sub">
                              {formatDate(lead.lastVisitAt, SHORT_DAY)} · {plural(lead.visits, 'cita', 'citas')}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="leads-main leads-main--muted">Nunca asistió</span>
                            <span className="leads-sub">Registrado {formatDate(lead.registeredAt, SHORT_DAY)}</span>
                          </>
                        )}
                        {lead.inPeriod && (
                          <span className="leads-sub leads-sub--period">
                            En el período: {lead.inPeriod.appointments === 0
                              ? 'sin citas'
                              : `${plural(lead.inPeriod.appointments, 'cita', 'citas')} (${plural(lead.inPeriod.visits, 'atendida', 'atendidas')})`}
                          </span>
                        )}
                      </td>
                      <td className="leads-cell leads-cell--spent">
                        <span className={`leads-badge leads-badge--${lead.tier}`}>{TIER_LABELS[lead.tier]}</span>
                        {lead.inPeriod && (
                          <span className="leads-sub leads-sub--period">En el período: {formatSoles(lead.inPeriod.spent)}</span>
                        )}
                        {lead.spent.total > 0 && (
                          <>
                            <span className="leads-main leads-money">{formatSoles(lead.spent.total)}</span>
                            <span className="leads-sub">
                              {lead.spent.products > 0
                                ? `Trat. ${formatSoles(lead.spent.treatments)} · Prod. ${formatSoles(lead.spent.products)}`
                                : 'En tratamientos'}
                            </span>
                            <span className="leads-sub">Últimos 12 meses: {formatSoles(lead.spent.last12Months)}</span>
                            {lead.averageTicket !== null && (
                              <span className="leads-sub">Por visita: {formatSoles(lead.averageTicket)}</span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="leads-cell leads-cell--treatments">
                        {lead.requestedTreatments > 0 && (
                          <span className="leads-counts">
                            Pidió {lead.requestedTreatments} · concluidos {lead.completedTreatments} · pendientes {lead.requestedTreatments - lead.completedTreatments}
                          </span>
                        )}
                        {done.length === 0 && bought.length === 0 && <span className="leads-sub">Ninguno</span>}
                        {done.length > 0 && (
                          <ul className="leads-treatments">
                            {done.map((t) => (
                              <li key={t.serviceInstanceId}>
                                <strong>{treatmentLabel(t)}</strong>{' '}
                                <span className="leads-sub leads-sub--inline">
                                  {t.attendedSessions} de {plural(t.totalSessions, 'sesión', 'sesiones')} · última {agoPhrase(t.daysSinceLastSession)}
                                  {t.concluded && ' · concluido'}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {bought.length > 0 && (
                          <span className="leads-sub leads-sub--wrap">
                            Comprado sin sesiones hechas: {bought.map(treatmentLabel).join(', ')}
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
      </div>

      {result && result.total > 0 && (
        <Pagination
          currentPage={result.page}
          totalPages={result.totalPages}
          onPageChange={(next) => setView({ page: next }, true)}
          totalItems={result.total}
          pageSize={limit}
          onPageSizeChange={(size) => setView({ limit: size })}
          pageSizeOptions={PAGE_SIZES}
          itemLabel="pacientes"
        />
      )}
    </div>
  );
}
