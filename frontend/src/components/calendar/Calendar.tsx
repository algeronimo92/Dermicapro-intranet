import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Rows3, Rows4, Search, X } from 'lucide-react';
import { Appointment, Role } from '../../types';
import { DatePicker } from '../DatePicker';
import { Select } from '../Select';
import {
  applyFilters,
  appointmentStart,
  type CalendarFilters,
  DEFAULT_FILTERS,
  filterOptions,
  hasActiveFilters,
  matchesExceptStatus,
  staffConflicts,
  statusClass,
  statusLabel,
  STATUS_ORDER,
} from '../../utils/calendarAppointments';
import {
  type CalendarView,
  dayKey,
  isSameCalendarDay,
  shiftDate,
  startOfDay,
  visibleDays,
  weekDays,
} from '../../utils/calendarGrid';
import { dayTitle, monthTitle, weekTitle } from '../../utils/calendarTexts';
import { parseLocalDate } from '../../utils/dateUtils';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { AgendaView } from './AgendaView';
import { AppointmentPopover } from './AppointmentPopover';
import { StatusIcon } from './AppointmentBlockContent';
import { MonthView } from './MonthView';
import { type ScheduleChange, TimeGrid } from './TimeGrid';
import '../../styles/calendar.css';

interface Props {
  /** Todas las citas de los días en pantalla, con las canceladas. */
  appointments: Appointment[];
  date: Date;
  view: CalendarView;
  onDateChange: (date: Date) => void;
  onViewChange: (view: CalendarView) => void;
  filters: CalendarFilters;
  onFiltersChange: (filters: CalendarFilters) => void;
  /** Se están trayendo las citas (al cambiar de fechas o al actualizar). */
  refreshing: boolean;
  role?: Role;
  /** Cambio de horario esperando confirmación. */
  pendingChange: ScheduleChange | null;
  onOpen: (appointment: Appointment) => void;
  onNew: () => void;
  onCreate: (start: Date, durationMinutes: number) => void;
  onChangeRequest: (change: ScheduleChange) => void;
  onReschedule: (appointment: Appointment) => void;
  onNoShow: (appointment: Appointment) => void;
  onRefresh: () => void;
  /** Aviso bajo la barra (por ejemplo, «Cita movida · Deshacer»). */
  notice?: React.ReactNode;
}

const VIEWS: Array<{ value: CalendarView; label: string; key: string }> = [
  { value: 'day', label: 'Día', key: 'D' },
  { value: 'week', label: 'Semana', key: 'S' },
  { value: 'month', label: 'Mes', key: 'M' },
];

interface Prefs {
  density: 'compact' | 'comfortable';
  hideSunday: boolean;
}

const PREFS_KEY = 'dermicapro.calendar.prefs';
const PX_PER_MINUTE: Record<Prefs['density'], number> = { compact: 1, comfortable: 1.5 };

/** Preferencias de quien usa la agenda en este navegador; si no se pueden leer, valen las de siempre. */
function readPrefs(): Prefs {
  const fallback: Prefs = { density: 'comfortable', hideSunday: false };
  try {
    const stored = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<Prefs> | null;
    return {
      density: stored?.density === 'compact' ? 'compact' : fallback.density,
      hideSunday: stored?.hideSunday === true,
    };
  } catch {
    return fallback;
  }
}

const isTyping = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  return !!element?.closest('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="combobox"]');
};

/**
 * La agenda de citas: día, semana y mes. No guarda nada por sí misma: avisa a
 * la pantalla de lo que la persona quiere hacer (abrir, crear, mover) y la
 * pantalla lo confirma y lo guarda.
 */
export const Calendar: React.FC<Props> = ({
  appointments,
  date,
  view,
  onDateChange,
  onViewChange,
  filters,
  onFiltersChange,
  refreshing,
  role,
  pendingChange,
  onOpen,
  onNew,
  onCreate,
  onChangeRequest,
  onReschedule,
  onNoShow,
  onRefresh,
  notice,
}) => {
  const narrow = useMediaQuery('(max-width: 640px)');
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [now, setNow] = useState(() => new Date());
  const [selected, setSelected] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const touchRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const updatePrefs = (next: Prefs) => {
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // Sin almacenamiento (navegación privada): la preferencia dura lo que la pantalla.
    }
  };

  const filtered = useMemo(() => applyFilters(appointments, filters), [appointments, filters]);
  const conflicts = useMemo(() => staffConflicts(appointments), [appointments]);
  const options = useMemo(() => filterOptions(appointments), [appointments]);
  const statusCounts = useMemo(() => {
    const matching = appointments.filter((appointment) => matchesExceptStatus(appointment, filters));
    return new Map(STATUS_ORDER.map((status) => [status, matching.filter((appointment) => appointment.status === status).length]));
  }, [appointments, filters]);

  const days = useMemo(() => {
    if (view !== 'week') return visibleDays(view, date);
    const week = weekDays(date);
    if (!prefs.hideSunday) return week;
    // Un domingo con citas se muestra aunque se haya pedido ocultarlo: esconderlas sería peor.
    const sunday = week[6];
    const sundayHasAppointments = filtered.some((appointment) => isSameCalendarDay(appointmentStart(appointment), sunday));
    return sundayHasAppointments ? week : week.slice(0, 6);
  }, [view, date, prefs.hideSunday, filtered]);

  const title = view === 'month' ? monthTitle(date) : view === 'week' ? weekTitle(weekDays(date)[0], weekDays(date)[6]) : dayTitle(date);

  const go = useCallback((direction: -1 | 1) => onDateChange(shiftDate(view, date, direction)), [view, date, onDateChange]);
  const goToday = useCallback(() => onDateChange(startOfDay(new Date())), [onDateChange]);
  const openDay = useCallback(
    (day: Date) => {
      onDateChange(day);
      onViewChange('day');
    },
    [onDateChange, onViewChange],
  );

  const closePopover = useCallback(() => setSelected(null), []);
  const selectedAppointment = selected ? appointments.find((appointment) => appointment.id === selected.id) : undefined;
  const handleSelect = useCallback((appointment: Appointment, anchor: HTMLElement) => {
    setSelected((current) => (current?.id === appointment.id ? null : { id: appointment.id, anchor }));
  }, []);

  // Atajos: T hoy, ← → navegar, D/S/M vistas, N nueva cita, / buscar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTyping(event.target) || document.querySelector('.modal-overlay')) return;
      const key = event.key.toLowerCase();
      if (key === 't') goToday();
      else if (event.key === 'ArrowLeft') go(-1);
      else if (event.key === 'ArrowRight') go(1);
      else if (key === 'd') onViewChange('day');
      else if (key === 's') onViewChange('week');
      else if (key === 'm') onViewChange('month');
      else if (key === 'n') onNew();
      else if (event.key === '/') searchRef.current?.focus();
      else return;
      event.preventDefault();
      setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, goToday, onNew, onViewChange]);

  const periodName = view === 'day' ? 'día' : view === 'week' ? 'semana' : 'mes';
  const periodTitle = view === 'day' ? 'Día' : view === 'week' ? 'Semana' : 'Mes';
  const setFilter = (patch: Partial<CalendarFilters>) => onFiltersChange({ ...filters, ...patch });
  const toggleStatus = (status: Appointment['status']) =>
    setFilter({
      hiddenStatuses: filters.hiddenStatuses.includes(status)
        ? filters.hiddenStatuses.filter((hidden) => hidden !== status)
        : [...filters.hiddenStatuses, status],
    });

  const personSelect = (label: string, all: string, value: string, people: Array<{ id: string; name: string }>, onChange: (id: string) => void) =>
    (people.length > 1 || value) && (
      <Select
        aria-label={label}
        size="sm"
        className="cal-filters__select"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        options={[{ value: '', label: all }, ...people.map((person) => ({ value: person.id, label: person.name }))]}
      />
    );

  return (
    <div className="cal">
      <div className="cal-toolbar">
        <div className="cal-toolbar__nav">
          <button type="button" className="cal-btn" onClick={goToday} title="Ir a hoy (T)">
            Hoy
          </button>
          <button type="button" className="cal-btn cal-btn--icon" onClick={() => go(-1)} aria-label={`${periodTitle} anterior`} title="Anterior (←)">
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <button type="button" className="cal-btn cal-btn--icon" onClick={() => go(1)} aria-label={`${periodTitle} siguiente`} title="Siguiente (→)">
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          <h2 className="cal-title" aria-live="polite">
            {title}
          </h2>
          <span className={`cal-refreshing ${refreshing ? 'is-on' : ''}`} role="status">
            {refreshing && (
              <>
                <RefreshCw size={14} aria-hidden="true" /> Actualizando…
              </>
            )}
          </span>
        </div>

        <div className="cal-toolbar__tools">
          <div className="cal-toolbar__jump">
            <DatePicker value={dayKey(date)} onChange={(value) => value && onDateChange(parseLocalDate(value))} placeholder="Ir a una fecha" />
          </div>
          <button type="button" className="cal-btn cal-btn--icon" onClick={onRefresh} aria-label="Actualizar la agenda" title="Actualizar">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <div className="cal-views" role="group" aria-label="Vista de la agenda">
            {VIEWS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`cal-views__btn ${view === option.value ? 'is-active' : ''}`}
                aria-pressed={view === option.value}
                title={`Vista de ${option.label.toLowerCase()} (${option.key})`}
                onClick={() => onViewChange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="cal-filters">
        <label className="cal-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={filters.search}
            onChange={(event) => setFilter({ search: event.target.value })}
            placeholder="Buscar paciente o DNI"
            aria-label="Buscar paciente por nombre o DNI en las fechas que se ven"
          />
        </label>

        <div className="cal-chips" role="group" aria-label="Estados que se muestran">
          {STATUS_ORDER.map((status) => {
            const shown = !filters.hiddenStatuses.includes(status);
            return (
              <button
                key={status}
                type="button"
                className={`cal-chip ${statusClass(status)} ${shown ? 'is-on' : ''}`}
                aria-pressed={shown}
                title={shown ? `Ocultar las citas en «${statusLabel(status)}»` : `Mostrar las citas en «${statusLabel(status)}»`}
                onClick={() => toggleStatus(status)}
              >
                <StatusIcon status={status} size={12} />
                {statusLabel(status)}
                <span className="cal-chip__count">{statusCounts.get(status) ?? 0}</span>
              </button>
            );
          })}
        </div>

        {personSelect('Filtrar por quién atiende', 'Atiende: todos', filters.staffId, options.staff, (staffId) => setFilter({ staffId }))}
        {personSelect('Filtrar por quién agendó', 'Agendó: todos', filters.sellerId, options.sellers, (sellerId) => setFilter({ sellerId }))}
        {personSelect('Filtrar por servicio', 'Servicio: todos', filters.serviceId, options.services, (serviceId) => setFilter({ serviceId }))}

        {hasActiveFilters(filters) && (
          <button type="button" className="cal-link" onClick={() => onFiltersChange(DEFAULT_FILTERS)}>
            <X size={14} aria-hidden="true" /> Quitar filtros
          </button>
        )}

        {view !== 'month' && !(narrow && view === 'week') && (
          <div className="cal-prefs">
            {view === 'week' && (
              <label className="cal-check">
                <input
                  type="checkbox"
                  checked={prefs.hideSunday}
                  onChange={(event) => updatePrefs({ ...prefs, hideSunday: event.target.checked })}
                />
                Ocultar domingo
              </label>
            )}
            <button
              type="button"
              className="cal-btn cal-btn--icon"
              onClick={() => updatePrefs({ ...prefs, density: prefs.density === 'compact' ? 'comfortable' : 'compact' })}
              aria-label={prefs.density === 'compact' ? 'Ver las horas más amplias' : 'Ver las horas más juntas'}
              title={prefs.density === 'compact' ? 'Horas más amplias' : 'Horas más juntas'}
            >
              {prefs.density === 'compact' ? <Rows3 size={16} aria-hidden="true" /> : <Rows4 size={16} aria-hidden="true" />}
            </button>
          </div>
        )}
      </div>

      {notice}

      {appointments.length > 0 && filtered.length === 0 && (
        <p className="cal-empty" role="status">
          Ninguna cita de este {periodName} coincide con lo que buscas.{' '}
          <button type="button" className="cal-link" onClick={() => onFiltersChange(DEFAULT_FILTERS)}>
            Quitar filtros
          </button>
        </p>
      )}

      <div
        className="cal-content"
        onTouchStart={(event) => {
          const touch = event.touches[0];
          touchRef.current = { x: touch.clientX, y: touch.clientY };
        }}
        onTouchEnd={(event) => {
          // Deslizar hacia los lados cambia de día, semana o mes.
          const origin = touchRef.current;
          touchRef.current = null;
          if (!origin || selected) return;
          const touch = event.changedTouches[0];
          const dx = touch.clientX - origin.x;
          const dy = touch.clientY - origin.y;
          if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) go(dx < 0 ? 1 : -1);
        }}
      >
        {view === 'month' && (
          <MonthView
            date={date}
            appointments={filtered}
            now={now}
            selectedId={selected?.id}
            onSelect={handleSelect}
            onDayClick={openDay}
          />
        )}
        {view === 'week' && narrow && (
          <AgendaView
            days={days}
            appointments={filtered}
            now={now}
            conflicts={conflicts}
            selectedId={selected?.id}
            onSelect={handleSelect}
          />
        )}
        {(view === 'day' || (view === 'week' && !narrow)) && (
          <TimeGrid
            days={days}
            appointments={filtered}
            pxPerMinute={PX_PER_MINUTE[prefs.density]}
            role={role}
            now={now}
            conflicts={conflicts}
            pendingChange={pendingChange}
            selectedId={selected?.id}
            onSelect={handleSelect}
            onDayClick={view === 'week' ? openDay : undefined}
            onCreate={onCreate}
            onChangeRequest={(change) => {
              setSelected(null);
              onChangeRequest(change);
            }}
          />
        )}
      </div>

      {selected && selectedAppointment && selected.anchor.isConnected && (
        <AppointmentPopover
          appointment={selectedAppointment}
          anchor={selected.anchor}
          asSheet={narrow}
          role={role}
          now={now}
          conflictWith={conflicts.get(selectedAppointment.id)}
          onClose={closePopover}
          onOpen={onOpen}
          onReschedule={(appointment) => {
            setSelected(null);
            onReschedule(appointment);
          }}
          onNoShow={(appointment) => {
            setSelected(null);
            onNoShow(appointment);
          }}
        />
      )}
    </div>
  );
};
