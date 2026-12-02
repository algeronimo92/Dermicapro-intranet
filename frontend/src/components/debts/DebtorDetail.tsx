import type { PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, CalendarX, CheckCircle2, Clock, ExternalLink, Wallet } from 'lucide-react';
import type { DebtItem, DebtSession, DebtSessionAction, DebtTreatment, PatientDebt } from '../../services/debts.service';
import type { AppointmentActionTarget } from '../AppointmentActionSummary';
import { DebtStatusLabel } from './DebtStatusLabel';
import { formatDate } from '../../utils/dateUtils';
import {
  SHORT_DAY,
  actionAriaLabel,
  allTreatments,
  appointmentTreatmentLines,
  countersParts,
  debtorName,
  longDay,
  money,
  pendingLines,
  pendingReason,
  pendingWhen,
  sessionLabel,
  sessionStatus,
  shortDay,
  shortDayTime,
  treatmentFull,
  type DebtActionKind,
  type PendingLine,
} from '../../utils/debtTexts';
import type { DebtDisplayRow } from '../../utils/debtsView';

/** Lo que se pide hacer con una cita desde el detalle de un paciente. */
export interface DebtActionRequest {
  kind: DebtActionKind;
  target: AppointmentActionTarget;
  patientId: string;
  /** Por qué la cita estaba «Por resolver» cuando se pulsó el botón. */
  pendingKind: DebtSessionAction;
}

const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;
const NEW_TAB_HINT = '(se abre en otra pestaña)';

/** La cita de una línea por resolver, lista para los modales. */
function actionTarget(debtor: PatientDebt, line: PendingLine): AppointmentActionTarget | null {
  if (line.status === 'attended' || line.status === 'cancelled') return null;
  return {
    appointmentId: line.appointmentId,
    patientName: debtorName(debtor),
    date: line.date,
    status: line.status,
    isPast: line.kind === 'unmarked',
    treatments: appointmentTreatmentLines(debtor, line.appointmentId),
    attendedUnpaid: debtor.attendedUnpaid,
    patientDebt: debtor.debt,
  };
}

function PendingRow({ debtor, line, onAction }: {
  debtor: PatientDebt;
  line: PendingLine;
  onAction: (request: DebtActionRequest) => void;
}) {
  const target = actionTarget(debtor, line);
  const name = debtorName(debtor);
  const inProgress = line.status === 'in_progress';
  const Icon = line.kind === 'unmarked' ? Clock : CalendarX;
  const ask = (kind: DebtActionKind) => {
    if (target) onAction({ kind, target, patientId: debtor.patient.id, pendingKind: line.kind });
  };

  return (
    <li className={`debts-pending__line debts-pending__line--${line.kind}`}>
      <span className="debts-pending__text">
        <Icon size={15} strokeWidth={2} aria-hidden="true" />
        <span>
          <strong>{line.what.join(' + ')}</strong>
          {' · '}{pendingWhen(line)}{' · '}{pendingReason(line.kind)}
          {inProgress && ' · la atención quedó abierta: abre la cita y termínala'}
        </span>
      </span>
      {target && (
        <span className="debts-pending__actions">
          {line.kind === 'unmarked' && (
            <Link
              to={`/appointments/${line.appointmentId}`}
              {...NEW_TAB}
              className="btn btn-secondary btn-sm"
              aria-label={`Sí asistió: abrir la cita del ${longDay(line.date)} de ${name} para registrar la atención ${NEW_TAB_HINT}`}
            >
              Sí asistió
            </Link>
          )}
          {line.kind === 'unmarked' && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={actionAriaLabel('Registrar que no asistió a', line, name)}
              onClick={() => ask('noShow')}
            >
              No asistió
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-label={actionAriaLabel('Reagendar', line, name)}
            disabled={inProgress}
            title={inProgress ? 'La atención de esta cita quedó abierta. Termínala para poder reagendar.' : undefined}
            onClick={() => ask('reschedule')}
          >
            Reagendar
          </button>
          {line.kind === 'unmarked' && (
            <button
              type="button"
              className="debts-pending__cancel"
              aria-label={`Cancelar la cita del ${longDay(line.date)} de ${name}, de ${line.spoken}`}
              onClick={() => ask('cancel')}
            >
              Cancelar cita
            </button>
          )}
        </span>
      )}
    </li>
  );
}

function VisitLine({ session }: { session: DebtSession }) {
  const status = sessionStatus(session);
  const label = sessionLabel(session.sessionNumber);
  return (
    <li>
      <Link
        to={`/appointments/${session.appointmentId}`}
        {...NEW_TAB}
        className="debts-visit"
        aria-label={`Abrir la cita del ${longDay(session.date)}: ${label}, ${status.text} ${NEW_TAB_HINT}`}
      >
        <span className="debts-visit__session">{label}</span>
        <span className="debts-visit__date">{formatDate(session.date, SHORT_DAY)}</span>
        <span className="debts-visit__status">
          <DebtStatusLabel tone={status.tone} text={status.text} />
          {session.rescheduledIn && <span className="debts-visit__extra">ya tiene nueva fecha</span>}
        </span>
      </Link>
    </li>
  );
}

function TreatmentBlock({ treatment }: { treatment: DebtTreatment }) {
  const counters = countersParts(treatment.counters);
  if (treatment.counters.withoutNewDate > 0) counters.push(`Sesiones sin nueva fecha ${treatment.counters.withoutNewDate}`);
  const meta = [
    `Precio ${money(treatment.finalPrice)}`,
    treatment.soldBy && `vendió ${treatment.soldBy}`,
    treatment.concluded && 'tratamiento concluido',
  ].filter(Boolean);

  return (
    <div className="debts-treatment">
      <span className="debts-treatment__name">{treatmentFull(treatment)}</span>
      <span className="debts-item__meta">{meta.join(' · ')}</span>
      {treatment.sessions.length > 0 ? (
        <ul className="debts-visits">
          {treatment.sessions.map((session) => (
            <VisitLine key={`${session.appointmentId}-${session.sessionNumber}`} session={session} />
          ))}
        </ul>
      ) : (
        <span className="debts-item__meta">Todavía no tiene ninguna cita.</span>
      )}
      {counters.length > 0 && <span className="debts-treatment__counters">{counters.join(' · ')}</span>}
    </div>
  );
}

function DebtItemBlock({ item }: { item: DebtItem }) {
  const since = shortDay(item.since);
  return (
    <li className="debts-item">
      <div className="debts-item__head">
        {item.kind === 'unbilled' ? (
          <span className="debts-item__title">Sin orden de pago · vendido el {since}</span>
        ) : (
          <Link
            to={`/payment-orders/${item.id}`}
            {...NEW_TAB}
            className="debts-item__title debts-item__link"
            aria-label={`Orden de pago del ${longDay(item.since)} ${NEW_TAB_HINT}`}
          >
            Orden de pago del {since}
            <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
          </Link>
        )}
        <span className="debts-item__figures">
          Total {money(item.total)} · Pagado {money(item.paid)} · <strong>Debe {money(item.debt)}</strong>
          {item.attendedUnpaid > 0 && (
            <span className="debts-item__attended"> · incluye {money(item.attendedUnpaid)} de sesiones hechas</span>
          )}
        </span>
      </div>
      {item.treatments.length === 0 ? (
        <span className="debts-item__meta">Orden de pago sin tratamientos</span>
      ) : item.treatments.map((treatment) => (
        <TreatmentBlock key={treatment.serviceInstanceId} treatment={treatment} />
      ))}
    </li>
  );
}

/**
 * El detalle de un paciente: primero lo que hay por resolver (con sus botones),
 * después el historial de cada tratamiento, sin botones.
 */
export function DebtorDetail({ row, id, colSpan, onAction, onPointerDown }: {
  row: DebtDisplayRow;
  id: string;
  colSpan: number;
  onAction: (request: DebtActionRequest) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
}) {
  const { debtor, done, resolved } = row;
  const { patient } = debtor;
  // Lo que se acaba de resolver deja de pedirse mientras llega la lista nueva.
  const pending = pendingLines(debtor).filter(
    (line) => !done.some((action) => action.appointmentId === line.appointmentId && action.pendingKind === line.kind),
  );
  const hasVisits = allTreatments(debtor).some((treatment) => treatment.sessions.length > 0);

  return (
    <tr className={`debts-detail${resolved ? ' debts-detail--resolved' : ''}`} id={id} onPointerDown={onPointerDown}>
      <td colSpan={colSpan}>
        {done.map((action) => (
          <p key={action.appointmentId} id={`debt-done-${action.appointmentId}`} className="debts-done" tabIndex={-1}>
            <CheckCircle2 size={16} strokeWidth={2} aria-hidden="true" />
            {action.text}
          </p>
        ))}

        {!resolved && (
          <>
            <p className="debts-detail__who">
              DNI {patient.dni}
              {patient.phone && ` · ${patient.phone}`}
            </p>

            {pending.length > 0 && (
              <section className="debts-pending" aria-label={`Por resolver de ${debtorName(debtor)}`}>
                <h3 className="debts-pending__title">Por resolver</h3>
                {pending.some((line) => line.kind === 'unmarked') && (
                  <p className="debts-pending__help">
                    La cita ya pasó y nadie registró si el paciente asistió. Elige «Sí asistió» para abrir la cita y
                    registrar la atención, o «No asistió» si no vino.
                  </p>
                )}
                <ul className="debts-pending__list">
                  {pending.map((line) => (
                    <PendingRow key={`${line.appointmentId}-${line.kind}`} debtor={debtor} line={line} onAction={onAction} />
                  ))}
                </ul>
              </section>
            )}

            <ul className="debts-detail__items">
              {debtor.items.map((item) => <DebtItemBlock key={`${item.kind}-${item.id}`} item={item} />)}
            </ul>

            {hasVisits && (
              <p className="debts-detail__note">
                Puede faltar algún cambio de fecha antiguo: antes no se guardaban.
              </p>
            )}

            <div className="debts-detail__footer">
              <div className="debts-detail__facts">
                <span>
                  <CalendarDays size={14} strokeWidth={1.75} aria-hidden="true" />
                  {debtor.nextAppointment ? (
                    <>
                      Próxima cita:{' '}
                      <Link
                        to={`/appointments/${debtor.nextAppointment.id}`}
                        {...NEW_TAB}
                        aria-label={`Próxima cita: ${shortDayTime(debtor.nextAppointment.scheduledDate)} ${NEW_TAB_HINT}`}
                      >
                        {shortDayTime(debtor.nextAppointment.scheduledDate)}
                      </Link>
                    </>
                  ) : 'Sin próxima cita'}
                </span>
                {debtor.accountBalance > 0 && (
                  <span>
                    <Wallet size={14} strokeWidth={1.75} aria-hidden="true" />
                    Saldo a favor: {money(debtor.accountBalance)} (no se descuenta de la deuda)
                  </span>
                )}
              </div>
              <div className="debts-detail__actions">
                <Link to={`/patients/${patient.id}`} className="btn btn-secondary btn-sm">Ver paciente</Link>
                <Link to={`/patients/${patient.id}/payment-orders`} className="btn btn-primary btn-sm">Ir a cobrar</Link>
              </div>
            </div>
          </>
        )}
      </td>
    </tr>
  );
}
