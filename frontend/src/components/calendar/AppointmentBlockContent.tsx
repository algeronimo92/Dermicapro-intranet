import React from 'react';
import { AlertTriangle, Ban, Check, CircleDollarSign, Clock, History, Play, UserX } from 'lucide-react';
import { Appointment, AppointmentStatus } from '../../types';
import {
  appointmentDuration,
  appointmentStart,
  initials,
  lacksReservation,
  patientName,
  staffOf,
  statusLabel,
  treatmentSummary,
} from '../../utils/calendarAppointments';
import { clock, clockRange } from '../../utils/calendarTexts';

const STATUS_ICONS: Record<AppointmentStatus, React.ElementType> = {
  [AppointmentStatus.reserved]: Clock,
  [AppointmentStatus.in_progress]: Play,
  [AppointmentStatus.attended]: Check,
  [AppointmentStatus.no_show]: UserX,
  [AppointmentStatus.cancelled]: Ban,
};

/** El estado con ícono además del color: el color nunca es la única señal. */
export const StatusIcon: React.FC<{ status: AppointmentStatus; size?: number }> = ({ status, size = 12 }) => {
  const Icon = STATUS_ICONS[status];
  return <Icon size={size} strokeWidth={2.4} aria-hidden="true" className="cal-status-icon" />;
};

/** Lo que se lee de una cita sin abrirla, para los lectores de pantalla y el tooltip. */
export function appointmentAriaLabel(appointment: Appointment, conflictWith?: string[]): string {
  return [
    patientName(appointment),
    clockRange(appointmentStart(appointment), appointmentDuration(appointment)),
    statusLabel(appointment.status),
    treatmentSummary(appointment),
    lacksReservation(appointment) ? 'sin reserva pagada' : '',
    conflictWith?.length ? `${conflictWith.join(', ')} figura en otra cita a la misma hora` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

interface Props {
  appointment: Appointment;
  /** Alto disponible: decide cuánto cabe. */
  size: 'xs' | 'sm' | 'md';
  conflictWith?: string[];
  /** Hora y duración a mostrar en vez de las de la cita (mientras se arrastra). */
  preview?: { start: Date; durationMinutes: number };
}

/** El contenido de una cita en la cuadrícula: hora, paciente, tratamiento y señales. */
export const AppointmentBlockContent: React.FC<Props> = ({ appointment, size, conflictWith, preview }) => {
  const start = preview?.start ?? appointmentStart(appointment);
  const duration = preview?.durationMinutes ?? appointmentDuration(appointment);
  const staff = staffOf(appointment);
  const name = patientName(appointment);

  if (size === 'xs') {
    return (
      <span className="cal-block__line">
        <StatusIcon status={appointment.status} size={11} />
        <span className="cal-block__time">{clock(start)}</span>
        <span className="cal-block__name">{name}</span>
      </span>
    );
  }

  return (
    <>
      <span className="cal-block__line">
        <StatusIcon status={appointment.status} size={11} />
        <span className="cal-block__time">{size === 'md' || preview ? clockRange(start, duration) : clock(start)}</span>
        <span className="cal-block__signs">
          {conflictWith && conflictWith.length > 0 && (
            <AlertTriangle size={12} strokeWidth={2.4} className="cal-sign cal-sign--warning" aria-hidden="true" />
          )}
          {lacksReservation(appointment) && (
            <CircleDollarSign size={12} strokeWidth={2.2} className="cal-sign cal-sign--warning" aria-hidden="true" />
          )}
          {(appointment.rescheduleCount ?? 0) > 0 && (
            <History size={12} strokeWidth={2.2} className="cal-sign" aria-hidden="true" />
          )}
        </span>
      </span>
      <span className="cal-block__name">{name}</span>
      {size === 'md' && <span className="cal-block__treatment">{treatmentSummary(appointment)}</span>}
      {size === 'md' && staff.length > 0 && (
        <span className="cal-block__staff" aria-hidden="true">
          {staff.slice(0, 3).map((person) => (
            <span key={person.id} className="cal-staff-chip" title={person.name}>
              {initials(person.name)}
            </span>
          ))}
        </span>
      )}
    </>
  );
};
