import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Appointment, Role } from '../../types';
import {
  appointmentDuration,
  appointmentSpan,
  appointmentStart,
  canMoveAppointment,
  daySummary,
  statusClass,
} from '../../utils/calendarAppointments';
import {
  atMinutes,
  dayKey,
  DEFAULT_DURATION_MINUTES,
  hourRange,
  isPastDay,
  isSameCalendarDay,
  MIN_DURATION_MINUTES,
  minutesOfDay,
  packColumns,
  SLOT_MINUTES,
  snapMinutes,
} from '../../utils/calendarGrid';
import { clock, clockOfMinutes, countText, hourLabel, longDate, weekdayShort } from '../../utils/calendarTexts';
import { appointmentAriaLabel, AppointmentBlockContent } from './AppointmentBlockContent';

/** Un cambio de hora o de duración pedido desde la agenda; se guarda después de confirmarlo. */
export interface ScheduleChange {
  appointment: Appointment;
  start: Date;
  durationMinutes: number;
}

interface Props {
  days: Date[];
  /** Las citas a dibujar (ya filtradas). */
  appointments: Appointment[];
  pxPerMinute: number;
  role?: Role;
  now: Date;
  /** Por cita, quién figura en otra cita a la misma hora. */
  conflicts: Map<string, string[]>;
  /** Cambio esperando confirmación: la cita se dibuja ya en su nuevo lugar. */
  pendingChange?: ScheduleChange | null;
  selectedId?: string | null;
  onSelect: (appointment: Appointment, anchor: HTMLElement) => void;
  /** Sólo en la vista de semana: ir al día. */
  onDayClick?: (day: Date) => void;
  onCreate: (start: Date, durationMinutes: number) => void;
  onChangeRequest: (change: ScheduleChange) => void;
}

type Drag =
  | { mode: 'move'; appointment: Appointment; grabOffset: number; dayIndex: number; start: number; duration: number; valid: boolean; active: boolean }
  | { mode: 'resize-top' | 'resize-bottom'; appointment: Appointment; dayIndex: number; start: number; duration: number; valid: boolean; active: boolean }
  | { mode: 'create'; anchor: number; dayIndex: number; start: number; duration: number; valid: boolean; active: boolean };

/** Distancia (px) a partir de la cual un clic sostenido pasa a ser un arrastre. */
const DRAG_THRESHOLD = 5;
const DAY_MINUTES = 24 * 60;

const blockSize = (height: number): 'xs' | 'sm' | 'md' => (height < 34 ? 'xs' : height < 62 ? 'sm' : 'md');

/**
 * La cuadrícula de horas de las vistas Día y Semana (una sola: antes eran dos
 * copias y cada una tenía sus propias reglas). Con el mouse se arrastra una
 * cita para moverla, se estira de sus bordes para cambiar la duración y se
 * arrastra sobre un hueco para crear una. En pantallas táctiles nada se
 * arrastra: se toca la cita y se usa «Reagendar».
 */
export const TimeGrid: React.FC<Props> = ({
  days,
  appointments,
  pxPerMinute,
  role,
  now,
  conflicts,
  pendingChange,
  selectedId,
  onSelect,
  onDayClick,
  onCreate,
  onChangeRequest,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dragRef = useRef<{ drag: Drag; originX: number; originY: number } | null>(null);
  /** Un arrastre termina con un `click` sobre la cita: ese no debe abrirla. */
  const suppressClickRef = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<{ dayIndex: number; minute: number } | null>(null);
  /** En táctil, el hueco tocado: muestra el botón «Nueva cita» de esa hora. */
  const [touchSlot, setTouchSlot] = useState<{ dayIndex: number; minute: number } | null>(null);

  const byDay = useMemo(() => {
    const map = new Map<string, Appointment[]>();
    for (const appointment of appointments) {
      const key = dayKey(appointmentStart(appointment));
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(appointment);
    }
    return map;
  }, [appointments]);

  const { startHour, endHour } = useMemo(
    () => hourRange(days.flatMap((day) => (byDay.get(dayKey(day)) ?? []).map(appointmentSpan))),
    [days, byDay],
  );
  const viewStart = startHour * 60;
  const viewEnd = endHour * 60;
  const hours = Array.from({ length: endHour - startHour }, (_, index) => startHour + index);
  const toPx = (minutes: number) => (minutes - viewStart) * pxPerMinute;

  // Al cambiar de fechas, la agenda se abre en la hora actual (o en la primera cita).
  const rangeKey = `${dayKey(days[0])}:${days.length}`;
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const today = days.find((day) => isSameCalendarDay(day, new Date()));
    const firstAppointment = Math.min(
      ...days.flatMap((day) => (byDay.get(dayKey(day)) ?? []).map((appointment) => appointmentSpan(appointment).start)),
    );
    const target = today
      ? minutesOfDay(new Date()) - 90
      : Number.isFinite(firstAppointment)
        ? firstAppointment - 30
        : viewStart;
    container.scrollTop = Math.max(0, (target - viewStart) * pxPerMinute);
    // Sólo al cambiar de fechas o de densidad: no al refrescar las citas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, pxPerMinute]);

  const minuteAt = useCallback(
    (dayIndex: number, clientY: number): number => {
      const column = columnRefs.current[dayIndex];
      if (!column) return viewStart;
      return (clientY - column.getBoundingClientRect().top) / pxPerMinute + viewStart;
    },
    [pxPerMinute, viewStart],
  );

  const dayIndexAt = useCallback(
    (clientX: number, fallback: number): number => {
      for (let index = 0; index < days.length; index += 1) {
        const rect = columnRefs.current[index]?.getBoundingClientRect();
        if (rect && clientX >= rect.left && clientX < rect.right) return index;
      }
      return fallback;
    },
    [days.length],
  );

  const finishDrag = useCallback(
    (commit: boolean) => {
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!current) return;
      const { drag: done } = current;
      const { active } = done;
      if (active) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
      if (!commit || !done.valid) return;
      const start = atMinutes(days[done.dayIndex], done.start);
      if (done.mode === 'create') {
        // Un clic sin arrastrar crea la cita de una hora en ese punto.
        onCreate(active ? start : atMinutes(days[done.dayIndex], done.anchor), active ? done.duration : DEFAULT_DURATION_MINUTES);
        return;
      }
      if (!active) return;
      const unchanged =
        start.getTime() === appointmentStart(done.appointment).getTime() &&
        done.duration === appointmentDuration(done.appointment);
      if (!unchanged) onChangeRequest({ appointment: done.appointment, start, durationMinutes: done.duration });
    },
    [days, onChangeRequest, onCreate],
  );

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      if (
        !current.drag.active &&
        Math.hypot(event.clientX - current.originX, event.clientY - current.originY) < DRAG_THRESHOLD
      ) {
        return;
      }
      const previous: Drag = { ...current.drag, active: true };
      let next: Drag;
      if (previous.mode === 'move') {
        const dayIndex = dayIndexAt(event.clientX, previous.dayIndex);
        const latest = Math.max(viewStart, Math.min(viewEnd, DAY_MINUTES) - previous.duration);
        const start = Math.min(latest, Math.max(viewStart, snapMinutes(minuteAt(dayIndex, event.clientY) - previous.grabOffset)));
        next = { ...previous, dayIndex, start, valid: !isPastDay(days[dayIndex]) };
      } else if (previous.mode === 'create') {
        const pointer = Math.min(viewEnd - SLOT_MINUTES, Math.max(viewStart, snapMinutes(minuteAt(previous.dayIndex, event.clientY), 'floor')));
        const start = Math.min(previous.anchor, pointer);
        const end = Math.max(previous.anchor, pointer) + SLOT_MINUTES;
        next = { ...previous, start, duration: Math.max(MIN_DURATION_MINUTES, end - start) };
      } else if (previous.mode === 'resize-bottom') {
        const end = Math.min(DAY_MINUTES, Math.max(previous.start + MIN_DURATION_MINUTES, snapMinutes(minuteAt(previous.dayIndex, event.clientY))));
        next = { ...previous, duration: end - previous.start };
      } else {
        const end = previous.start + previous.duration;
        const start = Math.max(0, Math.min(end - MIN_DURATION_MINUTES, snapMinutes(minuteAt(previous.dayIndex, event.clientY))));
        next = { ...previous, start, duration: end - start };
      }
      current.drag = next;
      setDrag(next);
      setHover(null);
    },
    [dayIndexAt, days, minuteAt, viewEnd, viewStart],
  );

  // Mientras se arrastra, el mouse puede salir de la cuadrícula: se escucha en la ventana.
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onUp = () => finishDrag(true);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finishDrag(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey);
    };
  }, [dragging, finishDrag, onPointerMove]);

  const beginDrag = (event: React.PointerEvent, initial: Drag) => {
    // Arrastrar es cosa del mouse o del lápiz; con el dedo, la página se desplaza.
    if (event.button !== 0 || event.pointerType === 'touch') return;
    event.preventDefault();
    dragRef.current = { drag: initial, originX: event.clientX, originY: event.clientY };
    setDrag(initial);
    setTouchSlot(null);
  };

  const pendingDayIndex = pendingChange ? days.findIndex((day) => isSameCalendarDay(day, pendingChange.start)) : -1;

  return (
    <div
      className={`cal-timegrid ${drag?.active ? 'is-dragging' : ''}`}
      style={{ '--cal-days': days.length, '--cal-hour-px': `${60 * pxPerMinute}px` } as React.CSSProperties}
    >
      <div className="cal-scroll" ref={scrollRef}>
        <div className="cal-grid cal-grid--head">
          <div className="cal-corner" aria-hidden="true" />
          {days.map((day) => {
            const summary = daySummary(byDay.get(dayKey(day)) ?? []);
            const today = isSameCalendarDay(day, now);
            const content = (
              <>
                <span className="cal-dayhead__weekday">{weekdayShort(day)}</span>
                <span className="cal-dayhead__number">{day.getDate()}</span>
                <span className="cal-dayhead__summary">
                  {summary.total === 0 ? 'Sin citas' : countText(summary.total, 'cita', 'citas')}
                </span>
                {summary.withoutReservation > 0 && (
                  <span className="cal-dayhead__summary cal-dayhead__warning">{summary.withoutReservation} sin reserva</span>
                )}
              </>
            );
            const className = `cal-dayhead ${today ? 'is-today' : ''} ${isPastDay(day, now) ? 'is-past' : ''}`;
            return onDayClick ? (
              <button
                key={dayKey(day)}
                type="button"
                className={className}
                onClick={() => onDayClick(day)}
                aria-label={`Ver el día ${longDate(day)}${today ? ' (hoy)' : ''}: ${
                  summary.total === 0 ? 'sin citas' : countText(summary.total, 'cita', 'citas')
                }`}
              >
                {content}
              </button>
            ) : (
              <div key={dayKey(day)} className={className}>
                {content}
              </div>
            );
          })}
        </div>

        <div className="cal-grid cal-grid--body">
          <div className="cal-hours" aria-hidden="true">
            {hours.map((hour) => (
              <div key={hour} className="cal-hour">
                <span>{hourLabel(hour)}</span>
              </div>
            ))}
          </div>

          {days.map((day, dayIndex) => {
            const key = dayKey(day);
            const dayAppointments = byDay.get(key) ?? [];
            const layout = packColumns(dayAppointments.map(appointmentSpan));
            const past = isPastDay(day, now);
            const today = isSameCalendarDay(day, now);
            const nowMinutes = minutesOfDay(now);
            const preview = drag?.active && drag.dayIndex === dayIndex ? drag : null;
            const slot = touchSlot?.dayIndex === dayIndex ? touchSlot : null;
            const hovered = !drag && hover?.dayIndex === dayIndex ? hover : null;

            return (
              <div
                key={key}
                ref={(element) => {
                  columnRefs.current[dayIndex] = element;
                }}
                className={`cal-col ${today ? 'is-today' : ''} ${past ? 'is-past' : ''}`}
                style={{ height: (viewEnd - viewStart) * pxPerMinute }}
                onPointerDown={(event) => {
                  if (past) return;
                  const anchor = Math.min(viewEnd - SLOT_MINUTES, Math.max(viewStart, snapMinutes(minuteAt(dayIndex, event.clientY), 'floor')));
                  beginDrag(event, { mode: 'create', anchor, dayIndex, start: anchor, duration: DEFAULT_DURATION_MINUTES, valid: true, active: false });
                }}
                onPointerMove={(event) => {
                  if (past || drag || event.pointerType !== 'mouse') return;
                  if ((event.target as HTMLElement).closest('.cal-block, .cal-newslot')) {
                    setHover(null);
                    return;
                  }
                  const minute = Math.min(viewEnd - SLOT_MINUTES, Math.max(viewStart, snapMinutes(minuteAt(dayIndex, event.clientY), 'floor')));
                  setHover((current) => (current?.dayIndex === dayIndex && current.minute === minute ? current : { dayIndex, minute }));
                }}
                onPointerLeave={() => setHover(null)}
                onClick={(event) => {
                  // Con el dedo no hay «pasar por encima»: tocar un hueco ofrece crear la cita ahí.
                  if (past || (event.nativeEvent as PointerEvent).pointerType !== 'touch') return;
                  if ((event.target as HTMLElement).closest('.cal-block, .cal-newslot')) return;
                  const minute = Math.min(viewEnd - SLOT_MINUTES, Math.max(viewStart, snapMinutes(minuteAt(dayIndex, event.clientY), 'floor')));
                  setTouchSlot({ dayIndex, minute });
                }}
              >
                {hovered && (
                  <div
                    className="cal-hoverslot"
                    style={{ top: toPx(hovered.minute), height: DEFAULT_DURATION_MINUTES * pxPerMinute }}
                    aria-hidden="true"
                  >
                    <Plus size={12} strokeWidth={2.4} /> {clockOfMinutes(hovered.minute)}
                  </div>
                )}

                {slot && (
                  <button
                    type="button"
                    className="cal-newslot"
                    style={{ top: toPx(slot.minute), height: DEFAULT_DURATION_MINUTES * pxPerMinute }}
                    onClick={(event) => {
                      event.stopPropagation();
                      setTouchSlot(null);
                      onCreate(atMinutes(day, slot.minute), DEFAULT_DURATION_MINUTES);
                    }}
                  >
                    <Plus size={14} strokeWidth={2.4} aria-hidden="true" /> Nueva cita · {clockOfMinutes(slot.minute)}
                  </button>
                )}

                {dayAppointments.map((appointment) => {
                  const span = appointmentSpan(appointment);
                  const place = layout.get(appointment.id) ?? { column: 0, columns: 1 };
                  const height = Math.max((span.end - span.start) * pxPerMinute, 22);
                  const movable = canMoveAppointment(appointment, role, now);
                  const moving =
                    (drag?.active && drag.mode !== 'create' && drag.appointment.id === appointment.id) ||
                    pendingChange?.appointment.id === appointment.id;
                  const conflictWith = conflicts.get(appointment.id);
                  return (
                    <div
                      key={appointment.id}
                      role="button"
                      tabIndex={0}
                      aria-haspopup="dialog"
                      aria-label={appointmentAriaLabel(appointment, conflictWith)}
                      className={[
                        'cal-block',
                        statusClass(appointment.status),
                        `cal-block--${blockSize(height)}`,
                        movable ? 'is-movable' : '',
                        moving ? 'is-moving' : '',
                        conflictWith ? 'has-conflict' : '',
                        selectedId === appointment.id ? 'is-selected' : '',
                      ].join(' ')}
                      style={{
                        top: toPx(span.start),
                        height,
                        left: `calc(${(place.column / place.columns) * 100}% + 2px)`,
                        width: `calc(${100 / place.columns}% - 4px)`,
                      }}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        if (!movable) return;
                        beginDrag(event, {
                          mode: 'move',
                          appointment,
                          grabOffset: minuteAt(dayIndex, event.clientY) - span.start,
                          dayIndex,
                          start: span.start,
                          duration: span.end - span.start,
                          valid: true,
                          active: false,
                        });
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (suppressClickRef.current) return;
                        setTouchSlot(null);
                        onSelect(appointment, event.currentTarget);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelect(appointment, event.currentTarget);
                        }
                      }}
                    >
                      {movable && height >= 34 && (
                        <span
                          className="cal-resize cal-resize--top"
                          aria-hidden="true"
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            beginDrag(event, { mode: 'resize-top', appointment, dayIndex, start: span.start, duration: span.end - span.start, valid: true, active: false });
                          }}
                        />
                      )}
                      <AppointmentBlockContent appointment={appointment} size={blockSize(height)} conflictWith={conflictWith} />
                      {movable && height >= 34 && (
                        <span
                          className="cal-resize cal-resize--bottom"
                          aria-hidden="true"
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            beginDrag(event, { mode: 'resize-bottom', appointment, dayIndex, start: span.start, duration: span.end - span.start, valid: true, active: false });
                          }}
                        />
                      )}
                    </div>
                  );
                })}

                {preview && preview.mode === 'create' && (
                  <div className="cal-ghost cal-ghost--new" style={{ top: toPx(preview.start), height: preview.duration * pxPerMinute }}>
                    Nueva cita · {clockOfMinutes(preview.start)} – {clockOfMinutes(preview.start + preview.duration)}
                  </div>
                )}

                {preview && preview.mode !== 'create' && (
                  <div
                    className={`cal-ghost ${statusClass(preview.appointment.status)} ${preview.valid ? '' : 'is-invalid'}`}
                    style={{ top: toPx(preview.start), height: Math.max(preview.duration * pxPerMinute, 22) }}
                  >
                    {preview.valid ? (
                      <AppointmentBlockContent
                        appointment={preview.appointment}
                        size={blockSize(preview.duration * pxPerMinute) === 'xs' ? 'xs' : 'sm'}
                        preview={{ start: atMinutes(day, preview.start), durationMinutes: preview.duration }}
                      />
                    ) : (
                      <span className="cal-block__name">Ese día ya pasó</span>
                    )}
                  </div>
                )}

                {pendingChange && pendingDayIndex === dayIndex && !drag && (
                  <div
                    className={`cal-ghost ${statusClass(pendingChange.appointment.status)}`}
                    style={{
                      top: toPx(minutesOfDay(pendingChange.start)),
                      height: Math.max(pendingChange.durationMinutes * pxPerMinute, 22),
                    }}
                  >
                    <AppointmentBlockContent
                      appointment={pendingChange.appointment}
                      size="sm"
                      preview={{ start: pendingChange.start, durationMinutes: pendingChange.durationMinutes }}
                    />
                  </div>
                )}

                {today && nowMinutes >= viewStart && nowMinutes <= viewEnd && (
                  <div className="cal-now" style={{ top: toPx(nowMinutes) }} aria-hidden="true">
                    <span className="cal-now__label">{clock(now)}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
