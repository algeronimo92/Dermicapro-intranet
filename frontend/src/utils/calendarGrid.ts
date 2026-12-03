import { addDays, getLocalDateString, getStartOfWeek } from './dateUtils';

/**
 * Geometría de la agenda: qué días muestra cada vista, qué rango hay que pedir
 * al servidor y cómo se reparten en columnas las citas que se cruzan. Sin
 * React: todo se puede probar con fechas y minutos.
 */

export type CalendarView = 'day' | 'week' | 'month';

/** Las citas se mueven y se crean en pasos de 15 minutos. */
export const SLOT_MINUTES = 15;
/** Duración mínima de una cita al crearla o estirarla en la agenda (la misma del formulario). */
export const MIN_DURATION_MINUTES = 30;
export const DEFAULT_DURATION_MINUTES = 60;
/** Horario visible por defecto; se amplía solo si una cita cae fuera. */
export const CLINIC_START_HOUR = 8;
export const CLINIC_END_HOUR = 21;

export const startOfDay = (date: Date): Date => new Date(date.getFullYear(), date.getMonth(), date.getDate());

export const dayKey = (date: Date): string => getLocalDateString(date);

export const isSameCalendarDay = (a: Date, b: Date): boolean => dayKey(a) === dayKey(b);

/** ¿El día es anterior a hoy? (Las horas ya pasadas de hoy no cuentan: una cita de hoy se puede acomodar.) */
export const isPastDay = (date: Date, now: Date = new Date()): boolean => startOfDay(date) < startOfDay(now);

/** Los 7 días de la semana de `date`, de lunes a domingo. */
export function weekDays(date: Date): Date[] {
  const monday = startOfDay(getStartOfWeek(date));
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** Las semanas completas (lunes a domingo) que cubren el mes de `date`. */
export function monthGridDays(date: Date): Date[] {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const start = startOfDay(getStartOfWeek(first));
  const end = addDays(startOfDay(getStartOfWeek(last)), 6);
  const days: Date[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Los días que la vista tiene en pantalla: es lo que hay que pedir al servidor. */
export function visibleDays(view: CalendarView, date: Date): Date[] {
  if (view === 'day') return [startOfDay(date)];
  if (view === 'week') return weekDays(date);
  return monthGridDays(date);
}

/** Primer y último día (YYYY-MM-DD) de lo que la vista muestra, los dos incluidos. */
export function visibleRange(view: CalendarView, date: Date): { from: string; to: string } {
  const days = visibleDays(view, date);
  return { from: dayKey(days[0]), to: dayKey(days[days.length - 1]) };
}

/** La fecha a la que se llega con «anterior» (-1) o «siguiente» (+1). */
export function shiftDate(view: CalendarView, date: Date, direction: -1 | 1): Date {
  if (view === 'day') return addDays(date, direction);
  if (view === 'week') return addDays(date, 7 * direction);
  // Siempre al día 1: del 31 de enero, «siguiente» es febrero y no marzo.
  return new Date(date.getFullYear(), date.getMonth() + direction, 1);
}

export const minutesOfDay = (date: Date): number => date.getHours() * 60 + date.getMinutes();

/** El mismo día a los `minutes` minutos desde la medianoche. */
export const atMinutes = (day: Date, minutes: number): Date =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minutes / 60), minutes % 60, 0, 0);

export function snapMinutes(minutes: number, mode: 'round' | 'floor' = 'round'): number {
  const steps = mode === 'round' ? Math.round(minutes / SLOT_MINUTES) : Math.floor(minutes / SLOT_MINUTES);
  return steps * SLOT_MINUTES;
}

/** Un tramo del día en minutos desde la medianoche. */
export interface Span {
  id: string;
  start: number;
  end: number;
}

/** Horas que hay que dibujar: el horario de la clínica, ampliado si alguna cita cae fuera. */
export function hourRange(spans: Pick<Span, 'start' | 'end'>[]): { startHour: number; endHour: number } {
  let startHour = CLINIC_START_HOUR;
  let endHour = CLINIC_END_HOUR;
  for (const span of spans) {
    startHour = Math.min(startHour, Math.floor(span.start / 60));
    endHour = Math.max(endHour, Math.min(24, Math.ceil(span.end / 60)));
  }
  return { startHour, endHour };
}

export interface ColumnSlot {
  /** Columna que ocupa la cita dentro de su grupo (0 = la primera). */
  column: number;
  /** Columnas que necesita el grupo de citas que se cruzan. */
  columns: number;
}

/**
 * Reparte en columnas las citas que se cruzan. Cada cita va a la primera
 * columna libre, así que dos citas que no se cruzan entre sí comparten columna
 * aunque las dos se crucen con una tercera (antes las tres quedaban a un tercio).
 */
export function packColumns(spans: Span[]): Map<string, ColumnSlot> {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id));
  const result = new Map<string, ColumnSlot>();

  let group: Span[] = [];
  let groupEnd = -Infinity;
  /** Fin de la última cita de cada columna del grupo. */
  let columnEnds: number[] = [];
  const placed = new Map<string, number>();

  const closeGroup = () => {
    for (const span of group) result.set(span.id, { column: placed.get(span.id)!, columns: columnEnds.length });
    group = [];
    columnEnds = [];
    groupEnd = -Infinity;
  };

  for (const span of sorted) {
    if (group.length > 0 && span.start >= groupEnd) closeGroup();
    let column = columnEnds.findIndex((end) => end <= span.start);
    if (column === -1) column = columnEnds.length;
    columnEnds[column] = span.end;
    placed.set(span.id, column);
    group.push(span);
    groupEnd = Math.max(groupEnd, span.end);
  }
  if (group.length > 0) closeGroup();
  return result;
}
