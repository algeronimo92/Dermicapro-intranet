import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, CircleCheck, Download, HandCoins, Search } from 'lucide-react';
import {
  debtsService,
  type DebtAgeBucket,
  type DebtAttention,
  type DebtListResponse,
  type DebtSituation,
  type DebtSort,
  type SettlementResult,
} from '../services/debts.service';
import type { RescheduleAppointmentResult } from '../services/appointments.service';
import { AppointmentCancelModal } from '../components/AppointmentCancelModal';
import { AppointmentNoShowModal } from '../components/AppointmentNoShowModal';
import { AppointmentRescheduleModal } from '../components/AppointmentRescheduleModal';
import { AbsenceFilter } from '../components/AbsenceFilter';
import { NO_ABSENCE } from '../utils/leadTexts';
import { DebtAttentionChips } from '../components/debts/DebtAttentionChips';
import { DEBT_COLUMNS, DebtorRow } from '../components/debts/DebtorRow';
import type { DebtActionRequest } from '../components/debts/DebtorDetail';
import { SettleDebtsModal } from '../components/debts/SettleDebtsModal';
import { Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { TableSkeleton } from '../components/ui/Skeleton';
import { useToast } from '../contexts/ToastContext';
import { apiErrorMessage } from '../utils/apiError';
import { doneText, doneToast, emptyState, money, plural, type DebtActionKind } from '../utils/debtTexts';
import {
  DEBT_PAGE_SIZES,
  displayRows,
  dropPendingAgain,
  filterScope,
  isRowOpen,
  listScope,
  readDebtsView,
  toggleRow,
  viewHasAbsence,
  withAttention,
  withNewList,
  writeDebtsView,
  type DebtsView,
  type DoneAction,
} from '../utils/debtsView';
import '../styles/debts-page.css';

const SITUATION_OPTIONS = [
  { value: '', label: 'Todas las situaciones' },
  { value: 'unpaid', label: 'Sin ningún pago' },
  { value: 'partial', label: 'Pagando por partes' },
];

const AGE_OPTIONS = [
  { value: '', label: 'Deuda de cualquier antigüedad' },
  { value: '0-30', label: 'Hasta 30 días' },
  { value: '31-60', label: '31 a 60 días' },
  { value: '61-90', label: '61 a 90 días' },
  { value: '90+', label: 'Más de 90 días' },
];

const SORT_OPTIONS = [
  { value: 'debt', label: 'Mayor deuda primero' },
  { value: 'oldest', label: 'Deuda más antigua primero' },
  { value: 'lastPayment', label: 'Más tiempo sin pagar primero' },
  { value: 'attendedUnpaid', label: 'Más sesiones hechas sin pagar primero' },
  { value: 'nextAppointment', label: 'Próxima cita más cercana primero' },
];

const SEARCH_DELAY_MS = 350;
/** Cuántos pacientes se pueden marcar como pagados de una vez (lo mismo que acepta la API). */
const SETTLE_MAX = 200;

interface ListError { text: string; retryLabel: string }

function SummaryCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="debts-card">
      <span className="debts-card__label">{label}</span>
      <span className="debts-card__value">{value}</span>
      {sub && <span className="debts-card__sub">{sub}</span>}
    </div>
  );
}

/**
 * Deudas pendientes: quién debe en toda la clínica, de qué tratamientos y cómo le fue en sus citas.
 * Se cobra en las órdenes de pago del paciente; desde aquí sólo se actúa sobre las citas que quedaron pendientes.
 *
 * Búsqueda, aviso, filtros, orden, página y filas abiertas viven en la dirección de la página:
 * al volver con «Atrás» la lista está como se dejó.
 */
export function DebtsPage() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const view = useMemo(() => readDebtsView(params), [params]);
  const { search, attention, situation, age, absence, sort, page, limit } = view;
  const { months, from, to } = absence;

  const update = useCallback((change: (current: DebtsView) => DebtsView) => {
    setParams((previous) => writeDebtsView(change(readDebtsView(previous))), { replace: true });
  }, [setParams]);
  // La última versión de `update`, para usarla al llegar una respuesta sin volver a pedir la lista.
  const updateRef = useRef(update);
  useEffect(() => { updateRef.current = update; }, [update]);

  const [result, setResult] = useState<DebtListResponse | null>(null);
  const [error, setError] = useState<ListError | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [searchText, setSearchText] = useState(search);
  // La búsqueda de la dirección que ya se tuvo en cuenta, y la última que esta pantalla escribió allí.
  const [urlSearch, setUrlSearch] = useState(search);
  const [writtenSearch, setWrittenSearch] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [action, setAction] = useState<DebtActionRequest | null>(null);
  const [done, setDone] = useState<DoneAction[]>([]);
  // La fila que se tocó antes de salir de la lista: al volver se muestra de nuevo.
  const [returnTo] = useState(() => view.focus);
  const returned = useRef(false);
  // La línea «Listo» que debe recibir el foco, y si la carga en curso viene de una acción ya guardada.
  const focusDone = useRef<string | null>(null);
  const afterAction = useRef(false);

  // Si la búsqueda de la dirección cambió por fuera (el menú «Deudas», un enlace, «Atrás»),
  // el cuadro de búsqueda la adopta; si la escribió esta pantalla, lo que se esté tecleando no se toca.
  if (search !== urlSearch) {
    setUrlSearch(search);
    setWrittenSearch(null);
    if (search !== writtenSearch && search !== searchText.trim()) setSearchText(search);
  }

  // La búsqueda se aplica al dejar de escribir.
  useEffect(() => {
    const next = searchText.trim();
    if (next === search) return;
    const timer = window.setTimeout(() => {
      setWrittenSearch(next);
      updateRef.current((current) => withNewList(current, { search: next }));
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [searchText, search]);

  // Está cargando mientras lo último que llegó no sea lo que se pide ahora.
  const queryKey = JSON.stringify([search, situation, age, attention, months, from, to, sort, page, limit, attempt]);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const loading = settledKey !== queryKey;

  useEffect(() => {
    // Sólo cuenta la respuesta de la última consulta: una lenta no pisa a una nueva.
    let cancelled = false;
    debtsService.list({ search, situation, age, attention, months: months ?? '', from, to, sort, page, limit })
      .then((response) => {
        if (cancelled) return;
        afterAction.current = false;
        setResult(response);
        setError(null);
        // Una cita que vuelve a venir por resolver deja de mostrarse como «Listo».
        setDone((list) => dropPendingAgain(list, response.data));
        // La API devuelve la última página si se pidió una que ya no existe.
        if (response.page !== page) updateRef.current((current) => ({ ...current, page: response.page }));
        else setSettledKey(queryKey);
      })
      .catch((err) => {
        if (cancelled) return;
        const saved = afterAction.current;
        afterAction.current = false;
        setError(saved
          ? { text: 'Se guardó el cambio, pero no se pudo actualizar la lista.', retryLabel: 'Actualizar' }
          : { text: apiErrorMessage(err, 'No se pudieron cargar las deudas pendientes.'), retryLabel: 'Reintentar' });
        setSettledKey(queryKey);
      });
    return () => { cancelled = true; };
  }, [search, situation, age, attention, months, from, to, sort, page, limit, queryKey]);

  const scope = listScope(view);
  // Los «Listo» son de la lista en la que se resolvieron: al cambiar de página, aviso,
  // filtro u orden se olvidan, y no reaparecen al volver a esa misma lista.
  const [doneScope, setDoneScope] = useState(scope);
  if (doneScope !== scope) {
    setDoneScope(scope);
    if (done.length > 0) setDone([]);
  }
  const rows = useMemo(() => displayRows(result?.data ?? [], done, scope), [result, done, scope]);

  // Al volver a la lista, la última fila que se tocó queda a la vista.
  useEffect(() => {
    if (returned.current || !result) return;
    returned.current = true;
    if (returnTo) document.getElementById(`debt-row-${returnTo}`)?.scrollIntoView({ block: 'center' });
  }, [result, returnTo]);

  // Después de una acción, el foco va a la línea «Listo» de esa cita.
  useEffect(() => {
    const appointmentId = focusDone.current;
    if (!appointmentId) return;
    // Si ese «Listo» ya no existe (se cambió de lista), no queda foco pendiente para después.
    if (!done.some((entry) => entry.appointmentId === appointmentId)) {
      focusDone.current = null;
      return;
    }
    const line = document.getElementById(`debt-done-${appointmentId}`);
    if (!line) return;
    line.focus();
    focusDone.current = null;
  }, [done, rows]);

  const retry = () => setAttempt((n) => n + 1);

  // ── Marcar como pagado: los pacientes elegidos con sus casillas ──
  // La selección vale para los filtros con los que se hizo (aguanta cambiar de página o de orden).
  const selectionScope = filterScope(view);
  const [selection, setSelection] = useState<{ scope: string; ids: string[] }>({ scope: selectionScope, ids: [] });
  const [settling, setSettling] = useState<string[] | null>(null);
  const debtById = useMemo(
    () => new Map((result?.filteredPatients ?? []).map((p) => [p.id, p.debt])),
    [result],
  );
  // Sólo cuentan los que siguen debiendo con estos filtros.
  const selectedIds = useMemo(
    () => (selection.scope === selectionScope ? selection.ids.filter((id) => debtById.has(id)) : []),
    [selection, selectionScope, debtById],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedDebt = selectedIds.reduce((cents, id) => cents + Math.round((debtById.get(id) ?? 0) * 100), 0) / 100;
  const setSelected = (ids: string[]) => setSelection({ scope: selectionScope, ids });
  const pageIds = rows.filter((row) => !row.resolved).map((row) => row.debtor.patient.id);
  const pageSelected = pageIds.length > 0 && pageIds.every((id) => selectedSet.has(id));
  const allIds = result?.filteredPatients.map((p) => p.id) ?? [];
  const togglePage = (checked: boolean) => setSelected(checked
    ? [...new Set([...selectedIds, ...pageIds])]
    : selectedIds.filter((id) => !pageIds.includes(id)));
  const toggleOne = (patientId: string, checked: boolean) => setSelected(checked
    ? [...selectedIds, patientId]
    : selectedIds.filter((id) => id !== patientId));

  const settled = (outcome: SettlementResult) => {
    setSettling(null);
    setSelected([]);
    setDone([]);
    toast.success(
      `Listo: ${plural(outcome.patients, 'paciente marcado', 'pacientes marcados')} como pagado. `
      + `Se ${outcome.payments === 1 ? 'registró' : 'registraron'} ${plural(outcome.payments, 'pago', 'pagos')} por ${money(outcome.total)}.`,
    );
    retry();
  };

  const download = async () => {
    setDownloading(true);
    setDownloadFailed(false);
    try {
      await debtsService.downloadExcel({ search, situation, age, attention, months: months ?? '', from, to, sort });
    } catch {
      setDownloadFailed(true);
    } finally {
      setDownloading(false);
    }
  };

  const clearSearch = () => {
    setSearchText('');
    update((current) => withNewList(current, { search: '' }));
  };

  const clearFilters = () => {
    setSearchText('');
    update((current) => withAttention({ ...current, search: '', situation: '', age: '', absence: NO_ABSENCE }, ''));
  };

  // La fila en la que se está trabajando: a ella se vuelve al regresar a la lista.
  const remember = (patientId: string) => {
    if (view.focus !== patientId) update((current) => ({ ...current, focus: patientId }));
  };

  const selectAttention = (value: DebtAttention | '') => update((current) => withAttention(current, value));

  // Tras una acción se vuelve a pedir la lista sin perder el sitio: mismos filtros, página y filas abiertas.
  const finish = (kind: DebtActionKind, rescheduled?: RescheduleAppointmentResult, debtChanged = false) => {
    if (!action) return;
    const { target, patientId, pendingKind } = action;
    const index = rows.findIndex((row) => row.debtor.patient.id === patientId);
    const newDate = rescheduled?.appointment.scheduledDate;
    // Si además se canceló un tratamiento, su deuda cambió: la fila «Listo» con
    // la deuda de antes mentiría. Se deja que la recarga muestre la real.
    if (index !== -1 && !debtChanged) {
      const resolved: DoneAction = {
        patientId,
        appointmentId: target.appointmentId,
        pendingKind,
        text: doneText(kind, newDate),
        scope,
        snapshot: rows[index].debtor,
        index,
      };
      setDone((list) => [...list.filter((other) => other.appointmentId !== target.appointmentId), resolved]);
      focusDone.current = target.appointmentId;
    }
    afterAction.current = true;
    setAction(null);
    toast.success(doneToast(
      kind,
      target.date,
      rescheduled && newDate
        ? {
          newDate,
          created: rescheduled.created,
          carriedSessions: rescheduled.carriedSessions,
          skippedSessions: rescheduled.skippedSessions,
        }
        : undefined,
    ));
    retry();
  };

  // La cita ya no estaba como se veía: se cierra la ventana y se vuelve a cargar.
  const refreshAfterStale = () => {
    setAction(null);
    retry();
  };

  const summary = result?.summary;
  const hasFilters = Boolean(search || situation || age || attention || viewHasAbsence(view));
  const empty = result && rows.length === 0 && summary
    ? emptyState({ search, attention, otherFilters: Boolean(situation || age || viewHasAbsence(view)) }, summary)
    : null;

  const runEmptyAction = () => {
    const next = empty?.action;
    if (!next) return;
    if (next.kind === 'attention') selectAttention(next.value);
    else if (next.kind === 'clearSearch') clearSearch();
    else clearFilters();
  };

  return (
    <div className="page-container debts-page">
      <div className="page-header page-header--detail">
        <div className="page-header__text">
          <h1>Deudas pendientes</h1>
          <p className="page-header__subtitle">
            Pacientes que todavía deben: los que no han pagado su tratamiento y los que lo están pagando por partes.
          </p>
        </div>
        <div className="debts-download">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={download}
            disabled={downloading || !result || result.total === 0}
          >
            <Download size={16} strokeWidth={2} aria-hidden="true" />
            {downloading ? 'Descargando…' : 'Descargar Excel'}
          </button>
          {downloadFailed && (
            <p className="debts-download__error" role="alert">
              No se pudo descargar.{' '}
              <button type="button" className="debts-link" onClick={download}>Intentar de nuevo</button>
            </p>
          )}
        </div>
      </div>

      <DebtAttentionChips summary={summary} active={attention} onSelect={selectAttention} />

      <div className="debts-cards">
        <SummaryCard label="Total por cobrar" value={summary ? money(summary.totalDebt) : '—'} />
        <SummaryCard label="Pacientes que deben" value={summary ? String(summary.patients) : '—'} />
        <SummaryCard
          label="Sin ningún pago"
          value={summary ? money(summary.unpaid.debt) : '—'}
          sub={summary ? plural(summary.unpaid.patients, 'paciente', 'pacientes') : undefined}
        />
        <SummaryCard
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
          onChange={(e) => {
            const value = e.target.value as DebtSituation | '';
            update((current) => withNewList(current, { situation: value }));
          }}
        />
        <Select
          aria-label="Antigüedad de la deuda"
          options={AGE_OPTIONS}
          value={age}
          onChange={(e) => {
            const value = e.target.value as DebtAgeBucket | '';
            update((current) => withNewList(current, { age: value }));
          }}
        />
        <Select
          aria-label="Orden"
          options={SORT_OPTIONS}
          value={sort}
          onChange={(e) => {
            const value = e.target.value as DebtSort;
            update((current) => withNewList(current, { sort: value }));
          }}
        />
      </div>

      <AbsenceFilter
        idPrefix="debts"
        value={absence}
        onChange={(next) => update((current) => withNewList(current, { absence: next }))}
        serverLimitKey={months !== null && result?.absence?.months === months ? result.absence.toKey : null}
        idleHint="Para clientes antiguos: elige desde hace cuánto no vienen. Después puedes elegirlos con las casillas y marcarlos como pagados."
        monthsNote="Quien nunca asistió no entra."
      />

      {error && (
        <p className="debts-error" role="alert">
          <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
          <span>{error.text}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>{error.retryLabel}</button>
        </p>
      )}

      <div className="debts-sheet">
        <div className="debts-sheet__header">
          {rows.length > 0 && (
            <label className="debts-check debts-check--all" title="Elegir a todos los de esta página">
              <input
                type="checkbox"
                checked={pageSelected}
                onChange={(event) => togglePage(event.target.checked)}
                aria-label="Elegir a todos los pacientes de esta página"
              />
            </label>
          )}
          <span aria-live="polite">
            {loading && !result ? 'Cargando…' : result && (
              <>
                <strong>{plural(result.filtered.patients, 'paciente', 'pacientes')}</strong>
                {' · '}{result.filtered.patients === 1 ? 'debe' : 'deben'} {money(result.filtered.debt)}
              </>
            )}
          </span>
          {hasFilters && (
            <button type="button" className="debts-sheet__clear" onClick={clearFilters}>Quitar filtros</button>
          )}
        </div>

        {selectedIds.length > 0 && (
          <div className="debts-selection" role="region" aria-label="Pacientes elegidos">
            <span className="debts-selection__text" aria-live="polite">
              <strong>{plural(selectedIds.length, 'paciente elegido', 'pacientes elegidos')}</strong>
              {' · '}{selectedIds.length === 1 ? 'debe' : 'deben'} {money(selectedDebt)}
            </span>
            {selectedIds.length < allIds.length && (
              <button type="button" className="debts-link" onClick={() => setSelected(allIds)}>
                Elegir a los {allIds.length} que cumplen los filtros
              </button>
            )}
            <button type="button" className="debts-link" onClick={() => setSelected([])}>Quitar selección</button>
            <button
              type="button"
              className="btn btn-primary btn-sm debts-selection__action"
              onClick={() => setSettling(selectedIds)}
              disabled={selectedIds.length > SETTLE_MAX}
            >
              <CircleCheck size={16} strokeWidth={2} aria-hidden="true" />
              Marcar como pagado
            </button>
            {selectedIds.length > SETTLE_MAX && (
              <p className="debts-selection__limit" role="alert">
                Se pueden marcar hasta {SETTLE_MAX} pacientes por vez. Quita algunos o usa un filtro.
              </p>
            )}
          </div>
        )}

        {loading && !result && <TableSkeleton rows={8} columns={DEBT_COLUMNS} />}

        {empty && (
          <div className="debts-empty">
            <HandCoins size={28} strokeWidth={1.5} aria-hidden="true" />
            <p>{empty.message}</p>
            {empty.action && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={runEmptyAction}>
                {empty.action.label}
              </button>
            )}
          </div>
        )}

        {rows.length > 0 && (
          <div className={`debts-table-wrap${loading ? ' debts-table-wrap--loading' : ''}`} aria-busy={loading}>
            <table className="debts-table">
              <thead>
                <tr>
                  <th scope="col">Paciente</th>
                  <th scope="col" className="debts-table__num">Debe</th>
                  <th scope="col">Pagado</th>
                  <th scope="col">Sesiones</th>
                  <th scope="col">Última cita</th>
                  <th scope="col">Deuda desde</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const patientId = row.debtor.patient.id;
                  return (
                    <DebtorRow
                      key={patientId}
                      row={row}
                      open={isRowOpen(view, patientId)}
                      onToggle={() => update((current) => toggleRow(current, patientId))}
                      onAction={(request) => { setAction(request); remember(patientId); }}
                      onLeave={() => remember(patientId)}
                      selected={selectedSet.has(patientId)}
                      onSelect={(checked) => toggleOne(patientId, checked)}
                    />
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
          onPageChange={(next) => update((current) => withNewList(current, { page: next }))}
          totalItems={result.total}
          pageSize={limit}
          onPageSizeChange={(size) => update((current) => withNewList(current, { limit: size }))}
          pageSizeOptions={DEBT_PAGE_SIZES}
          itemLabel="pacientes"
        />
      )}

      {settling && (
        <SettleDebtsModal patientIds={settling} onClose={() => setSettling(null)} onSettled={settled} />
      )}
      {action?.kind === 'noShow' && (
        <AppointmentNoShowModal
          target={action.target}
          onClose={() => setAction(null)}
          onMarked={() => finish('noShow')}
          onStale={refreshAfterStale}
        />
      )}
      {action?.kind === 'reschedule' && (
        <AppointmentRescheduleModal
          target={action.target}
          onClose={() => setAction(null)}
          onRescheduled={(rescheduled) => finish('reschedule', rescheduled)}
          onStale={refreshAfterStale}
        />
      )}
      {action?.kind === 'cancel' && (
        <AppointmentCancelModal
          target={action.target}
          onClose={() => setAction(null)}
          onCancelled={(stopped) => finish('cancel', undefined, (stopped?.length ?? 0) > 0)}
          onStale={refreshAfterStale}
          onMarkNoShowInstead={() => setAction({ ...action, kind: 'noShow' })}
        />
      )}
    </div>
  );
}
