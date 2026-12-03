import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, CalendarClock, ExternalLink, History, Phone, UserX, X } from 'lucide-react';
import { Appointment, Role } from '../../types';
import { Button } from '../Button';
import {
  appointmentDuration,
  appointmentStart,
  canMarkNoShow,
  canMoveAppointment,
  canReschedule,
  lacksReservation,
  patientName,
  sellerOf,
  sessionText,
  staffOf,
  statusClass,
  statusLabel,
  treatmentLines,
} from '../../utils/calendarAppointments';
import { clockRange, countText, longDate, minutesText } from '../../utils/calendarTexts';
import { formatSoles } from '../../utils/money';
import { paymentMethodLabel } from '../../utils/paymentMethods';
import { StatusIcon } from './AppointmentBlockContent';

interface Props {
  appointment: Appointment;
  /** El elemento desde el que se abrió: la ficha se coloca a su lado y le devuelve el foco. */
  anchor: HTMLElement;
  /** En celular la ficha sube desde abajo en vez de flotar junto a la cita. */
  asSheet: boolean;
  role?: Role;
  now: Date;
  conflictWith?: string[];
  onClose: () => void;
  onOpen: (appointment: Appointment) => void;
  onReschedule: (appointment: Appointment) => void;
  onNoShow: (appointment: Appointment) => void;
}

const GAP = 8;
const MARGIN = 12;

/**
 * La ficha rápida de una cita: lo que recepción pregunta sin entrar a la cita
 * (teléfono, de qué es, si pagó la reserva, quién la agendó) y las acciones
 * más usadas.
 */
export const AppointmentPopover: React.FC<Props> = ({
  appointment,
  anchor,
  asSheet,
  role,
  now,
  conflictWith,
  onClose,
  onOpen,
  onReschedule,
  onNoShow,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  const place = useCallback(() => {
    if (asSheet || !ref.current) return;
    const card = ref.current.getBoundingClientRect();
    const target = anchor.getBoundingClientRect();
    const fitsRight = target.right + GAP + card.width <= window.innerWidth - MARGIN;
    const fitsLeft = target.left - GAP - card.width >= MARGIN;
    const left = fitsRight
      ? target.right + GAP
      : fitsLeft
        ? target.left - GAP - card.width
        : Math.max(MARGIN, Math.min(target.left, window.innerWidth - MARGIN - card.width));
    const preferredTop = fitsRight || fitsLeft ? target.top : target.bottom + GAP;
    const top = Math.max(MARGIN, Math.min(preferredTop, window.innerHeight - MARGIN - card.height));
    setPosition((current) => (current?.top === top && current.left === left ? current : { top, left }));
  }, [anchor, asSheet]);

  useLayoutEffect(place, [place, appointment]);

  // Al abrir, el foco pasa a la ficha; al cerrar, vuelve a la cita.
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
    return () => {
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
    };
  }, [anchor]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    // Si la agenda se desplaza, la ficha sigue a su cita.
    const onScroll = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) place();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  }, [anchor, onClose, place]);

  const start = appointmentStart(appointment);
  const lines = treatmentLines(appointment);
  const staff = staffOf(appointment);
  const seller = sellerOf(appointment);
  const reservation = appointment.reservationPayment;
  const phone = appointment.patient?.phone;
  const rescheduled = appointment.rescheduleCount ?? 0;
  const showReschedule = canReschedule(appointment, role);
  const showNoShow = canMarkNoShow(appointment, role, now);

  return (
    <>
      {asSheet && <div className="cal-sheet-backdrop" aria-hidden="true" />}
      <div
        ref={ref}
        className={`cal-popover ${asSheet ? 'cal-popover--sheet' : ''} ${statusClass(appointment.status)}`}
        role="dialog"
        aria-label={`Cita de ${patientName(appointment)}`}
        style={asSheet ? undefined : { top: position?.top ?? 0, left: position?.left ?? 0, visibility: position ? 'visible' : 'hidden' }}
      >
        <div className="cal-popover__head">
          <span className="cal-popover__status">
            <StatusIcon status={appointment.status} size={13} /> {statusLabel(appointment.status)}
          </span>
          <button type="button" className="cal-popover__close" onClick={onClose} aria-label="Cerrar">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <h3 className="cal-popover__name">{patientName(appointment)}</h3>
        <p className="cal-popover__when">
          {longDate(start)} · {clockRange(start, appointmentDuration(appointment))} ({minutesText(appointmentDuration(appointment))})
        </p>

        <dl className="cal-popover__facts">
          {(appointment.patient?.dni || phone) && (
            <div>
              <dt>Paciente</dt>
              <dd>
                {appointment.patient?.dni && <span>DNI {appointment.patient.dni}</span>}
                {phone && (
                  <a href={`tel:${phone}`} className="cal-popover__phone">
                    <Phone size={13} aria-hidden="true" /> {phone}
                  </a>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>{lines.length === 1 ? 'Tratamiento' : 'Tratamientos'}</dt>
            <dd>
              {lines.length === 0
                ? 'Sin tratamiento'
                : lines.map((line) => (
                    <span key={`${line.serviceInstanceId}-${line.sessionNumber}`}>
                      {line.serviceName}
                      {line.packageLabel ? ` ${line.packageLabel}` : ''}
                      {sessionText(line) ? ` · ${sessionText(line)}` : ''}
                    </span>
                  ))}
            </dd>
          </div>
          <div>
            <dt>Reserva</dt>
            <dd>
              {reservation ? (
                <span>
                  {formatSoles(reservation.amountPaid)} · {paymentMethodLabel(reservation.paymentMethod)}
                </span>
              ) : (
                <span className={lacksReservation(appointment) ? 'cal-popover__warning' : undefined}>Sin reserva pagada</span>
              )}
            </dd>
          </div>
          {seller && (
            <div>
              <dt>Agendó</dt>
              <dd>{seller.name}</dd>
            </div>
          )}
          {staff.length > 0 && (
            <div>
              <dt>Atiende</dt>
              <dd>{staff.map((person) => person.name).join(', ')}</dd>
            </div>
          )}
        </dl>

        {conflictWith && conflictWith.length > 0 && (
          <p className="cal-popover__note cal-popover__note--warning">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{conflictWith.join(', ')} figura en otra cita a esta misma hora.</span>
          </p>
        )}
        {rescheduled > 0 && (
          <p className="cal-popover__note">
            <History size={14} aria-hidden="true" />
            <span>Se le cambió la fecha {countText(rescheduled, 'vez', 'veces')}. El detalle está en la cita.</span>
          </p>
        )}
        {canMoveAppointment(appointment, role, now) && !asSheet && (
          <p className="cal-popover__hint">Arrastra la cita en la agenda para cambiarle la hora.</p>
        )}

        <div className="cal-popover__actions">
          <Button variant="primary" size="small" onClick={() => onOpen(appointment)} data-autofocus>
            <ExternalLink size={14} aria-hidden="true" /> Abrir cita
          </Button>
          {showReschedule && (
            <Button variant="secondary" size="small" onClick={() => onReschedule(appointment)}>
              <CalendarClock size={14} aria-hidden="true" /> Reagendar
            </Button>
          )}
          {showNoShow && (
            <Button variant="secondary" size="small" onClick={() => onNoShow(appointment)}>
              <UserX size={14} aria-hidden="true" /> No asistió
            </Button>
          )}
        </div>
      </div>
    </>
  );
};
