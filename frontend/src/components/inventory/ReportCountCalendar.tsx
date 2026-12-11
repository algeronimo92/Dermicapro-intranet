import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatTime } from '../../utils/dateUtils';
import { apiErrorMessage, inventoryService, todayKey, type CountDay } from '../../services/inventory.service';
import { calendarCells, countCalendarRange, countDaysSummary } from './ReportRules';

const WEEKDAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
const monthDay = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const longDay = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const fmt = (f: Intl.DateTimeFormat, day: string) => f.format(new Date(`${day}T12:00:00Z`));

/**
 * Qué días hubo conteo y cuáles no, sin juzgarlos: el sistema no sabe qué días
 * abre la clínica, así que no avisa «ayer no se contó» (serían falsas alarmas
 * cada día de descanso). Tocar un día con conteo muestra quién y a qué hora.
 */
export function ReportCountCalendar({ from, to }: { from: string; to: string }) {
  const range = useMemo(() => countCalendarRange(from, to), [from, to]);
  const key = `${range.from}|${range.to}`;
  // Cada resultado guarda de qué rango es: así "cargando" se deduce sin más estado.
  const [result, setResult] = useState<{ key: string; days?: CountDay[]; error?: string } | null>(null);
  const [picked, setPicked] = useState<{ key: string; date: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    inventoryService.getCountDays({ from: range.from, to: range.to })
      .then(list => { if (!cancelled) setResult({ key, days: list }); })
      .catch(err => { if (!cancelled) setResult({ key, error: apiErrorMessage(err, 'No se pudieron cargar los días con conteo') }); });
    return () => { cancelled = true; };
  }, [key, range.from, range.to]);

  const current = result?.key === key ? result : null;
  const loading = !current;
  const error = current?.error ?? null;
  const days = current?.days ?? [];
  const today = todayKey();
  const summary = countDaysSummary(days, today);
  const cells = calendarCells(days);
  // Por defecto, el último día con conteo.
  const selected = picked?.key === key ? picked.date : [...days].reverse().find(d => d.counts.length > 0)?.date ?? null;
  const setSelected = (date: string) => setPicked({ key, date });
  const selectedDay = days.find(d => d.date === selected);

  if (error) return <div className="alert alert-error" role="alert">{error}</div>;

  return (
    <div className="report-calendar" aria-busy={loading}>
      <p className="report-hint">
        {range.trimmed && `Se muestran los últimos 93 días del periodo. `}
        {days.length > 0 && (
          <>
            <strong>{summary.withCount}</strong> {summary.withCount === 1 ? 'día con conteo' : 'días con conteo'} ·{' '}
            <strong>{summary.withoutCount}</strong> {summary.withoutCount === 1 ? 'día sin conteo' : 'días sin conteo'}
            {' '}({fmt(monthDay, range.from)} – {fmt(monthDay, range.to)}).
          </>
        )}
      </p>
      <ol className="report-calendar__grid" aria-label="Días con conteo">
        {WEEKDAYS.map((d, i) => <li key={`w${i}`} className="report-calendar__weekday" aria-hidden>{d}</li>)}
        {cells.map((day, i) => {
          if (!day) return <li key={`blank-${i}`} className="report-calendar__blank" aria-hidden />;
          const done = day.counts.length > 0;
          const dayNumber = Number(day.date.slice(8));
          const status = done ? `${day.counts.length} conteo(s)` : day.date > today ? 'todavía no llega' : 'sin conteo';
          const label = `${fmt(longDay, day.date)}: ${status}`;
          return (
            <li key={day.date}>
              {done ? (
                <button
                  type="button"
                  className={`report-calendar__day is-done${selected === day.date ? ' is-selected' : ''}`}
                  aria-label={label} aria-pressed={selected === day.date}
                  onClick={() => setSelected(day.date)}
                >
                  <span aria-hidden>{dayNumber}</span>
                  <span className="report-calendar__mark" aria-hidden>{day.counts.length > 1 ? day.counts.length : '✓'}</span>
                </button>
              ) : (
                <span className={`report-calendar__day${day.date === today ? ' is-today' : ''}${day.date > today ? ' is-future' : ''}`}>
                  <span aria-hidden>{dayNumber}</span>
                  <span className="report-sr-only">{label}</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {selectedDay && (
        <div className="report-calendar__detail">
          <h4>{fmt(longDay, selectedDay.date)}</h4>
          <ul>
            {selectedDay.counts.map(c => (
              <li key={c.id}>
                <Link to={`/inventory/counts/${c.id}`}>
                  {formatTime(c.createdAt)} · {c.createdBy.firstName} {c.createdBy.lastName}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
