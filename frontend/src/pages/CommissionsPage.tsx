import { useState, useEffect } from 'react';
import { Role } from '../types';
import { DatePicker } from '../components/DatePicker';
import commissionsService, { Commission, CommissionsFilters } from '../services/commissions.service';
import { usersService } from '../services/users.service';
import '../styles/commissions-page.css';
import { TableSkeleton } from '../components/ui/Skeleton';
import { Pagination } from '../components/Pagination';
import { Select } from '../components/Select';
import { IconButton } from '../components/ui/IconButton';
import { Check, X, Banknote } from 'lucide-react';
import { Modal } from '../components/Modal';
import { ConfirmModal } from '../components/ConfirmModal';
import { Button } from '../components/Button';
import { useToast } from '../contexts/ToastContext';
import { apiErrorMessage } from '../utils/apiError';

const CommissionsPage = () => {
  const toast = useToast();
  const [commissions, setCommissions] = useState<Commission[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCommissions, setSelectedCommissions] = useState<Set<string>>(new Set());

  // Paginación
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(20);

  // Filtros
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [salesPersonFilter, setSalesPersonFilter] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Datos auxiliares
  const [salesPersons, setSalesPersons] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);

  // Modal states
  const [showApproveModal, setShowApproveModal] = useState(false);
  /** Comisión a pagar, o 'batch' para las seleccionadas. */
  const [payTarget, setPayTarget] = useState<Commission | 'batch' | null>(null);
  const [showBatchApproveConfirm, setShowBatchApproveConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [selectedCommission, setSelectedCommission] = useState<Commission | null>(null);
  const [actionNotes, setActionNotes] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [paymentReference, setPaymentReference] = useState('');

  useEffect(() => {
    loadSalesPersons();
  }, []);

  useEffect(() => {
    loadCommissions();
  }, [page, limit, statusFilter, salesPersonFilter, startDate, endDate]);

  const loadSalesPersons = async () => {
    try {
      const users = await usersService.getAllUsers({ roleName: Role.sales });
      setSalesPersons(users);
    } catch (err) {
      console.error('Error loading sales persons:', err);
    }
  };

  const loadCommissions = async () => {
    try {
      setLoading(true);
      setError(null);

      const filters: CommissionsFilters = {
        page,
        limit,
      };

      if (statusFilter) filters.status = statusFilter;
      if (salesPersonFilter) filters.salesPersonId = salesPersonFilter;
      if (startDate) filters.startDate = startDate;
      if (endDate) filters.endDate = endDate;

      const response = await commissionsService.getAllCommissions(filters);
      setCommissions(response.data || []);
      setTotalPages(response.pagination?.totalPages || 1);
      setTotal(response.pagination?.total || 0);
      setSummary(response.summary || null);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Error al cargar comisiones');
      setCommissions([]);
      setTotalPages(1);
      setTotal(0);
      setSummary(null);
    } finally {
      setLoading(false);
    }
  };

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
    if (!commissions || commissions.length === 0) return;
    if (selectedCommissions.size === commissions.length) {
      setSelectedCommissions(new Set());
    } else {
      setSelectedCommissions(new Set(commissions.map(c => c.id)));
    }
  };

  const handleApprove = (commission: Commission) => {
    setSelectedCommission(commission);
    setActionNotes('');
    setModalError(null);
    setShowApproveModal(true);
  };

  const confirmApprove = async () => {
    if (!selectedCommission) return;
    setSaving(true);
    setModalError(null);
    try {
      await commissionsService.approveCommission(selectedCommission.id, actionNotes);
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

  const getStatusBadgeClass = (status: string) => {
    switch (status) {
      case 'pending':
        return 'badge-warning';
      case 'approved':
        return 'badge-info';
      case 'paid':
        return 'badge-success';
      case 'cancelled':
      case 'rejected':
        return 'badge-danger';
      default:
        return 'badge-secondary';
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case 'pending':
        return 'Pendiente';
      case 'approved':
        return 'Aprobada';
      case 'paid':
        return 'Pagada';
      case 'cancelled':
        return 'Cancelada';
      case 'rejected':
        return 'Rechazada';
      default:
        return status;
    }
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('es-PE', {
      style: 'currency',
      currency: 'PEN',
    }).format(amount);
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('es-PE', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  if (loading && commissions.length === 0) return <TableSkeleton rows={8} columns={7} />;

  return (
    <div className="commissions-page">
      <div className="page-header">
        <div>
          <h1>Gestión de Comisiones</h1>
          <p className="subtitle">Administra las comisiones de los vendedores</p>
        </div>
      </div>

      {/* Summary Cards */}
      {summary && summary.totals && summary.totals.length > 0 && (
        <div className="summary-cards">
          {summary.totals.map((item: any) => (
            <div key={item.status} className={`summary-card summary-card--${item.status}`}>
              <div className="summary-label">{getStatusText(item.status)}</div>
              <div className="summary-value">{formatCurrency(item.amount)}</div>
              <div className="summary-count">{item.count} comisiones</div>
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
            <label className="field-label">Vendedor</label>
            <Select
              aria-label="Filtrar por vendedor"
              value={salesPersonFilter}
              onChange={(e) => { setSalesPersonFilter(e.target.value); setPage(1); }}
              options={[
                { value: '', label: 'Todos' },
                ...(salesPersons ?? []).map((person) => ({ value: person.id, label: `${person.firstName} ${person.lastName}` })),
              ]}
            />
          </div>

          <div className="filter-group">
            <label className="field-label">Desde</label>
            <DatePicker
              value={startDate}
              onChange={setStartDate}
              maxDate={new Date()}
              placeholder="Fecha inicio"
            />
          </div>

          <div className="filter-group">
            <label className="field-label">Hasta</label>
            <DatePicker
              value={endDate}
              onChange={setEndDate}
              maxDate={new Date()}
              minDate={startDate ? new Date(startDate + 'T12:00:00') : undefined}
              placeholder="Fecha fin"
            />
          </div>

          <button
            className="btn btn-secondary"
            style={{ alignSelf: 'flex-end' }}
            onClick={() => {
              setStatusFilter('');
              setSalesPersonFilter('');
              setStartDate('');
              setEndDate('');
            }}
          >
            Limpiar filtros
          </button>

        </div>
      </div>

      {/* Batch Actions */}
      {selectedCommissions.size > 0 && (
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

      {error && <div className="alert alert-error">{error}</div>}

      {/* Commissions Table */}
      <div className="table-container">
        <table className="commissions-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={selectedCommissions.size === commissions.length && commissions.length > 0}
                  onChange={handleSelectAll}
                />
              </th>
              <th>Vendedor</th>
              <th>Servicio</th>
              <th>Paciente</th>
              <th>Fecha Cita</th>
              <th>Estado Cita</th>
              <th>Base</th>
              <th>Tasa</th>
              <th>Comisión</th>
              <th>Estado</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {commissions && commissions.length > 0 ? commissions.map((commission) => (
              <tr key={commission.id}>
                <td>
                  <input
                    type="checkbox"
                    checked={selectedCommissions.has(commission.id)}
                    onChange={() => handleSelectCommission(commission.id)}
                  />
                </td>
                <td>
                  {commission.salesPerson?.firstName} {commission.salesPerson?.lastName}
                </td>
                <td>{commission.service?.name || '-'}</td>
                <td>
                  {commission.appointment?.patient.firstName}{' '}
                  {commission.appointment?.patient.lastName}
                </td>
                <td>{formatDate(commission.appointment?.scheduledDate || commission.createdAt)}</td>
                <td>
                  <span className={`badge ${commission.appointment?.status === 'attended' ? 'badge-success' : 'badge-warning'}`}>
                    {commission.appointment?.status === 'attended' ? 'Atendida' : commission.appointment?.status || 'N/A'}
                  </span>
                </td>
                <td>{formatCurrency(commission.baseAmount)}</td>
                <td>{(commission.commissionRate * 100).toFixed(1)}%</td>
                <td className="amount">{formatCurrency(commission.commissionAmount)}</td>
                <td>
                  <span className={`badge ${getStatusBadgeClass(commission.status)}`}>
                    {getStatusText(commission.status)}
                  </span>
                </td>
                <td className="actions">
                  <span className="icon-btn-group">
                    {commission.status === 'pending' && (
                      <>
                        <IconButton
                          tone="success"
                          icon={<Check size={16} strokeWidth={2.5} />}
                          label="Aprobar comisión"
                          onClick={() => handleApprove(commission)}
                          disabled={commission.appointment?.status !== 'attended'}
                          disabledReason="Se puede aprobar cuando la cita esté atendida"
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
                  {commission.status === 'paid' && commission.paidAt && (
                    <small className="text-muted">
                      Pagada: {formatDate(commission.paidAt)}
                    </small>
                  )}
                </td>
              </tr>
            )) : (
              <tr>
                <td colSpan={11} style={{ textAlign: 'center', padding: '2rem' }}>
                  {loading ? 'Cargando...' : 'No hay comisiones para mostrar'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        currentPage={page}
        totalPages={totalPages}
        onPageChange={setPage}
        totalItems={total}
        pageSize={limit}
        onPageSizeChange={(size) => { setLimit(size); setPage(1); }}
        itemLabel="comisiones"
      />

      {/* Aprobar */}
      <Modal
        isOpen={showApproveModal && !!selectedCommission}
        onClose={() => !saving && setShowApproveModal(false)}
        title="Aprobar comisión"
        size="small"
      >
        {selectedCommission && (
          <div className="commission-modal">
            <dl className="commission-modal__facts">
              <dt>Vendedor</dt>
              <dd>{selectedCommission.salesPerson?.firstName} {selectedCommission.salesPerson?.lastName}</dd>
              <dt>Monto</dt>
              <dd>{formatCurrency(selectedCommission.commissionAmount)}</dd>
            </dl>
            {selectedCommission.appointment?.status !== 'attended' && (
              <div className="alert alert-warning" role="alert">
                La cita de esta comisión todavía no está atendida. Se podrá aprobar cuando el paciente asista.
              </div>
            )}
            <div className="form-group">
              <label htmlFor="commission-approve-notes">Notas (opcional)</label>
              <textarea id="commission-approve-notes" value={actionNotes} onChange={(e) => setActionNotes(e.target.value)} rows={3} />
            </div>
            {modalError && <div className="alert alert-error" role="alert">{modalError}</div>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setShowApproveModal(false)} disabled={saving}>Cancelar</Button>
              <Button
                variant="primary"
                onClick={confirmApprove}
                isLoading={saving}
                disabled={saving || selectedCommission.appointment?.status !== 'attended'}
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
        details={<>Total: <strong>{formatCurrency(selectedTotal)}</strong>. Las que no estén pendientes o cuya cita no esté atendida no se aprueban.</>}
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
                  <dd>{formatCurrency(selectedTotal)}</dd>
                </>
              ) : (
                <>
                  <dt>Vendedor</dt>
                  <dd>{payTarget.salesPerson?.firstName} {payTarget.salesPerson?.lastName}</dd>
                  <dt>Monto</dt>
                  <dd>{formatCurrency(payTarget.commissionAmount)}</dd>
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
              <dt>Vendedor</dt>
              <dd>{selectedCommission.salesPerson?.firstName} {selectedCommission.salesPerson?.lastName}</dd>
              <dt>Monto</dt>
              <dd>{formatCurrency(selectedCommission.commissionAmount)}</dd>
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

export default CommissionsPage;
