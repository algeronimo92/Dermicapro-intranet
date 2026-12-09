import { Info } from 'lucide-react';
import type { PaymentTotals } from '../../services/payments.service';
import { plural } from '../../utils/debtTexts';
import { formatSoles } from '../../utils/money';
import { paymentMethodLabel } from '../../utils/paymentMethods';
import { shareOf } from '../../utils/paymentsTexts';

interface Props {
  totals: PaymentTotals;
  /** En palabras: «Del 01/12/2026 al 09/12/2026». */
  rangeLabel: string;
  /** Hay filtro de paciente, método o tipo: lo de la izquierda es sólo de eso. */
  filtered: boolean;
  loading: boolean;
  onSeeBalancePayments: () => void;
  onSeeWithdrawals: () => void;
}

/**
 * Cuánto dinero entró. A la izquierda, lo cobrado de lo que se está viendo,
 * por método, y aparte lo pagado con saldo a favor (no es ingreso: ese dinero
 * ya entró antes). A la derecha, el cuadre del periodo: cobrado + productos −
 * devuelto. Todas las cifras vienen calculadas del servidor.
 */
export function PaymentsSummary({ totals, rangeLabel, filtered, loading, onSeeBalancePayments, onSeeWithdrawals }: Props) {
  const { period } = totals;
  return (
    <section className={`pay-summary${loading ? ' pay-summary--loading' : ''}`} aria-label="Resumen del periodo" aria-busy={loading}>
      <div className="pay-card pay-hero">
        <p className="pay-eyebrow">
          Dinero que entró por tratamientos
          {filtered && <span className="pay-tag">solo lo filtrado</span>}
        </p>
        <p className="pay-hero__value" data-testid="payments-collected">{formatSoles(totals.collected)}</p>
        <p className="pay-hero__sub">
          {plural(totals.collectedCount, 'pago', 'pagos')} · {rangeLabel.charAt(0).toLowerCase() + rangeLabel.slice(1)}
        </p>

        {totals.byMethod.length > 0 && (
          <ul className="pay-methods">
            {totals.byMethod.map(({ method, amount, count }) => (
              <li key={method} className="pay-method">
                <span className="pay-method__name">{paymentMethodLabel(method)}</span>
                <span className="pay-method__bar" aria-hidden="true">
                  <span style={{ width: `${shareOf(amount, totals.collected)}%` }} />
                </span>
                <span className="pay-method__amount">{formatSoles(amount)}</span>
                <span className="pay-method__count">{plural(count, 'pago', 'pagos')}</span>
              </li>
            ))}
          </ul>
        )}

        {totals.paidWithBalanceCount > 0 && (
          <div className="pay-balance-note" data-testid="payments-balance-note">
            <Info size={16} strokeWidth={2} aria-hidden="true" />
            <p>
              <strong>{formatSoles(totals.paidWithBalance)}</strong> más se pagaron con saldo a favor
              ({plural(totals.paidWithBalanceCount, 'pago', 'pagos')}). <strong>No se suman:</strong> ese dinero ya se contó
              el día que el paciente pagó su reserva o recargó su saldo.{' '}
              <button type="button" className="pay-link" onClick={onSeeBalancePayments}>Ver esos pagos</button>
            </p>
          </div>
        )}
      </div>

      <div className="pay-card pay-ledger">
        <p className="pay-eyebrow">Cuadre del periodo</p>
        <dl className="pay-ledger__rows">
          <div>
            <dt>Cobrado por tratamientos</dt>
            <dd>{formatSoles(period.collected)}</dd>
          </div>
          <div>
            <dt>Ventas de productos</dt>
            <dd>+ {formatSoles(period.productSales)}</dd>
          </div>
          <div>
            <dt>
              Dinero devuelto a pacientes
              {period.withdrawn > 0 && <button type="button" className="pay-link" onClick={onSeeWithdrawals}>Ver</button>}
            </dt>
            <dd className={period.withdrawn > 0 ? 'pay-ledger__out' : undefined}>− {formatSoles(period.withdrawn)}</dd>
          </div>
          <div className="pay-ledger__total">
            <dt>Neto que quedó</dt>
            <dd data-testid="payments-net">{formatSoles(period.net)}</dd>
          </div>
        </dl>
        <p className="pay-ledger__foot">
          {filtered
            ? 'El cuadre es de todo el periodo: no cambia con los filtros de paciente, método o tipo.'
            : 'No incluye pagos anulados ni pagos hechos con saldo a favor.'}
        </p>
      </div>
    </section>
  );
}
