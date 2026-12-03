import React, { useMemo } from 'react';
import { AlertTriangle, ChevronRight, CircleDollarSign } from 'lucide-react';
import { Appointment } from '../../types';
import {
  appointmentDuration,
  appointmentStart,
  daySummary,
  lacksReservation,
  patientName,
  statusClass,
  statusLabel,
  treatmentSummary,
} from '../../utils/calendarAppointments';
import { dayKey, isSameCalendarDay } from '../../utils/calendarGrid';
import { clock, countText, longDate, minutesText } from '../../utils/calendarTexts';
import { appointmentAriaLabel, StatusIcon } from './AppointmentBlockContent';

interface Props {
  days: Date[];
  appointments: Appointment[];
  now: Date;
  conflicts: Map<string, string[]>;
  selectedId?: string | null;
  onSelect: (appointment: Appointment, anchor: HTMLElement) => void;
}

/**
 * La semana como lista, para el celular: siete columnas no caben en 375 px.
 * Cada cita es una fila que se toca; nada se arrastra.
 */
export const AgendaView: React.FC<Props> = ({ days, appointments, now, conflicts, selectedId, onSelect }) => {
  const byDay = useMemo(() => {
    const map = new Map<string, Appointment[]>();
    for (const appointment of appointments) {
      const key = dayKey(appointmentStart(appointment));
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(appointment);
    }
    for (const list of map.values()) list.sort((a, b) => appointmentStart(a).getTime() - appointmentStart(b).getTime());
    return map;
  }, [appointments]);

  return (
    <div className="cal-agenda">
      {days.map((day) => {
        const list = byDay.get(dayKey(day)) ?? [];
        const summary = daySummary(list);
        const today = isSameCalendarDay(day, now);
        return (
          <section key={dayKey(day)} className={`cal-agenda__day ${today ? 'is-today' : ''}`}>
            <h3 className="cal-agenda__title">
              <span>
                {longDate(day)}
                {today && <span className="cal-agenda__today">Hoy</span>}
              </span>
              <span className="cal-agenda__count">
                {summary.total === 0 ? 'Sin citas' : countText(summary.total, 'cita', 'citas')}
              </span>
            </h3>
            {list.length > 0 && (
              <ul className="cal-agenda__list">
                {list.map((appointment) => {
                  const conflictWith = conflicts.get(appointment.id);
                  return (
                    <li key={appointment.id}>
                      <button
                        type="button"
                        className={`cal-agenda__item ${statusClass(appointment.status)} ${
                          selectedId === appointment.id ? 'is-selected' : ''
                        }`}
                        aria-haspopup="dialog"
                        aria-label={appointmentAriaLabel(appointment, conflictWith)}
                        onClick={(event) => onSelect(appointment, event.currentTarget)}
                      >
                        <span className="cal-agenda__time">
                          <strong>{clock(appointmentStart(appointment))}</strong>
                          <span>{minutesText(appointmentDuration(appointment))}</span>
                        </span>
                        <span className="cal-agenda__body">
                          <span className="cal-agenda__name">{patientName(appointment)}</span>
                          <span className="cal-agenda__treatment">{treatmentSummary(appointment)}</span>
                          <span className="cal-agenda__status">
                            <StatusIcon status={appointment.status} size={12} /> {statusLabel(appointment.status)}
                            {lacksReservation(appointment) && (
                              <span className="cal-agenda__flag">
                                <CircleDollarSign size={12} aria-hidden="true" /> Sin reserva
                              </span>
                            )}
                            {conflictWith && (
                              <span className="cal-agenda__flag">
                                <AlertTriangle size={12} aria-hidden="true" /> Cruce de horario
                              </span>
                            )}
                          </span>
                        </span>
                        <ChevronRight size={18} aria-hidden="true" className="cal-agenda__chevron" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
};
