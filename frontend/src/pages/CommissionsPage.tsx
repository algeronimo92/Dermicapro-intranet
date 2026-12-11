import { useEffect, useId, useMemo, useState } from 'react';
import { Check, X, Banknote, Plus, Clock } from 'lucide-react';
import { Role } from '../types';
import { DatePicker } from '../components/DatePicker';
import commissionsService, {
  Commission,
  CommissionOrigin,
  CommissionsFilters,
  CommissionsResponse,
} from '../services/commissions.service';
import { usersService, StaffUser } from '../services/users.service';
import '../styles/commissions-page.css';
import '../styles/manual-commission.css';
import { TableSkeleton } from '../components/ui/Skeleton';
import { Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { IconButton } from '../components/ui/IconButton';
import { Modal } from '../components/Modal';
import { ConfirmModal } from '../components/ConfirmModal';
import { Button } from '../components/Button';
import { AddCommissionModal } from '../components/commissions/AddCommissionModal';
import { VisitSummaryLine } from '../components/commissions/VisitSummaryLine';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { apiErrorMessage } from '../utils/apiError';
import { cameForDone, doneTreatments, summarizeVisit } from '../utils/appointmentInterest';
import {
  approveBlockedReason,
  canSelect,
  COMMISSION_KIND_HINT,
  COMMISSION_KIND_LABEL,
  commissionKind,
  commissionStatusLabel,
  parseCommissionAmount,
  waitingLabel,
} from '../utils/commissionRules';
import { formatDate, parseLocalDate } from '../utils/dateUtils';
import { formatSoles } from '../utils/money';
import { ProductCommissionsPanel } from '../components/productSales/ProductCommissionsPanel';

const STATUS_BADGE: Record<string, string> = {
  pending: 'badge-warning',
  approved: 'badge-info',
  paid: 'badge-success',
  cancelled: 'badge-error',
  rejected: 'badge-error',
};

const shortDate = (iso: string): string => formatDate(iso, { year: 'numeric', month: 'short', day: 'numeric' });

const personName = (person?: { firstName: string; lastName: string } | null): string =>
  person ? `${person.firstName} ${person.lastName}` : '—';

/** «Vino por / se hizo» de la cita de una comisión. */
const visitOf = (commission: Commission) => cameForDone(summarizeVisit(
  commission.appointment?.interests,
  doneTreatments(commission.appointment?.appointmentServices),
));

/** De dónde sale el monto: la tasa sobre el precio, o el precio del tratamiento en una manual. */
const amountBasis = (commission: Commission): string => {
  const base = formatSoles(commission.baseAmount);
  if (commissionKind(commission) === 'manual') return `Precio del tratamiento: ${base}`;
  const rate = Number(commission.commissionRate);
  return rate > 0 ? `${(rate * 100).toFixed(1)}% de ${base}` : `Monto fijo · precio ${base}`;
};

const TreatmentCommissions = () => {
  const toast = useToast();
  const { user } = useAuth();
  const roleName = typeof user?.role === 'string' ? user.role : user?.role?.name;
  const isAdmin = roleName === Role.admin;
  const ids = useId();

  const [commissions, setCommissions] = useState<Commission[]>([]);
  const [selectedCommissions, setSelectedCommissions] = useState<Set<string>>(new Set());

  // Paginación
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(20);

  // Filtros
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [originFilter, setOriginFilter] = useState<'' | CommissionOrigin>('');
  const [salesPersonFilter, setSalesPersonFilter] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Datos auxiliares
  const [staff, setStaff] = useState<StaffUser[]>([]);
  const [summary, setSummary] = useState<CommissionsResponse['summary'] | null>(null);

  // Modales
  const [showAddModal, setShowAddModal] = useState(false);
  const [showApproveModal, setShowApproveModal] = useState(false);
  /** Comisión a pagar, o 'batch' para las seleccionadas. */
  const [payTarget, setPayTarget] = useState<Commission | 'batch' | null>(null);
  const [showBatchApproveConfirm, setShowBatchApproveConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [selectedCommission, setSelectedCommission] = useState<Commission | null>(null);
  const [actionNotes, setActionNotes] = useState('');
  /** Monto con el que se aprueba una comisión manual (administración puede corregirlo). */
  const [approveAmount, setApproveAmount] = useState('');
  const [approveAmountError, setApproveAmountError] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [paymentReference, setPaymentReference] = useState('');

  useEffect(() => {
    // Sólo administración filtra por persona: el resto ve sus propias comisiones.
    if (!isAdmin) return;
    usersService.getStaff().then(setStaff).catch(() => setStaff([]));
  }, [isAdmin]);

  // Lo que se pide al servidor. Cambia con la página, los filtros o al pulsar una acción (`reloadKey`).
  const [reloadKey, setReloadKey] = useState(0);
  const request = useMemo(() => {
    const filters: CommissionsFilters = { page, limit };
    if (statusFilter) filters.status = statusFilter;
    if (originFilter) filters.origin = originFilter;
    if (isAdmin && salesPersonFilter) filters.salesPersonId = salesPersonFilter;
    if (startDate) filters.startDate = startDate;
    if (endDate) filters.endDate = endDate;
    return { filters, reloadKey };
  }, [page, limit, statusFilter, originFilter, isAdmin, salesPersonFilter, startDate, endDate, reloadKey]);
  /** La última petición que terminó, y con qué error. */
  const [settled, setSettled] = useState<{ request: typeof request; error: string | null } | null>(null);
  const loading = settled?.request !== request;
  const error = settled?.request === request ? settled.error : null;
  const loadedOnce = settled !== null;
  const loadCommissions = () => setReloadKey(key => key + 1);

  useEffect(() => {
    let active = true;
    commissionsService.getAllCommissions(request.filters)
      .then((response) => {
        if (!active) return;
        setCommissions(response.data || []);
        setTotalPages(response.pagination?.totalPages || 1);
        setTotal(response.pagination?.total || 0);
        setSummary(response.summary || null);
        setSettled({ request, error: null });
      })
      .catch((err) => {
        if (!active) return;
        setCommissions([]);
        setTotalPages(1);
        setTotal(0);
        setSummary(null);
        setSettled({
          request,
          error: apiErrorMessage(err, 'No se pudieron cargar las comisiones. Revise su conexión y vuelva a intentarlo.'),
        });
      });
    return () => { active = false; };
  }, [request]);

  const hasFilters = !!(statusFilter || originFilter || salesPersonFilter || startDate || endDate);
  const clearFilters = () => {
    setStatusFilter('');
    setOriginFilter('');
    setSalesPersonFilter('');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  // Sólo se marcan las que tienen una acción en lote: pendientes ya liberadas
  // (aprobar) y aprobadas (pagar). Una que espera pago o asistencia no se marca.
  const selectable = commissions.filter(canSelect);
  const allSelected = selectable.length > 0 && selectable.every(c => selectedCommissions.has(c.id));

  const handleSelectCommission = (id: string) => {
    const newSelected = new Set(selectedCommissions);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedCommissions(newSelected);
  };

  const handleSelectAll = () => {
    if (selectable.length === 0) return;
    setSelectedCommissions(allSelected ? new Set() : new Set(selectable.map(c => c.id)));
  };

  const handleApprove = (commission: Commission) => {
    setSelectedCommission(commission);
    setActionNotes('');
    setApproveAmount(Number(commission.commissionAmount).toFixed(2));
    setApproveAmountError(null);
    setModalError(null);
    setShowApproveModal(true);
  };

  const confirmApprove = async () => {
    if (!selectedCommission) return;
    let correctedAmount: number | undefined;
    if (commissionKind(selectedCommission) === 'manual') {
      const parsed = parseCommissionAmount(approveAmount, Number(selectedCommission.baseAmount));
      if (!parsed.ok) {
        setApproveAmountError(parsed.error);
        document.getElementById(`${ids}-approve-amount`)?.focus();
        return;
      }
      correctedAmount = parsed.value;
    }
    setSaving(true);
    setModalError(null);
    try {
      await commissionsService.approveCommission(selectedCommission.id, actionNotes || undefined, correctedAmount);
      setShowApproveModal(false);
      toast.success('Comisión aprobada');
      loadCommissions();
    } catch (err) {
      setModalError(apiErrorMessage(err, 'No se pudo aprobar la comisión. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const handleBatchApprove = () => {
    setModalError(null);
    setShowBatchApproveConfirm(true);
  };

  const confirmBatchApprove = async () => {
    setSaving(true);
    setModalError(null);
    try {
      const result = await commissionsService.batchApprove(Array.from(selectedCommissions));
      setShowBatchApproveConfirm(false);
      setSelectedCommissions(new Set());
      toast.success(result.count === 1 ? '1 comisión aprobada' : `${result.count} comisiones aprobadas`);
      loadCommissions();
    } catch (err) {
      setModalError(apiErrorMessage(err, 'No se pudieron aprobar las comisiones. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const openPayModal = (target: Commission | 'batch') => {
    setPayTarget(target);
    setActionNotes('');
    setPaymentMethod('cash');
    setPaymentReference('');
    setModalError(null);
  };

  const confirmPay = async () => {
    if (!payTarget) return;
    setSaving(true);
    setModalError(null);
    try {
      if (payTarget === 'batch') {
        const result = await commissionsService.batchMarkAsPaid(
          Array.from(selectedCommissions),
          paymentMethod,
          paymentReference || undefined,
          actionNotes || undefined,
        );
        setSelectedCommissions(new Set());
        toast.success(result.count === 1 ? '1 comisión marcada como pagada' : `${result.count} comisiones marcadas como pagadas`);
      } else {
        await commissionsService.markAsPaid(payTarget.id, paymentMethod, paymentReference, actionNotes);
        toast.success('Comisión marcada como pagada');
      }
      setPayTarget(null);
      loadCommissions();
    } catch (err) {
      setModalError(apiErrorMessage(err, 'No se pudo registrar el pago. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const handleReject = (commission: Commission) => {
    setSelectedCommission(commission);
    setRejectionReason('');
    setModalError(null);
    setShowRejectModal(true);
  };

  const confirmReject = async () => {
    if (!selectedCommission) return;
    if (!rejectionReason.trim()) {
      setModalError('Escribe el motivo del rechazo.');
      return;
    }
    setSaving(true);
    setModalError(null);
    try {
      await commissionsService.rejectCommission(selectedCommission.id, rejectionReason);
      setShowRejectModal(false);
      toast.success('Comisión rechazada');
      loadCommissions();
    } catch (err) {
      setModalError(apiErrorMessage(err, 'No se pudo rechazar la comisión. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  /** Suma de las comisiones seleccionadas que están en la página. */
  const selectedTotal = commissions
    .filter(c => selectedCommissions.has(c.id))
    .reduce((sum, c) => sum + Number(c.commissionAmount || 0), 0);

  // ── Piezas que comparten la tabla (escritorio) y las tarjetas (celular) ──

  const renderCheckbox = (commission: Commission) => {
    const enabled = canSelect(commission);
    const reason = approveBlockedReason(commission) ?? 'Esta comisión ya no tiene acciones en lote';
    return (
      <input
        type="checkbox"
        className="commission-check"
        checked={selectedCommissions.has(commission.id)}
        disabled={!enabled}
        title={enabled ? undefined : reason}
        aria-label={`Seleccionar la comisión de ${personName(commission.salesPerson)}${enabled ? '' : ` (${reason})`}`}
        onChange={() => handleSelectCommission(commission.id)}
      />
    );
  };

  const renderKind = (commission: Commission) => {
    const kind = commissionKind(commission);
    return (
      <span className="commission-kind">
        <span className="commission-kind__service">{commission.service?.name || 'Sin servicio'}</span>
        <span className={`commission-kind__badge commission-kind__badge--${kind}`} title={COMMISSION_KIND_HINT[kind]}>
          {COMMISSION_KIND_LABEL[kind]}
        </span>
        {kind === 'manual' && commission.createdBy && commission.createdBy.id !== commission.salesPersonId && (
          <span className="commission-kind__meta">Registró: {personName(commission.createdBy)}</span>
        )}
        {kind === 'manual' && commission.notes && (
          <span className="commission-kind__meta commission-kind__note" title={commission.notes}>«{commission.notes}»</span>
        )}
      </span>
    );
  };

  const renderStatus = (commission: Commission) => {
    const waiting = waitingLabel(commission);
    return (
      <span className="commission-status">
        <span className={`badge ${STATUS_BADGE[commission.status] ?? 'badge-info'}`}>
          {commissionStatusLabel(commission.status)}
        </span>
        {waiting && (
          <span className="commission-waiting" title={approveBlockedReason(commission) ?? undefined}>
            <Clock size={12} aria-hidden="true" />
            {waiting}
          </span>
        )}
        {commission.status === 'paid' && commission.paidAt && (
          <span className="commission-kind__meta">Pagada el {shortDate(commission.paidAt)}</span>
        )}
        {commission.status === 'rejected' && commission.rejectionReason && (
          <span className="commission-kind__meta commission-kind__note" title={commission.rejectionReason}>
            Motivo: {commission.rejectionReason}
          </span>
        )}
      </span>
    );
  };

  const renderActions = (commission: Commission) => {
    const blocked = approveBlockedReason(commission);
    return (
      <span className="icon-btn-group">
        {commission.status === 'pending' && (
          <>
            <IconButton
              tone="success"
              icon={<Check size={16} strokeWidth={2.5} />}
              label="Aprobar comisión"
              onClick={() => handleApprove(commission)}
              disabled={blocked !== null}
              disabledReason={blocked ?? undefined}
            />
            <IconButton
              tone="danger"
              icon={<X size={16} strokeWidth={2.5} />}
              label="Rechazar comisión"
              onClick={() => handleReject(commission)}
            />
          </>
        )}
        {commission.status === 'approved' && (
          <IconButton
            tone="primary"
            icon={<Banknote size={16} strokeWidth={2} />}
            label="Marcar como pagada"
            onClick={() => openPayModal(commission)}
          />
        )}
      </span>
    );
  };

  const emptyMessage = hasFilters
    ? 'Ninguna comisión coincide con estos filtros. Cambie los filtros o límpielos para ver todas.'
    : isAdmin
      ? 'Todavía no hay comisiones. Nacen solas al atender la primera sesión de un tratamiento, para quien lo vendió (vendedores y personal de cabina, cada uno con su cuadro del paquete); un caso especial se registra con «Agregar comisión».'
      : 'Todavía no tiene comisiones. Aparecen solas cuando se atiende un tratamiento que usted vendió, al separar la cita o en cabina; un caso especial se registra con «Agregar comisión».';

  if (!loadedOnce) return <TableSkeleton rows={8} columns={7} />;

  const columnCount = isAdmin ? 8 : 5;
  const approving = selectedCommission;
  const approvingManual = !!approving && commissionKind(approving) === 'manual';
  const approvingBlocked = approving ? approveBlockedReason(approving) : null;

  return (
    <div className="commissions-page">
      <div className="page-header">
        <div>
          <h1>{isAdmin ? 'Gestión de Comisiones' : 'Mis comisiones'}</h1>
          <p className="subtitle">
            {isAdmin
              ? 'Apruebe y pague las comisiones del personal. Una comisión se puede aprobar cuando el paciente vino a su cita y pagó al menos una parte del tratamiento.'
              : 'Sus comisiones y en qué estado están. Se liberan cuando el paciente vino a su cita y pagó al menos una parte del tratamiento.'}
          </p>
        </div>
        <Button variant="primary" onClick={() => setShowAddModal(true)}>
          <Plus size={16} aria-hidden="true" /> Agregar comisión
        </Button>
      </div>

      {/* Summary Cards */}
      {summary && summary.totals && summary.totals.length > 0 && (
        <div className="summary-cards">
          {summary.totals.map((item) => (
            <div key={item.status} className={`summary-card summary-card--${item.status}`}>
              <div className="summary-label">{commissionStatusLabel(item.status)}</div>
              <div className="summary-value">{formatSoles(item.amount)}</div>
              <div className="summary-count">{item.count === 1 ? '1 comisión' : `${item.count} comisiones`}</div>
            </div>
          ))}
        </div>
      )}

      {/* Filters */}
      <div className="filters-container">
        <div className="filters-row">

          <div className="filter-group">
            <label className="field-label">Estado</label>
            <Select
              aria-label="Filtrar por estado"
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              options={[
                { value: '', label: 'Todos' },
                { value: 'pending', label: 'Pendiente' },
                { value: 'approved', label: 'Aprobada' },
                { value: 'paid', label: 'Pagada' },
                { value: 'rejected', label: 'Rechazada' },
                { value: 'cancelled', label: 'Cancelada' },
              ]}
            />
          </div>

          <div className="filter-group">
            <label className="field-label">Tipo</label>
            <Select
              aria-label="Filtrar por tipo de comisión"
              value={originFilter}
              onChange={(e) => { setOriginFilter(e.target.value as '' | CommissionOrigin); setPage(1); }}
              options={[
                { value: '', label: 'Todas' },
                { value: 'automatic', label: 'Automáticas' },
                { value: 'manual', label: 'Cabina (manuales)' },
              ]}
            />
          </div>

          {isAdmin && (
            <div className="filter-group">
              <label className="field-label">Persona</label>
              <Select
                aria-label="Filtrar por persona"
                value={salesPersonFilter}
                onChange={(e) => { setSalesPersonFilter(e.target.value); setPage(1); }}
                options={[
                  { value: '', label: 'Todas' },
                  ...staff.map((person) => ({ value: person.id, label: `${person.firstName} ${person.lastName}` })),
                ]}
              />
            </div>
          )}

          <div className="filter-group">
            <label className="field-label">Desde</label>
            <DatePicker
              value={startDate}
              onChange={(value) => { setStartDate(value); setPage(1); }}
              maxDate={new Date()}
              placeholder="Fecha inicio"
            />
          </div>

          <div className="filter-group">
            <label className="field-label">Hasta</label>
            <DatePicker
              value={endDate}
              onChange={(value) => { setEndDate(value); setPage(1); }}
              maxDate={new Date()}
              minDate={startDate ? parseLocalDate(startDate) : undefined}
              placeholder="Fecha fin"
            />
          </div>

          <button type="button" className="btn btn-secondary commissions-clear" onClick={clearFilters}>
            Limpiar filtros
          </button>

        </div>
      </div>

      {/* Batch Actions */}
      {isAdmin && selectedCommissions.size > 0 && (
        <div className="batch-actions">
          <span>{selectedCommissions.size} seleccionadas</span>
          <button className="btn btn-primary btn-sm" onClick={handleBatchApprove}>
            Aprobar seleccionadas
          </button>
          <button className="btn btn-success btn-sm" onClick={() => openPayModal('batch')}>
            Marcar como pagadas
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => setSelectedCommissions(new Set())}>
            Limpiar selección
          </button>
        </div>
      )}

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {/* Escritorio: tabla */}
      <div className="table-container commissions-desktop" aria-busy={loading}>
        <table className="commissions-table">
          <thead>
            <tr>
              {isAdmin && (
                <th>
                  <input
                    type="checkbox"
                    className="commission-check"
                    checked={allSelected}
                    disabled={selectable.length === 0}
                    aria-label="Seleccionar todas las que se pueden aprobar o pagar"
                    onChange={handleSelectAll}
                  />
                </th>
              )}
              {isAdmin && <th>Persona</th>}
              <th>Comisión por</th>
              <th>Paciente</th>
              <th>Cita</th>
              <th className="num">Comisión</th>
              <th>Estado</th>
              {isAdmin && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {commissions.length > 0 ? commissions.map((commission) => (
              <tr key={commission.id}>
                {isAdmin && <td>{renderCheckbox(commission)}</td>}
                {isAdmin && <td>{personName(commission.salesPerson)}</td>}
                <td>{renderKind(commission)}</td>
                <td>
                  {personName(commission.appointment?.patient)}
                  <span className="commission-kind__meta commission-date">
                    {shortDate(commission.appointment?.scheduledDate || commission.createdAt)}
                  </span>
                </td>
                <td><VisitSummaryLine visit={visitOf(commission)} /></td>
                <td className="num">
                  <span className="commission-amount">{formatSoles(commission.commissionAmount)}</span>
                  <span className="commission-kind__meta">{amountBasis(commission)}</span>
                </td>
                <td>{renderStatus(commission)}</td>
                {isAdmin && <td className="actions">{renderActions(commission)}</td>}
              </tr>
            )) : (
              <tr>
                <td colSpan={columnCount} className="commissions-empty">
                  {loading ? 'Cargando comisiones…' : error ? 'No se pudieron cargar las comisiones.' : emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Celular: una tarjeta por comisión */}
      <ul className="commission-cards" aria-busy={loading}>
        {commissions.length > 0 ? commissions.map((commission) => (
          <li key={commission.id} className="commission-card">
            <div className="commission-card__top">
              {isAdmin && renderCheckbox(commission)}
              <div className="commission-card__who">
                {isAdmin && <span className="commission-card__person">{personName(commission.salesPerson)}</span>}
                <span className="commission-card__patient">
                  Paciente: {personName(commission.appointment?.patient)} · {shortDate(commission.appointment?.scheduledDate || commission.createdAt)}
                </span>
              </div>
              <span className="commission-card__amount">
                <span className="commission-amount">{formatSoles(commission.commissionAmount)}</span>
              </span>
            </div>
            {renderKind(commission)}
            <VisitSummaryLine visit={visitOf(commission)} />
            <span className="commission-kind__meta">{amountBasis(commission)}</span>
            <div className="commission-card__bottom">
              {renderStatus(commission)}
              {isAdmin && renderActions(commission)}
            </div>
          </li>
        )) : (
          <li className="commissions-empty">
            {loading ? 'Cargando comisiones…' : error ? 'No se pudieron cargar las comisiones.' : emptyMessage}
          </li>
        )}
      </ul>

      <Pagination
        currentPage={page}
        totalPages={totalPages}
        onPageChange={setPage}
        totalItems={total}
        pageSize={limit}
        onPageSizeChange={(size) => { setLimit(size); setPage(1); }}
        itemLabel="comisiones"
      />

      {/* Agregar una comisión de cabina */}
      {showAddModal && (
        <AddCommissionModal
          onClose={() => setShowAddModal(false)}
          onCreated={() => {
            setShowAddModal(false);
            toast.success('Comisión registrada. Queda pendiente hasta que administración la apruebe.');
            loadCommissions();
          }}
        />
      )}

      {/* Aprobar */}
      <Modal
        isOpen={showApproveModal && !!approving}
        onClose={() => !saving && setShowApproveModal(false)}
        title="Aprobar comisión"
        size="small"
      >
        {approving && (
          <div className="commission-modal">
            <dl className="commission-modal__facts">
              <dt>Persona</dt>
              <dd>{personName(approving.salesPerson)}</dd>
              <dt>Tipo</dt>
              <dd>{COMMISSION_KIND_LABEL[commissionKind(approving)]}</dd>
              <dt>Cita</dt>
              <dd><VisitSummaryLine visit={visitOf(approving)} /></dd>
              {!approvingManual && (
                <>
                  <dt>Monto</dt>
                  <dd>{formatSoles(approving.commissionAmount)}</dd>
                </>
              )}
              {approvingManual && approving.createdBy && (
                <>
                  <dt>Registró</dt>
                  <dd>{personName(approving.createdBy)}</dd>
                </>
              )}
            </dl>
            {approvingManual && approving.notes && (
              <p className="commission-modal__note">
                <span className="commission-kind__meta">Qué se hizo en cabina</span>
                {approving.notes}
              </p>
            )}
            {approvingBlocked && (
              <div className="alert alert-warning" role="alert">{approvingBlocked}.</div>
            )}
            {approvingManual && (
              <div className="form-group">
                <label htmlFor={`${ids}-approve-amount`}>Monto a aprobar (S/)</label>
                <input
                  id={`${ids}-approve-amount`}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={approveAmount}
                  onChange={(e) => { setApproveAmount(e.target.value); setApproveAmountError(null); }}
                  aria-invalid={!!approveAmountError}
                  aria-describedby={`${ids}-approve-amount-hint`}
                />
                {approveAmountError && <span className="error-message" role="alert">{approveAmountError}</span>}
                <span className="commission-kind__meta" id={`${ids}-approve-amount-hint`}>
                  Lo escribió quien registró la comisión. Puede corregirlo: hasta {formatSoles(approving.baseAmount)},
                  el precio del tratamiento.
                </span>
              </div>
            )}
            <div className="form-group">
              <label htmlFor="commission-approve-notes">Notas (opcional)</label>
              <textarea id="commission-approve-notes" value={actionNotes} onChange={(e) => setActionNotes(e.target.value)} rows={3} />
              {approvingManual && (
                <span className="commission-kind__meta">Si escribe una nota, reemplaza la explicación de quien la registró.</span>
              )}
            </div>
            {modalError && <div className="alert alert-error" role="alert">{modalError}</div>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setShowApproveModal(false)} disabled={saving}>Cancelar</Button>
              <Button
                variant="primary"
                onClick={confirmApprove}
                isLoading={saving}
                disabled={saving || approvingBlocked !== null}
              >
                Aprobar comisión
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Aprobar las seleccionadas */}
      <ConfirmModal
        isOpen={showBatchApproveConfirm}
        title="Aprobar comisiones"
        variant="primary"
        message={`¿Aprobar las ${selectedCommissions.size} comisiones seleccionadas?`}
        details={<>Total: <strong>{formatSoles(selectedTotal)}</strong>. Sólo se aprueban las pendientes; las que ya estaban aprobadas quedan igual. Las de cabina se aprueban con el monto que tienen: para corregirlo, apruébelas una por una.</>}
        confirmLabel="Aprobar"
        loading={saving}
        loadingLabel="Aprobando..."
        error={modalError}
        onConfirm={confirmBatchApprove}
        onCancel={() => setShowBatchApproveConfirm(false)}
      />

      {/* Marcar como pagada: una o las seleccionadas */}
      <Modal
        isOpen={payTarget !== null}
        onClose={() => !saving && setPayTarget(null)}
        title={payTarget === 'batch' ? 'Marcar comisiones como pagadas' : 'Marcar comisión como pagada'}
        size="small"
      >
        {payTarget && (
          <div className="commission-modal">
            <dl className="commission-modal__facts">
              {payTarget === 'batch' ? (
                <>
                  <dt>Comisiones</dt>
                  <dd>{selectedCommissions.size}</dd>
                  <dt>Total</dt>
                  <dd>{formatSoles(selectedTotal)}</dd>
                </>
              ) : (
                <>
                  <dt>Persona</dt>
                  <dd>{personName(payTarget.salesPerson)}</dd>
                  <dt>Monto</dt>
                  <dd>{formatSoles(payTarget.commissionAmount)}</dd>
                </>
              )}
            </dl>
            <div className="form-group">
              <label htmlFor="commission-pay-method">Método de pago</label>
              <Select
                id="commission-pay-method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                options={[
                  { value: 'cash', label: 'Efectivo' },
                  { value: 'card', label: 'Tarjeta' },
                  { value: 'transfer', label: 'Transferencia' },
                  { value: 'yape', label: 'Yape' },
                  { value: 'plin', label: 'Plin' },
                ]}
              />
            </div>
            <div className="form-group">
              <label htmlFor="commission-pay-reference">Referencia (opcional)</label>
              <input
                id="commission-pay-reference"
                type="text"
                value={paymentReference}
                onChange={(e) => setPaymentReference(e.target.value)}
                placeholder="Número de operación, etc."
              />
            </div>
            <div className="form-group">
              <label htmlFor="commission-pay-notes">Notas (opcional)</label>
              <textarea id="commission-pay-notes" value={actionNotes} onChange={(e) => setActionNotes(e.target.value)} rows={3} />
            </div>
            {modalError && <div className="alert alert-error" role="alert">{modalError}</div>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setPayTarget(null)} disabled={saving}>Cancelar</Button>
              <Button variant="success" onClick={confirmPay} isLoading={saving} disabled={saving}>Registrar pago</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Rechazar */}
      <Modal
        isOpen={showRejectModal && !!selectedCommission}
        onClose={() => !saving && setShowRejectModal(false)}
        title="Rechazar comisión"
        size="small"
      >
        {selectedCommission && (
          <div className="commission-modal">
            <dl className="commission-modal__facts">
              <dt>Persona</dt>
              <dd>{personName(selectedCommission.salesPerson)}</dd>
              <dt>Monto</dt>
              <dd>{formatSoles(selectedCommission.commissionAmount)}</dd>
            </dl>
            <div className="form-group">
              <label htmlFor="commission-reject-reason">Motivo del rechazo</label>
              <textarea
                id="commission-reject-reason"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                rows={3}
                placeholder="Explica por qué se rechaza esta comisión"
                required
                aria-required="true"
              />
            </div>
            {modalError && <div className="alert alert-error" role="alert">{modalError}</div>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setShowRejectModal(false)} disabled={saving}>Cancelar</Button>
              <Button variant="danger" onClick={confirmReject} isLoading={saving} disabled={saving}>Rechazar comisión</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

type CommissionTab = 'treatments' | 'products';

const COMMISSION_TABS: { id: CommissionTab; label: string }[] = [
  { id: 'treatments', label: 'Tratamientos' },
  { id: 'products', label: 'Productos' },
];

/**
 * Comisiones de tratamientos y, para quien ve Ventas de productos, las de
 * productos en su propia pestaña: son otra regla (S/ por unidad) y otra tabla,
 * así que no se mezclan en la misma lista ni en los mismos totales.
 */
const CommissionsPage = () => {
  const { user, modules } = useAuth();
  const roleName = typeof user?.role === 'string' ? user.role : user?.role?.name;
  const isAdmin = roleName === Role.admin;
  const [tab, setTab] = useState<CommissionTab>('treatments');

  if (!modules.productSales.view) return <TreatmentCommissions />;

  return (
    <>
      <div className="commission-tabs" role="tablist" aria-label="Qué comisiones ver">
        {COMMISSION_TABS.map(t => (
          <button
            key={t.id} type="button" role="tab" id={`commission-tab-${t.id}`} aria-selected={tab === t.id}
            aria-controls="commission-tabpanel" className={`commission-tab${tab === t.id ? ' is-active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id="commission-tabpanel" role="tabpanel" aria-labelledby={`commission-tab-${tab}`}>
        {tab === 'treatments' ? <TreatmentCommissions /> : (
          <div className="commissions-page">
            <div className="page-header">
              <div>
                <h1>{isAdmin ? 'Comisiones por productos' : 'Mis comisiones por productos'}</h1>
              </div>
            </div>
            <ProductCommissionsPanel isAdmin={isAdmin} />
          </div>
        )}
      </div>
    </>
  );
};

export default CommissionsPage;
