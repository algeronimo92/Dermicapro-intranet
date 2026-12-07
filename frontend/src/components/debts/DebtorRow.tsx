import { Fragment, type MouseEvent, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { CalendarX, CheckCircle2, ChevronDown, ChevronRight, Phone } from 'lucide-react';
import { DebtSignalTag, DebtStatusLabel } from './DebtStatusLabel';
import { DebtorDetail, type DebtActionRequest } from './DebtorDetail';
import { formatDate } from '../../utils/dateUtils';
import {
  SHORT_DAY,
  daysSince,
  daysText,
  debtSignals,
  debtorName,
  lastAppointmentNote,
  money,
  noShowText,
  percentPaid,
  shortDay,
  shortDayTime,
  treatmentsLine,
  type DebtSignalKind,
} from '../../utils/debtTexts';
import type { DebtDisplayRow } from '../../utils/debtsView';

export const DEBT_COLUMNS = 6;

const UNMARKED_HELP = 'La cita ya pasó y nadie registró si el paciente asistió. Abre el detalle para resolverlo.';
const ATTENDED_UNPAID_HELP = 'Parte de lo que debe: sesiones que ya se hicieron y todavía no paga. No se suma.';

/** Qué quiere decir cada etiqueta de la fila, para quien pasa el cursor; «No asistió y sin nueva fecha» se explica sola. */
const SIGNAL_HELP: Partial<Record<DebtSignalKind, string>> = {
  unmarked: UNMARKED_HELP,
  withoutNewDate: 'Una sesión se quedó sin cita, por una cancelación o porque no asistió, y todavía no tiene nueva fecha.',
  attendedUnpaid: ATTENDED_UNPAID_HELP,
};

/** La fila no se abre ni se cierra si se estaba seleccionando texto o si el clic fue en un enlace o un botón. */
function isPlainRowClick(event: MouseEvent<HTMLElement>): boolean {
  if ((event.target as HTMLElement).closest('a, button, input, label')) return false;
  return !window.getSelection()?.toString();
}

/**
 * Un paciente que debe. Cerrada, la fila da una sola señal (la más urgente);
 * todo lo demás está en el detalle.
 */
export function DebtorRow({ row, open, onToggle, onAction, onLeave, selected, onSelect }: {
  row: DebtDisplayRow;
  open: boolean;
  onToggle: () => void;
  onAction: (request: DebtActionRequest) => void;
  /** Se va a salir de la lista por un enlace de este paciente: recordar la fila para la vuelta. */
  onLeave: () => void;
  /** Elegido para «Marcar como pagado». */
  selected: boolean;
  onSelect: (selected: boolean) => void;
}) {
  const { debtor, resolved } = row;
  const { patient, counters } = debtor;
  const name = debtorName(debtor);
  const detailId = `debt-detail-${patient.id}`;
  const pct = percentPaid(debtor.paid, debtor.total);
  const treatments = treatmentsLine(debtor);
  const [signal, ...otherSignals] = debtSignals(debtor);
  const last = debtor.lastAppointment ? lastAppointmentNote(debtor, debtor.lastAppointment) : null;
  const missedTimes = noShowText(counters.noShow);
  // Un paciente ya resuelto se muestra tal como estaba: sin señales ni botones, sólo «Listo».
  const showDetail = resolved || open;
  const linkPressed = (event: PointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('a')) onLeave();
  };
  const classes = ['debts-row'];
  if (showDetail) classes.push('debts-row--open');
  if (resolved) classes.push('debts-row--resolved');
  if (selected) classes.push('debts-row--selected');

  return (
    <Fragment>
      <tr
        id={`debt-row-${patient.id}`}
        className={classes.join(' ')}
        onPointerDown={linkPressed}
        onClick={resolved ? undefined : (event) => { if (isPlainRowClick(event)) onToggle(); }}
      >
        <td className="debts-cell debts-cell--patient">
          <div className="debts-row__patient">
            {!resolved && (
              <label className="debts-check">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={(event) => onSelect(event.target.checked)}
                  aria-label={`Elegir a ${name} para marcar como pagado`}
                />
              </label>
            )}
            {resolved ? (
              <span className="debts-row__toggle debts-row__toggle--done">
                <CheckCircle2 size={16} strokeWidth={2} aria-hidden="true" />
              </span>
            ) : (
              <button
                type="button"
                className="debts-row__toggle"
                aria-expanded={open}
                aria-controls={detailId}
                aria-label={`${open ? 'Ocultar' : 'Ver'} el detalle de la deuda de ${name}`}
                onClick={onToggle}
              >
                {open ? <ChevronDown size={16} strokeWidth={2} /> : <ChevronRight size={16} strokeWidth={2} />}
              </button>
            )}
            <div className="debts-row__who">
              <Link to={`/patients/${patient.id}`} className="debts-row__name" title="Ver la ficha del paciente">
                {name}
              </Link>
              <span className="debts-row__treatments" title={treatments.title}>{treatments.text}</span>
              <span className="debts-row__third">
                {!resolved && signal && (
                  <DebtSignalTag kind={signal.kind} label={signal.label} title={SIGNAL_HELP[signal.kind]} />
                )}
                {!resolved && otherSignals.length > 0 && (
                  <span className="debts-row__more" title={otherSignals.map((other) => other.label).join(' · ')}>
                    +{otherSignals.length} más
                    <span className="sr-only">: {otherSignals.map((other) => other.label).join(', ')}</span>
                  </span>
                )}
                {!signal && last && <span className="debts-row__last-narrow">Última cita: {last.text}</span>}
                {patient.phone && (
                  <>
                    <span className="debts-row__phone">{patient.phone}</span>
                    <a
                      href={`tel:${patient.phone.replace(/[^\d+]/g, '')}`}
                      className="debts-row__call"
                      aria-label={`Llamar a ${name} al ${patient.phone}`}
                    >
                      <Phone size={14} strokeWidth={2} aria-hidden="true" />
                      Llamar
                    </a>
                  </>
                )}
              </span>
            </div>
          </div>
        </td>
        <td className="debts-cell debts-cell--debt" data-label="Debe">
          <span className="debts-cell__main">{money(debtor.debt)}</span>
          {debtor.attendedUnpaid > 0 && (
            <span className="debts-cell__sub debts-row__attended" title={ATTENDED_UNPAID_HELP}>
              incluye {money(debtor.attendedUnpaid)} de sesiones hechas
            </span>
          )}
        </td>
        <td className="debts-cell" data-label="Pagado">
          <span className="debts-cell__main debts-row__paid">{money(debtor.paid)} de {money(debtor.total)}</span>
          {debtor.paid > 0 && (
            <span className="debts-bar" role="img" aria-label={`Pagado ${pct}%`}>
              <span className="debts-bar__fill" style={{ width: `${pct}%` }} />
            </span>
          )}
          <span className="debts-cell__sub" title={debtor.lastPaymentAt ? formatDate(debtor.lastPaymentAt) : undefined}>
            {debtor.lastPaymentAt ? `Último pago ${daysText(daysSince(debtor.lastPaymentAt))}` : 'Sin ningún pago'}
          </span>
        </td>
        <td className="debts-cell" data-label="Sesiones">
          <span className="debts-cell__main debts-row__sessions">
            {debtor.attendedSessions} de {debtor.totalSessions}
          </span>
          <span className="debts-cell__sub">{debtor.attendedSessions === 1 ? 'hecha' : 'hechas'}</span>
          {missedTimes && (
            <span className="debts-cell__sub debts-row__missed">
              <CalendarX size={13} strokeWidth={2} aria-hidden="true" />
              {missedTimes}
            </span>
          )}
        </td>
        <td className="debts-cell debts-cell--last" data-label="Última cita">
          {last && debtor.lastAppointment ? (
            <span className="debts-cell__main" title={last.tone === 'unmarked' ? UNMARKED_HELP : formatDate(debtor.lastAppointment.scheduledDate, SHORT_DAY)}>
              <DebtStatusLabel tone={last.tone} text={last.text} />
            </span>
          ) : (
            <span className="debts-cell__sub">Sin citas pasadas</span>
          )}
          <span className="debts-cell__sub">
            {debtor.nextAppointment ? `Próxima: ${shortDayTime(debtor.nextAppointment.scheduledDate)}` : 'Sin próxima cita'}
          </span>
        </td>
        <td className="debts-cell" data-label="Deuda desde">
          <span className="debts-cell__main">{daysText(debtor.daysOwing)}</span>
          <span className="debts-cell__sub" title={formatDate(debtor.oldestSince)}>{shortDay(debtor.oldestSince)}</span>
        </td>
      </tr>
      {showDetail && (
        <DebtorDetail row={row} id={detailId} colSpan={DEBT_COLUMNS} onAction={onAction} onPointerDown={linkPressed} />
      )}
    </Fragment>
  );
}
