/**
 * De cuándo es el stock que se ve. Como no se registran ventas ni consumos,
 * el número sólo se verifica al contar: quien consulta (ventas, asistentes)
 * necesita saber si es de hoy a las 8 o de hace una semana.
 */
import type { LastCount } from '../../services/inventory.service';

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const time = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
const fullName = (count: Pick<LastCount, 'createdBy'>) => `${count.createdBy.firstName} ${count.createdBy.lastName}`.trim();

/** «hoy 8:10», «ayer 18:05» o «el lunes 23 nov» (con el año si no es el actual). */
export function countMoment(createdAt: string | Date, now: Date = new Date()): { text: string; isToday: boolean; isRecent: boolean } {
  const date = new Date(createdAt);
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (days <= 0) return { text: `hoy ${time(date)}`, isToday: true, isRecent: true };
  if (days === 1) return { text: `ayer ${time(date)}`, isToday: false, isRecent: true };
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`;
  return { text: `el ${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}${year}`, isToday: false, isRecent: false };
}

/** Cabecera de Productos: «Último conteo: hoy 8:10, por Ana Ruiz» / «Sin conteo desde el lunes 23 nov…». */
export function lastCountText(lastCount: LastCount | null, now: Date = new Date()): { text: string; stale: boolean } {
  if (!lastCount) return { text: 'Todavía no se ha registrado ningún conteo: el stock es el de las compras y devoluciones.', stale: true };
  const moment = countMoment(lastCount.createdAt, now);
  if (moment.isRecent) return { text: `Último conteo: ${moment.text}, por ${fullName(lastCount)}`, stale: !moment.isToday };
  return { text: `Sin conteo desde ${moment.text} (por ${fullName(lastCount)})`, stale: true };
}

/** Ficha del producto, junto al stock. */
export function productCountedText(lastCount: LastCount | null, now: Date = new Date()): string {
  if (!lastCount) return 'Aún no se ha contado';
  return `Contado por última vez: ${countMoment(lastCount.createdAt, now).text}, por ${fullName(lastCount)}`;
}
