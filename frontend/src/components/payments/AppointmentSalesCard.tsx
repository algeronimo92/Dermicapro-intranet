import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Info, Plus } from 'lucide-react';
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
  /** La lista de ventas y cambios está abierta (se guarda en la dirección para no perderla al volver de una cita). */
  eventsOpen: boolean;
  onToggleEvents: (open: boolean) => void;
}

/** Espacio duro: el conteo entre paréntesis no se queda solo en otra línea. */
const NBSP = '\u00A0';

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
            : <>Además de lo que tenía agendado se llevó {event.to.label}</>}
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
export function AppointmentSalesCard({ sales, rangeLabel, loading, eventsOpen, onToggleEvents }: Props) {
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
            Citas con fecha {range}. Son precios de los tratamientos, no dinero cobrado: el paciente puede pagar
            después o en partes. La venta de productos no cuenta aquí.
          </p>
        </div>
      </header>

      {sales.trackedSince && sales.partlyUntracked && (
        <div className="pay-balance-note" data-testid="cabin-tracked-note">
          <Info size={16} strokeWidth={2} aria-hidden="true" />
          <p>
            <strong>Estas cifras solo cuentan las citas desde el {dateKeyText(sales.trackedSince)}.</strong> Antes de ese
            día no se registraba qué se esperaba ni qué se vendió en cabina, por eso no cubren todo el periodo elegido.
          </p>
        </div>
      )}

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
              <p className="pay-cabin__label">Se esperaba vender</p>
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
              <p className="pay-cabin__label">Ventas y cambios en cabina</p>
              <p className={`pay-cabin__value${cabin.upselling.amount > 0 ? ' pay-cabin__value--up' : ''}`} data-testid="cabin-upselling">
                {plural(cabin.upselling.count, 'upselling', 'upselling')}
                {cabin.upselling.count > 0 && <span>{signed(cabin.upselling.amount)}</span>}
              </p>
              <p className="pay-cabin__sub">
                Upselling: ventas adicionales y cambios a algo más caro. Los cambios a algo más barato o del mismo valor no cuentan.
              </p>
              <dl className="pay-cabin__rows">
                <div><dt>Ventas{NBSP}adicionales{NBSP}({cabin.extras.count})</dt><dd>{signed(cabin.extras.amount)}</dd></div>
                <div><dt>Cambios a algo más{NBSP}caro{NBSP}({cabin.upgrades.count})</dt><dd>{signed(cabin.upgrades.amount)}</dd></div>
                <div>
                  <dt>Cambios a algo más{NBSP}barato{NBSP}({cabin.downgrades.count})</dt>
                  <dd className={cabin.downgrades.amount > 0 ? 'pay-ledger__out' : undefined}>{signed(-cabin.downgrades.amount)}</dd>
                </div>
                <div><dt>Cambios por algo del mismo{NBSP}valor{NBSP}({cabin.sameValue.count})</dt><dd>Igual</dd></div>
              </dl>
              <p className="pay-cabin__after">
                {cabin.appointmentsBase === 0
                  ? 'Aún no hay citas atendidas en el periodo.'
                  : cabin.appointmentsWithSale === 0
                    ? 'No hubo ventas ni cambios en cabina en este periodo.'
                    : `Hubo venta o cambio en ${cabin.appointmentsWithSale} de ${plural(cabin.appointmentsBase, 'cita atendida', 'citas atendidas')}.`}
              </p>
              {cabin.goldenOffers > 0 && (
                <p className="pay-cabin__note">Incluye {plural(cabin.goldenOffers, 'golden offer', 'golden offers')}.</p>
              )}
            </div>

            <div className="pay-cabin__col">
              <p className="pay-cabin__label">Resultado de las citas atendidas</p>
              <dl className="pay-ledger__rows pay-cabin__result">
                <div><dt>Se esperaba (citas ya atendidas)</dt><dd>{formatSoles(expected.attendedAmount)}</dd></div>
                <div><dt>Upselling</dt><dd>{signed(cabin.upselling.amount)}</dd></div>
                <div>
                  <dt>Cambios a algo más barato</dt>
                  <dd className={cabin.downgrades.amount > 0 ? 'pay-ledger__out' : undefined}>{signed(-cabin.downgrades.amount)}</dd>
                </div>
                <div>
                  <dt>Tratamientos esperados que no se{NBSP}hicieron{NBSP}({dropped.count})</dt>
                  <dd className={dropped.amount > 0 ? 'pay-ledger__out' : undefined}>{signed(-dropped.amount)}</dd>
                </div>
                <div className="pay-ledger__total">
                  <dt>Se terminó vendiendo</dt>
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
                      {plural(seller.upsells, 'upselling', 'upselling')} · {signed(seller.amount)}
                      {seller.downgrades > 0 && ` · ${plural(seller.downgrades, 'cambio a menos', 'cambios a menos')}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {sales.eventsTotal > 0 && (
            <details
              className="pay-cabin__details"
              open={eventsOpen}
              onToggle={(e) => { if (e.currentTarget.open !== eventsOpen) onToggleEvents(e.currentTarget.open); }}
            >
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
    </section>
  );
}
