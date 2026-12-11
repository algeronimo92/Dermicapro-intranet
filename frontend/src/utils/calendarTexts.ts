import { formatDate, formatTime } from './dateUtils';

/** Los textos de fecha y hora de la agenda, iguales en todas sus vistas. */

/** «10:30 a. m.» */
export const clock = (date: Date): string => formatTime(date, { hour: 'numeric', minute: '2-digit', hour12: true });

/** «10:30 a. m.» a partir de los minutos desde la medianoche. */
export const clockOfMinutes = (minutes: number): string =>
  clock(new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60));

/** «8 a. m.», para la columna de horas. */
export const hourLabel = (hour: number): string =>
  formatTime(new Date(2000, 0, 1, hour), { hour: 'numeric', hour12: true });

/** «10:30 a. m. – 11:30 a. m.» */
export const clockRange = (start: Date, durationMinutes: number): string =>
  `${clock(start)} – ${clock(new Date(start.getTime() + durationMinutes * 60_000))}`;

/** «lun» */
export const weekdayShort = (date: Date): string => formatDate(date, { weekday: 'short' }).replace('.', '');

/** «lunes 7 de diciembre» */
export const longDate = (date: Date): string => formatDate(date, { weekday: 'long', day: 'numeric', month: 'long' });

/** «lun 7 dic» */
export const shortDate = (date: Date): string =>
  formatDate(date, { weekday: 'short', day: 'numeric', month: 'short' }).replace(/[.,]/g, '');

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** «Diciembre de 2026» */
export const monthTitle = (date: Date): string => capitalize(formatDate(date, { month: 'long', year: 'numeric' }));

/** «7 – 13 de diciembre de 2026» o «30 nov – 6 dic de 2026» */
export function weekTitle(first: Date, last: Date): string {
  if (first.getMonth() === last.getMonth()) {
    return `${first.getDate()} – ${last.getDate()} de ${formatDate(last, { month: 'long', year: 'numeric' })}`;
  }
  const short = (date: Date) => formatDate(date, { day: 'numeric', month: 'short' }).replace('.', '');
  return `${short(first)} – ${short(last)} de ${last.getFullYear()}`;
}

/** «Lunes 7 de diciembre de 2026» */
export const dayTitle = (date: Date): string =>
  capitalize(formatDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));

export const minutesText = (minutes: number): string => {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
};

export const countText = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
