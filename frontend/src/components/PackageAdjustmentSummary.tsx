import React from 'react';
import type { ConclusionSummary } from '../services/serviceInstances.service';
import { noCreditExplanation, removedSessionLine, soles } from '../utils/conclusionSummary';

interface Props {
  summary: ConclusionSummary;
  /** La comisión es información interna: sólo la ven administración y ventas. */
  showCommissionNote: boolean;
}

const row: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', gap: 12,
  fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', padding: '3px 0',
};
const value: React.CSSProperties = { fontWeight: 600, color: 'var(--color-text-primary)', whiteSpace: 'nowrap' };

/**
 * Resumen en soles de lo que hace una conclusión, antes de confirmarla. Sale
 * entero de la vista previa del servidor: aquí no hay ningún campo editable ni
 * ninguna cuenta.
 */
export const PackageAdjustmentSummary: React.FC<Props> = ({ summary, showCommissionNote }) => {
  const { paymentOrder } = summary;
  const priceDrops = summary.finalPriceAfter < summary.finalPriceBefore;
  const hasCredit = summary.creditAmount > 0;
  const orderGetsCancelled = paymentOrder?.statusAfter === 'cancelled' && paymentOrder.statusBefore !== 'cancelled';
  const packageName = summary.packageLabel ? `${summary.serviceName} ${summary.packageLabel}` : summary.serviceName;

  return (
    <div data-testid="package-adjustment-summary">
      <div style={{
        padding: 'var(--spacing-sm) var(--spacing-md)', background: 'var(--color-bg-secondary)',
        border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-md)',
      }}>
        <div style={{ fontWeight: 700, color: 'var(--color-text-primary)', marginBottom: 6 }}>
          {packageName}
          <span style={{ fontWeight: 500, color: 'var(--color-text-tertiary)', fontSize: 'var(--font-size-xs)' }}>
            {' '}· {summary.attendedSessions} de {summary.totalSessions} sesiones realizadas
          </span>
        </div>

        <div style={row}>
          <span>Sesiones realizadas: {summary.attendedSessions} × {soles(summary.unitPrice)}</span>
          <span style={value}>{soles(summary.consumedValue)}</span>
        </div>
        {summary.unitPriceSource === 'backfill' && summary.attendedSessions > 0 && (
          <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 4 }}>
            Precio por sesión tomado del catálogo actual (la venta es anterior a ese registro).
          </div>
        )}
        <div style={row}>
          <span>Precio del tratamiento</span>
          <span style={value}>
            {priceDrops ? `${soles(summary.finalPriceBefore)} → ${soles(summary.finalPriceAfter)}` : soles(summary.finalPriceBefore)}
          </span>
        </div>
        {paymentOrder && paymentOrder.statusBefore !== 'cancelled' && (
          <>
            <div style={row}>
              <span>Pagado de la orden</span>
              <span style={value}>{soles(paymentOrder.paidNet)}</span>
            </div>
            {(paymentOrder.debtBefore > 0 || paymentOrder.debtAfter > 0) && (
              <div style={row}>
                <span>Deuda de la orden</span>
                <span style={value}>
                  {paymentOrder.debtBefore !== paymentOrder.debtAfter
                    ? `${soles(paymentOrder.debtBefore)} → ${soles(paymentOrder.debtAfter)}`
                    : soles(paymentOrder.debtAfter)}
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {/* El resultado en dinero */}
      <div style={{
        padding: 'var(--spacing-md)', borderRadius: 'var(--radius-lg)', marginBottom: 'var(--spacing-md)',
        background: hasCredit ? 'var(--color-success-alpha-10)' : 'var(--color-bg-secondary)',
        border: `1.5px solid ${hasCredit ? 'var(--color-success)' : 'var(--color-border-primary)'}`,
      }}>
        {hasCredit ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontWeight: 700, color: 'var(--color-success-dark)' }}>
              <span>Pasa a saldo a favor</span>
              <span>{soles(summary.creditAmount)}</span>
            </div>
            <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', marginTop: 4, lineHeight: 1.5 }}>
              Saldo a favor del paciente: {soles(summary.balanceBefore)} → {soles(summary.balanceAfter)}. El dinero queda
              como saldo a favor. Para entregarlo en efectivo, Yape, Plin o transferencia use «Devolver dinero al
              paciente» en la tarjeta de saldo.
            </div>
          </>
        ) : (
          <>
            <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>No hay monto por devolver</div>
            <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', marginTop: 4, lineHeight: 1.5 }}>
              {noCreditExplanation(summary)}
            </div>
          </>
        )}
        {orderGetsCancelled && (
          <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', marginTop: 6, lineHeight: 1.5 }}>
            La orden de pago queda en {soles(0)} y se cancela. Sus pagos no se anulan.
          </div>
        )}
      </div>

      {/* Lo que pasa con las sesiones que quedaban */}
      {summary.removedSessions.length > 0 && (
        <ul style={{ margin: '0 0 var(--spacing-md)', paddingLeft: 18, fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
          {summary.removedSessions.map((session) => (
            <li key={`${session.appointmentId}-${session.sessionNumber}`}>{removedSessionLine(session)}</li>
          ))}
        </ul>
      )}

      {showCommissionNote && summary.hasCommission && (
        <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginBottom: 'var(--spacing-md)' }}>
          La comisión del vendedor no cambia.
        </div>
      )}

      {summary.blockers.map((blocker) => (
        <div key={blocker} className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>{blocker}</div>
      ))}
    </div>
  );
};
