import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Banknote, Check, X } from 'lucide-react';
import { Button } from '../Button';
import { ConfirmModal } from '../ConfirmModal';
import { Modal } from '../Modal';
import { Pagination } from '../Pagination';
import { Select } from '../Select';
import { IconButton } from '../ui/IconButton';
import { TableSkeleton } from '../ui/Skeleton';
import { useToast } from '../../contexts/ToastContext';
import {
  PRODUCT_COMMISSION_STATUS_LABELS,
  productSalesService,
  type ProductCommission,
  type ProductCommissionList,
  type ProductCommissionStatus,
  type ProductSeller,
} from '../../services/productSales.service';
import { apiErrorMessage } from '../../utils/apiError';
import { formatDate, getLocalDateString } from '../../utils/dateUtils';
import { formatSoles } from '../../utils/money';

interface Props {
  isAdmin: boolean;
}

const PAGE_SIZE = 50;
const STATUSES: ProductCommissionStatus[] = ['pending', 'approved', 'paid', 'rejected', 'cancelled'];
const BADGE: Record<ProductCommissionStatus, string> = {
  pending: 'badge-warning',
  approved: 'badge-info',
  paid: 'badge-success',
  cancelled: 'badge-error',
  rejected: 'badge-error',
};
const CANCEL_REASONS: Record<string, string> = { sale_voided: 'se anuló la venta' };

const shortDate = (iso: string) => formatDate(iso, { year: 'numeric', month: 'short', day: 'numeric' });
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

type Pending = { kind: 'approve' | 'pay'; ids: string[]; amount: number } | null;

/**
 * Comisiones por productos vendidos (S/ por unidad, nacen pendientes al vender).
 * Van aparte de las de tratamientos: otra regla y otra tabla. Administración
 * las aprueba, paga o rechaza; el resto ve las suyas.
 */
export function ProductCommissionsPanel({ isAdmin }: Props) {
  const toast = useToast();
  const [list, setList] = useState<ProductCommissionList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'' | ProductCommissionStatus>('');
  const [sellerId, setSellerId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sellers, setSellers] = useState<ProductSeller[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [pending, setPending] = useState<Pending>(null);
  const [rejecting, setRejecting] = useState<ProductCommission | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    productSalesService.getSellers()
      .then(s => { if (!cancelled) setSellers(s); })
      .catch(() => { /* sin filtro por persona */ });
    return () => { cancelled = true; };
  }, [isAdmin]);

  useEffect(() => {
    let cancelled = false;
    const [start, end] = from && to && from > to ? [to, from] : [from, to];
    productSalesService.listCommissions({
      page, limit: PAGE_SIZE, status: status || undefined,
      sellerId: isAdmin && sellerId ? sellerId : undefined, from: start || undefined, to: end || undefined,
    })
      .then(res => {
        if (cancelled) return;
        setList(res);
        setError(null);
        // Lo seleccionado que ya no está en la página (o cambió de estado) se suelta.
        setSelected(prev => new Set(res.data.filter(c => prev.has(c.id) && (c.status === 'pending' || c.status === 'approved')).map(c => c.id)));
      })
      .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudieron cargar las comisiones por productos. Recarga la página.')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, status, sellerId, from, to, isAdmin, reloadKey]);

  const rows = useMemo(() => list?.data ?? [], [list]);
  const selectable = rows.filter(c => c.status === 'pending' || c.status === 'approved');
  const chosen = rows.filter(c => selected.has(c.id));
  const chosenPending = chosen.filter(c => c.status === 'pending');
  const chosenApproved = chosen.filter(c => c.status === 'approved');
  const allSelected = selectable.length > 0 && selectable.every(c => selected.has(c.id));
  const filtered = Boolean(status || sellerId || from || to);
  const reload = () => setReloadKey(k => k + 1);
  const sum = (items: ProductCommission[]) => items.reduce((s, c) => s + c.amount, 0);

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const runAdvance = async () => {
    if (!pending) return;
    setSaving(true);
    setModalError(null);
    try {
      const count = pending.kind === 'approve'
        ? await productSalesService.approveCommissions(pending.ids)
        : await productSalesService.payCommissions(pending.ids);
      toast.success(pending.kind === 'approve' ? `${count} comisión(es) aprobada(s)` : `${count} comisión(es) marcada(s) como pagada(s)`);
      setPending(null);
      setSelected(new Set());
      reload();
    } catch (err) {
      // 409: alguien las cambió mientras tanto. Se recarga para ver cómo quedaron.
      setModalError(apiErrorMessage(err, 'No se pudieron actualizar las comisiones. Recarga la lista e intenta de nuevo.'));
      reload();
    } finally {
      setSaving(false);
    }
  };

  const runReject = async () => {
    if (!rejecting) return;
    if (!rejectReason.trim()) {
      setModalError('Escribe por qué se rechaza la comisión.');
      return;
    }
    setSaving(true);
    setModalError(null);
    try {
      await productSalesService.rejectCommission(rejecting.id, rejectReason.trim());
      toast.success('Comisión rechazada');
      setRejecting(null);
      reload();
    } catch (err) {
      setModalError(apiErrorMessage(err, 'No se pudo rechazar la comisión. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const ask = (kind: 'approve' | 'pay', items: ProductCommission[]) => {
    setModalError(null);
    setPending({ kind, ids: items.map(c => c.id), amount: sum(items) });
  };

  const today = getLocalDateString();
  const totals = list?.totals ?? {};

  return (
    <div className="product-commissions">
      <p className="sale-hint">
        {isAdmin
          ? 'Cada producto vendido paga al vendedor un monto fijo por unidad (Configuración). Nacen pendientes al vender; si la venta se anula, la pendiente se cancela sola.'
          : 'Lo que ganas por los productos que vendes: un monto fijo por unidad. Nacen pendientes al vender y administración las aprueba y paga.'}
      </p>

      <div className="summary-cards">
        {STATUSES.filter(s => totals[s]).map(s => (
          <div key={s} className={`summary-card summary-card--${s}`}>
            <div className="summary-label">{PRODUCT_COMMISSION_STATUS_LABELS[s]}</div>
            <div className="summary-value">{formatSoles(totals[s]?.amount ?? 0)}</div>
            <div className="summary-count">{totals[s]?.count === 1 ? '1 comisión' : `${totals[s]?.count ?? 0} comisiones`}</div>
          </div>
        ))}
      </div>

      <div className="filters-container">
        <div className="filters-row">
          <div className="filter-group">
            <span className="field-label">Estado</span>
            <Select
              aria-label="Filtrar por estado" value={status}
              onChange={(e) => { setStatus(e.target.value as '' | ProductCommissionStatus); setPage(1); }}
              options={[{ value: '', label: 'Todos' }, ...STATUSES.map(s => ({ value: s, label: PRODUCT_COMMISSION_STATUS_LABELS[s] }))]}
            />
          </div>
          {isAdmin && sellers.length > 0 && (
            <div className="filter-group">
              <span className="field-label">Persona</span>
              <Select
                aria-label="Filtrar por persona" value={sellerId}
                onChange={(e) => { setSellerId(e.target.value); setPage(1); }}
                options={[{ value: '', label: 'Todas' }, ...sellers.map(s => ({ value: s.id, label: fullName(s) }))]}
              />
            </div>
          )}
          <label className="filter-group" htmlFor="pc-from">
            <span className="field-label">Desde</span>
            <input id="pc-from" type="date" className="filter-select-modern" value={from} max={to || today} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          </label>
          <label className="filter-group" htmlFor="pc-to">
            <span className="field-label">Hasta</span>
            <input id="pc-to" type="date" className="filter-select-modern" value={to} min={from || undefined} max={today} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </label>
          {filtered && (
            <button type="button" className="btn btn-secondary" onClick={() => { setStatus(''); setSellerId(''); setFrom(''); setTo(''); setPage(1); }}>
              Limpiar filtros
            </button>
          )}
        </div>
      </div>

      {isAdmin && chosen.length > 0 && (
        <div className="batch-actions">
          <span>{chosen.length} seleccionada(s)</span>
          {chosenPending.length > 0 && (
            <Button size="small" variant="primary" onClick={() => ask('approve', chosenPending)}>
              Aprobar {chosenPending.length} pendiente(s)
            </Button>
          )}
          {chosenApproved.length > 0 && (
            <Button size="small" variant="success" onClick={() => ask('pay', chosenApproved)}>
              Marcar {chosenApproved.length} como pagada(s)
            </Button>
          )}
          <Button size="small" variant="secondary" onClick={() => setSelected(new Set())}>Limpiar selección</Button>
        </div>
      )}

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {loading && !list ? <TableSkeleton rows={6} columns={6} /> : rows.length === 0 ? (
        <div className="sale-empty">
          {filtered
            ? 'Ninguna comisión por productos coincide con estos filtros. Cámbialos o límpialos para ver todas.'
            : isAdmin
              ? 'Todavía no hay comisiones por productos. Nacen solas al registrar una venta en Ventas.'
              : 'Todavía no tienes comisiones por productos. Nacen solas cuando registras una venta en Ventas.'}
        </div>
      ) : (
        <div className="table-container" aria-busy={loading}>
          <table className="table product-commissions-table">
            <thead>
              <tr>
                {isAdmin && (
                  <th>
                    <input
                      type="checkbox" className="commission-check" checked={allSelected} disabled={selectable.length === 0}
                      aria-label="Seleccionar todas las que se pueden aprobar o pagar"
                      onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map(c => c.id)))}
                    />
                  </th>
                )}
                {isAdmin && <th>Persona</th>}
                <th>Producto</th>
                <th>Venta</th>
                <th className="sale-num">Comisión</th>
                <th>Estado</th>
                {isAdmin && <th>Acciones</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(c => {
                const canSelect = c.status === 'pending' || c.status === 'approved';
                return (
                  <tr key={c.id}>
                    {isAdmin && (
                      <td>
                        <input
                          type="checkbox" className="commission-check" checked={selected.has(c.id)} disabled={!canSelect}
                          aria-label={`Seleccionar la comisión de ${fullName(c.seller)} por ${c.product.name}`}
                          onChange={() => toggle(c.id)}
                        />
                      </td>
                    )}
                    {isAdmin && <td>{fullName(c.seller)}</td>}
                    <td>
                      <span className="sale-cart__name">{c.product.name}</span>
                      <span className="sale-muted">{c.quantity} × {formatSoles(c.amountPerUnit)}</span>
                    </td>
                    <td>
                      <Link to={`/product-sales/${c.sale.id}`}>{c.sale.number}</Link>
                      <span className="sale-muted">
                        {shortDate(c.sale.createdAt)}{c.sale.voidedAt && ' · anulada'}
                      </span>
                    </td>
                    <td className="sale-num"><strong>{formatSoles(c.amount)}</strong></td>
                    <td>
                      <span className={`badge ${BADGE[c.status]}`}>{PRODUCT_COMMISSION_STATUS_LABELS[c.status]}</span>
                      {c.status === 'paid' && c.paidAt && <span className="sale-muted">Pagada el {shortDate(c.paidAt)}</span>}
                      {c.status === 'rejected' && c.rejectionReason && <span className="sale-muted">Motivo: {c.rejectionReason}</span>}
                      {c.status === 'cancelled' && c.systemCancelReason && (
                        <span className="sale-muted">Cancelada: {CANCEL_REASONS[c.systemCancelReason] ?? c.systemCancelReason}</span>
                      )}
                    </td>
                    {isAdmin && (
                      <td>
                        <span className="icon-btn-group">
                          {c.status === 'pending' && (
                            <IconButton tone="success" icon={<Check size={16} strokeWidth={2.5} />} label="Aprobar comisión" onClick={() => ask('approve', [c])} />
                          )}
                          {c.status === 'approved' && (
                            <IconButton tone="primary" icon={<Banknote size={16} strokeWidth={2} />} label="Marcar como pagada" onClick={() => ask('pay', [c])} />
                          )}
                          {(c.status === 'pending' || c.status === 'approved') && (
                            <IconButton
                              tone="danger" icon={<X size={16} strokeWidth={2.5} />} label="Rechazar comisión"
                              onClick={() => { setModalError(null); setRejectReason(''); setRejecting(c); }}
                            />
                          )}
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {list && list.totalPages > 1 && (
        <Pagination currentPage={page} totalPages={list.totalPages} onPageChange={setPage} totalItems={list.total} pageSize={PAGE_SIZE} itemLabel="comisiones" />
      )}

      <ConfirmModal
        isOpen={pending !== null}
        title={pending?.kind === 'approve' ? 'Aprobar comisiones por productos' : 'Marcar como pagadas'}
        message={pending?.kind === 'approve'
          ? `Se aprueban ${pending.ids.length} comisión(es) por ${formatSoles(pending.amount)}.`
          : `Se marcan ${pending?.ids.length ?? 0} comisión(es) por ${formatSoles(pending?.amount ?? 0)} como pagadas.`}
        details={pending?.kind === 'approve'
          ? 'Una venta con su comisión aprobada ya no se puede anular.'
          : 'Hazlo solo cuando el dinero ya se entregó a cada persona.'}
        confirmLabel={pending?.kind === 'approve' ? 'Aprobar' : 'Marcar como pagadas'}
        variant="primary"
        loading={saving}
        error={modalError}
        onConfirm={() => { void runAdvance(); }}
        onCancel={() => setPending(null)}
      />

      <Modal isOpen={rejecting !== null} onClose={() => { if (!saving) setRejecting(null); }} title="Rechazar comisión" size="small">
        {rejecting && (
          <div className="sale-void">
            <p>
              Comisión de <strong>{fullName(rejecting.seller)}</strong> por {rejecting.product.name} ({formatSoles(rejecting.amount)},
              venta {rejecting.sale.number}). La venta no cambia.
            </p>
            <label htmlFor="pc-reject-reason" className="sale-field">
              <span className="field-label">Motivo *</span>
              <textarea
                id="pc-reject-reason" className="form-input" rows={3} maxLength={500} value={rejectReason}
                onChange={(e) => { setRejectReason(e.target.value); setModalError(null); }} disabled={saving} autoFocus
              />
            </label>
            {modalError && <div className="alert alert-error" role="alert">{modalError}</div>}
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setRejecting(null)} disabled={saving}>Volver</Button>
              <Button variant="danger" onClick={() => { void runReject(); }} disabled={saving}>
                {saving ? 'Rechazando...' : 'Rechazar comisión'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
