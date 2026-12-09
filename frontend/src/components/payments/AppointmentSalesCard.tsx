import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Plus } from 'lucide-react';
import type { AppointmentSales, CabinEvent } from '../../services/payments.service';
import { formatDate } from '../../utils/dateUtils';
import { plural } from '../../utils/debtTexts';
import { dateKeyText } from '../../utils/leadTexts';
import { formatSoles } from '../../utils/money';
import { cabinEventLabel, signedSoles } from '../../utils/paymentsTexts';

interface Props {
  sales: AppointmentSales;
  /** En palabras: «Del 01/12/2026 al 09/12/2026». */
  rangeLabel: string;
  loading: boolean;
}

const signed = (amount: number) => signedSoles(amount, formatSoles);

const EVENT_ICON = { extra: Plus, upgrade: ArrowUpRight, downgrade: ArrowDownRight, same: ArrowRight } as const;

function EventRow({ event }: { event: CabinEvent }) {
  const Icon = EVENT_ICON[event.kind];
  return (
    <li className={`pay-cabin-event pay-cabin-event--${event.kind}`}>
      <span className="pay-cabin-event__icon" aria-hidden="true"><Icon size={14} strokeWidth={2.5} /></span>
      <div className="pay-cabin-event__body">
        <p className="pay-cabin-event__title">
          <strong>{cabinEventLabel(event)}</strong>
          <span> · </span>
          <Link to={`/appointments/${event.appointmentId}`} className="pay-link">{event.patientName}</Link>
        </p>
        <p className="pay-cabin-event__what">
          {event.from
            ? <>Vino por {event.from.label} ({formatSoles(event.from.price)}) y se llevó {event.to.label} ({formatSoles(event.to.price)})</>
            : <>Además de lo separado se llevó {event.to.label}</>}
        </p>
        <p className="pay-cabin-event__meta">
          {formatDate(event.appointmentDate, { day: '2-digit', month: '2-digit', year: 'numeric' })}
          {event.sellerName && <> · {event.sellerName}</>}
        </p>
      </div>
      <span className="pay-cabin-event__amount">
        {event.kind === 'same' ? 'Igual' : signed(event.difference)}
      </span>
    </li>
  );
}

/**
 * «Según las citas del periodo»: cuánto valía lo que se separó en las citas,
 * qué se vendió o cambió en cabina (upselling) y en cuánto terminaron las
 * citas atendidas. Todas las cifras vienen calculadas del servidor.
 */
export function AppointmentSalesCard({ sales, rangeLabel, loading }: Props) {
  const { expected, cabin, dropped, missed, appointments } = sales;
  const nothing = expected.treatments === 0 && sales.eventsTotal === 0 && missed.treatments === 0 && appointments.attended === 0;
  const range = rangeLabel.charAt(0).toLowerCase() + rangeLabel.slice(1);

  return (
    <section
      className={`pay-card pay-cabin${loading ? ' pay-summary--loading' : ''}`}
      aria-label="Según las citas del periodo"
      aria-busy={loading}
    >
      <header className="pay-cabin__head">
        <div>
          <p className="pay-eyebrow">Según las citas del periodo</p>
          <p className="pay-cabin__lead">
            Citas con fecha {range}. Son precios de tratamientos, no dinero cobrado. La venta de productos no cuenta aquí.
          </p>
        </div>
      </header>

      {nothing ? (
        <p className="pay-cabin__empty">
          {sales.trackedSince
            ? 'No hay citas con tratamientos nuevos en este periodo.'
            : 'Todavía no hay citas registradas con su servicio de interés.'}
        </p>
      ) : (
        <>
          <div className="pay-cabin__grid">
            <div className="pay-cabin__col">
              <p className="pay-cabin__label">Se esperaba</p>
              <p className="pay-cabin__value" data-testid="cabin-expected">{formatSoles(expected.amount)}</p>
              <p className="pay-cabin__sub">
                {plural(expected.treatments, 'tratamiento nuevo', 'tratamientos nuevos')} en {plural(expected.appointments, 'cita', 'citas')}
              </p>
              <dl className="pay-cabin__rows">
                <div><dt>De citas ya atendidas</dt><dd>{formatSoles(expected.attendedAmount)}</dd></div>
                <div>
                  <dt>De citas por atender ({expected.pendingAppointments})</dt>
                  <dd>{formatSoles(expected.pendingAmount)}</dd>
                </div>
                {missed.treatments > 0 && (
                  <div className="pay-cabin__aside">
                    <dt>Aparte: no vinieron y no tienen nueva fecha ({missed.appointments})</dt>
                    <dd>{formatSoles(missed.amount)}</dd>
                  </div>
                )}
              </dl>
            </div>

            <div className="pay-cabin__col">
              <p className="pay-cabin__label">Upselling en cabina</p>
              <p className="pay-cabin__value pay-cabin__value--up" data-testid="cabin-upselling">
                {cabin.upselling.count}
                <span>{signed(cabin.upselling.amount)}</span>
              </p>
              <p className="pay-cabin__sub">
                {cabin.appointmentsBase > 0
                  ? `Hubo venta o cambio en ${cabin.appointmentsWithSale} de ${plural(cabin.appointmentsBase, 'cita atendida', 'citas atendidas')}`
                  : 'Aún no hay citas atendidas en el periodo'}
              </p>
              <dl className="pay-cabin__rows">
                <div><dt>Ventas adicionales ({cabin.extras.count})</dt><dd>{signed(cabin.extras.amount)}</dd></div>
                <div><dt>Cambios a algo más caro ({cabin.upgrades.count})</dt><dd>{signed(cabin.upgrades.amount)}</dd></div>
                <div>
                  <dt>Cambios a algo más barato ({cabin.downgrades.count})</dt>
                  <dd className={cabin.downgrades.amount > 0 ? 'pay-ledger__out' : undefined}>{signed(-cabin.downgrades.amount)}</dd>
                </div>
                <div><dt>Cambios por algo del mismo valor ({cabin.sameValue.count})</dt><dd>Igual</dd></div>
              </dl>
              {cabin.goldenOffers > 0 && (
                <p className="pay-cabin__note">Incluye {plural(cabin.goldenOffers, 'golden offer', 'golden offers')}.</p>
              )}
            </div>

            <div className="pay-cabin__col">
              <p className="pay-cabin__label">Resultado de las citas atendidas</p>
              <dl className="pay-ledger__rows pay-cabin__result">
                <div><dt>Separado</dt><dd>{formatSoles(expected.attendedAmount)}</dd></div>
                <div><dt>Upselling</dt><dd>{signed(cabin.upselling.amount)}</dd></div>
                <div>
                  <dt>Cambios a algo más barato</dt>
                  <dd className={cabin.downgrades.amount > 0 ? 'pay-ledger__out' : undefined}>{signed(-cabin.downgrades.amount)}</dd>
                </div>
                <div>
                  <dt>Separado que no se hizo ({dropped.count})</dt>
                  <dd className={dropped.amount > 0 ? 'pay-ledger__out' : undefined}>{signed(-dropped.amount)}</dd>
                </div>
                <div className="pay-ledger__total">
                  <dt>Terminaron valiendo</dt>
                  <dd data-testid="cabin-final">{formatSoles(sales.finalAmount)}</dd>
                </div>
              </dl>
            </div>
          </div>

          {cabin.bySeller.length > 0 && (
            <div className="pay-cabin__sellers">
              <p className="pay-cabin__label">Quién vendió en cabina</p>
              <ul>
                {cabin.bySeller.map((seller) => (
                  <li key={seller.userId}>
                    <strong>{seller.name}</strong>
                    <span>
                      {plural(seller.upsells, 'upselling', 'upsellings')} · {signed(seller.amount)}
                      {seller.downgrades > 0 && ` · ${plural(seller.downgrades, 'cambio a menos', 'cambios a menos')}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {sales.eventsTotal > 0 && (
            <details className="pay-cabin__details">
              <summary>Ver las {plural(sales.eventsTotal, 'venta o cambio', 'ventas y cambios')} en cabina</summary>
              <ul className="pay-cabin__events">
                {sales.events.map((event, index) => <EventRow key={`${event.appointmentId}-${index}`} event={event} />)}
              </ul>
              {sales.eventsTotal > sales.events.length && (
                <p className="pay-cabin__note">Se muestran los {sales.events.length} más recientes de {sales.eventsTotal}. Acorte el periodo para ver el resto.</p>
              )}
            </details>
          )}
        </>
      )}

      {sales.trackedSince && sales.partlyUntracked && (
        <p className="pay-ledger__foot">
          Qué se separó y qué se vendió en cabina se registra desde el {dateKeyText(sales.trackedSince)}: las citas anteriores a ese día no entran en estas cifras.
        </p>
      )}
    </section>
  );
}
