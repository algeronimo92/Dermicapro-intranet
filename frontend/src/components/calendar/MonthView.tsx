import React, { useMemo } from 'react';
import { Appointment } from '../../types';
import { appointmentStart, daySummary, patientName, statusClass } from '../../utils/calendarAppointments';
import { dayKey, isPastDay, isSameCalendarDay, monthGridDays } from '../../utils/calendarGrid';
import { clock, countText, longDate } from '../../utils/calendarTexts';
import { appointmentAriaLabel, StatusIcon } from './AppointmentBlockContent';

interface Props {
  date: Date;
  appointments: Appointment[];
  now: Date;
  selectedId?: string | null;
  onSelect: (appointment: Appointment, anchor: HTMLElement) => void;
  onDayClick: (day: Date) => void;
}

const WEEKDAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
/** Citas que caben en la celda de un día; el resto se resume en «+N más». */
const MAX_PER_DAY = 3;

/** El mes en semanas de lunes a domingo, igual que la vista de semana. */
export const MonthView: React.FC<Props> = ({ date, appointments, now, selectedId, onSelect, onDayClick }) => {
  const days = useMemo(() => monthGridDays(date), [date]);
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
    <div className="cal-month">
      <div className="cal-month__weekdays" aria-hidden="true">
        {WEEKDAYS.map((name) => (
          <div key={name}>{name}</div>
        ))}
      </div>
      <div className="cal-month__grid">
        {days.map((day) => {
          const list = byDay.get(dayKey(day)) ?? [];
          const summary = daySummary(list);
          const today = isSameCalendarDay(day, now);
          const outside = day.getMonth() !== date.getMonth();
          const dayLabel = `Ver el día ${longDate(day)}${today ? ' (hoy)' : ''}: ${
            summary.total === 0 ? 'sin citas' : countText(summary.total, 'cita', 'citas')
          }`;
          return (
            <div
              key={dayKey(day)}
              className={`cal-month__cell ${today ? 'is-today' : ''} ${outside ? 'is-outside' : ''} ${
                isPastDay(day, now) ? 'is-past' : ''
              }`}
            >
              <button type="button" className="cal-month__day" onClick={() => onDayClick(day)} aria-label={dayLabel}>
                <span className="cal-month__number">{day.getDate()}</span>
                {summary.total > 0 && <span className="cal-month__count">{summary.total}</span>}
              </button>
              <div className="cal-month__items">
                {list.slice(0, MAX_PER_DAY).map((appointment) => (
                  <button
                    key={appointment.id}
                    type="button"
                    className={`cal-month__item ${statusClass(appointment.status)} ${
                      selectedId === appointment.id ? 'is-selected' : ''
                    }`}
                    aria-haspopup="dialog"
                    aria-label={appointmentAriaLabel(appointment)}
                    onClick={(event) => onSelect(appointment, event.currentTarget)}
                  >
                    <StatusIcon status={appointment.status} size={10} />
                    <span className="cal-month__time">{clock(appointmentStart(appointment))}</span>
                    <span className="cal-month__name">{patientName(appointment)}</span>
                  </button>
                ))}
                {list.length > MAX_PER_DAY && (
                  <button type="button" className="cal-month__more" onClick={() => onDayClick(day)}>
                    +{list.length - MAX_PER_DAY} más
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
