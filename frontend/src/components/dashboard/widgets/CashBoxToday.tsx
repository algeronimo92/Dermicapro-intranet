import React from 'react';
import { useNavigate } from 'react-router-dom';
import { CashBoxDay } from '../../../types/dashboard.types';
import { paymentMethodLabel } from '../../../utils/paymentMethods';
import { CashBoxProducts } from './CashBoxProducts';

interface Props {
  cash: CashBoxDay;
}

const cell: React.CSSProperties = { padding: '6px 10px', fontSize: 'var(--font-size-sm)', textAlign: 'right', whiteSpace: 'nowrap' };
const head: React.CSSProperties = {
  ...cell, fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-tertiary)',
  textTransform: 'uppercase', letterSpacing: '0.04em',
};

/** La caja se cuadra al céntimo: aquí no se redondea a soles enteros como en los gráficos. */
const formatPEN = (amount: number): string =>
  `S/ ${amount.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const time = (iso: string): string =>
  new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Lima' });

const day = (iso: string): string =>
  new Date(iso).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Lima' });

/**
 * La caja de hoy: cobrado, dinero devuelto y neto. Por método, cobrado y
 * retirado van en columnas separadas (no se restan), y cada retiro se lista con
 * quién lo registró: el retiro lo hace también el personal médico, así que el
 * control de administración es este listado. Los pagos anulados hoy se listan
 * aparte y sólo informan: ya no están en lo cobrado.
 */
export const CashBoxToday: React.FC<Props> = ({ cash }) => {
  const navigate = useNavigate();
  // Un backend anterior no envía la lista.
  const voidedPayments = cash.voidedPayments ?? [];
  return (
    <div
      data-testid="cash-box-today"
      style={{
        background: 'var(--color-bg-primary)', border: '1px solid var(--color-border-secondary)',
        borderRadius: 'var(--radius-xl)', boxShadow: 'var(--shadow-sm)', padding: 'var(--spacing-lg)',
      }}
    >
      {cash.productSales && <p className="cash-products__title cash-products__title--section">Tratamientos</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--spacing-md)', marginBottom: 'var(--spacing-md)' }}>
        {[
          { label: 'Cobrado', value: cash.collected, color: 'var(--color-success-dark)' },
          { label: 'Dinero devuelto a pacientes', value: cash.withdrawn, color: cash.withdrawn > 0 ? 'var(--color-error)' : 'var(--color-text-tertiary)' },
          { label: 'Neto de tratamientos', value: cash.net, color: 'var(--color-text-primary)' },
        ].map((figure) => (
          <div key={figure.label}>
            <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {figure.label}
            </div>
            <div style={{ fontSize: 'var(--font-size-xl)', fontWeight: 700, color: figure.color }}>{formatPEN(figure.value)}</div>
          </div>
        ))}
      </div>

      {cash.byMethod.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 'var(--spacing-md)' }}>
          <thead>
            <tr>
              <th style={{ ...head, textAlign: 'left' }}>Método</th>
              <th style={head}>Cobrado</th>
              <th style={head}>Retirado</th>
            </tr>
          </thead>
          <tbody>
            {cash.byMethod.map((row) => (
              <tr key={row.method} style={{ borderTop: '1px solid var(--color-border-secondary)' }}>
                <td style={{ ...cell, textAlign: 'left' }}>{paymentMethodLabel(row.method)}</td>
                <td style={cell}>{formatPEN(row.collected)}</td>
                <td style={cell}>{row.withdrawn > 0 ? formatPEN(row.withdrawn) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
        Dinero devuelto hoy
      </div>
      {cash.withdrawals.length === 0 ? (
        <div style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-tertiary)' }}>Hoy no se entregó dinero a ningún paciente.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {cash.withdrawals.map((withdrawal) => (
            <button
              key={withdrawal.id}
              type="button"
              onClick={() => navigate(`/patients/${withdrawal.patientId}/payment-orders`)}
              title="Ver los movimientos de saldo del paciente"
              style={{
                display: 'flex', justifyContent: 'space-between', gap: 12, textAlign: 'left', cursor: 'pointer',
                padding: '8px 12px', borderRadius: 'var(--radius-lg)', fontFamily: 'inherit',
                background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border-secondary)',
                opacity: withdrawal.voided ? 0.6 : 1,
              }}
            >
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 'var(--font-size-sm)', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                  {withdrawal.patientName}{withdrawal.voided && ' · anulado'}
                </span>
                <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                  {time(withdrawal.createdAt)} · {paymentMethodLabel(withdrawal.method)} · registró {withdrawal.createdByName} · {withdrawal.note}
                </span>
              </span>
              <span style={{ fontWeight: 700, color: 'var(--color-error)', flexShrink: 0, textDecoration: withdrawal.voided ? 'line-through' : 'none' }}>
                −{formatPEN(withdrawal.amount)}
              </span>
            </button>
          ))}
        </div>
      )}

      {voidedPayments.length > 0 && (
        <>
          <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: 'var(--spacing-md) 0 2px' }}>
            Pagos anulados hoy
          </div>
          <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginBottom: 6 }}>
            Ya no cuentan en Cobrado.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {voidedPayments.map((payment) => (
              <button
                key={payment.id}
                type="button"
                onClick={() => navigate(`/patients/${payment.patientId}/payment-orders`)}
                title="Ver las órdenes de pago del paciente"
                style={{
                  display: 'flex', justifyContent: 'space-between', gap: 12, textAlign: 'left', cursor: 'pointer',
                  padding: '8px 12px', borderRadius: 'var(--radius-lg)', fontFamily: 'inherit',
                  background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border-secondary)',
                }}
              >
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 'var(--font-size-sm)', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                    {payment.patientName}
                  </span>
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-tertiary)', overflowWrap: 'anywhere' }}>
                    {time(payment.voidedAt)} · {paymentMethodLabel(payment.method)}
                    {payment.voidedByName && ` · anuló ${payment.voidedByName}`}
                    {` · ${payment.reason || 'sin motivo registrado'}`}
                  </span>
                  {payment.isCorrection && (
                    <span style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                      corregido: en su lugar quedó otro pago
                    </span>
                  )}
                  {payment.fromEarlierDay && (
                    <span style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                      pago de otro día ({day(payment.paymentDate)})
                    </span>
                  )}
                </span>
                <span style={{ fontWeight: 700, color: 'var(--color-text-tertiary)', flexShrink: 0, textDecoration: 'line-through' }}>
                  {formatPEN(payment.amount)}
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* Ventas de productos: aparte de los tratamientos; se suman solo en el total de la caja. */}
      {cash.productSales && <CashBoxProducts products={cash.productSales} totalNet={cash.totalNet} />}
    </div>
  );
};
