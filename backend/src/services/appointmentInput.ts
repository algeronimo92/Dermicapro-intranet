import { AppointmentStatus, Prisma } from '@prisma/client';
import { AppError } from '../middlewares/errorHandler';

/**
 * Lo que llega del cliente al crear o editar una cita, comprobado antes de
 * tocar la base: un dato malo es un 400 con su motivo, nunca un 500 de Prisma
 * ni un error genérico de un CHECK.
 */

/**
 * Con qué se paga una separación: dinero que entra a la clínica. Nunca
 * `account_credit`: la separación se vuelve saldo del paciente, y pagarla «con
 * saldo» crearía saldo de la nada.
 */
export const RESERVATION_METHODS = ['cash', 'card', 'transfer', 'yape', 'plin'] as const;
export type ReservationMethod = typeof RESERVATION_METHODS[number];

export const RESERVATION_METHOD_MESSAGE =
  'Indique con qué se pagó la separación: efectivo, tarjeta, transferencia, Yape o Plin';

export function isReservationMethod(value: unknown): value is ReservationMethod {
  return (RESERVATION_METHODS as readonly unknown[]).includes(value);
}

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

/** Monto en soles, mayor que 0 y con céntimos. */
function positiveAmount(value: unknown, label: string): number {
  const amount = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(`${label} debe ser un monto mayor a 0`, 400);
  }
  if (Math.round(amount * 100) !== amount * 100) {
    throw new AppError(`${label} no puede tener más de dos decimales`, 400);
  }
  return amount;
}

/**
 * La separación de una cita: null si no se separó (sin monto o monto 0). Con
 * monto, el método es obligatorio y tiene que ser uno de RESERVATION_METHODS.
 */
export function parseReservation(
  amountValue: unknown,
  methodValue: unknown,
): { amount: number; method: ReservationMethod } | null {
  if (isBlank(amountValue) || amountValue === 0 || amountValue === '0') return null;
  const amount = positiveAmount(amountValue, 'La separación');
  if (!isReservationMethod(methodValue)) throw new AppError(RESERVATION_METHOD_MESSAGE, 400);
  return { amount, method: methodValue };
}

/** Fecha y hora de la cita (ISO). `label` dice qué fecha en el mensaje. */
export function parseAppointmentDate(value: unknown, label = 'La fecha de la cita'): Date {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(`${label} es obligatoria`, 400);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new AppError(`${label} no es válida`, 400);
  return date;
}

/** Duración en minutos: entero entre 1 y 24 h; undefined si no se envía. */
export function parseDurationMinutes(value: unknown): number | undefined {
  if (isBlank(value)) return undefined;
  const minutes = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60) {
    throw new AppError('La duración debe ser un número entero de minutos entre 1 y 1440', 400);
  }
  return minutes;
}

const STATUSES = Object.values(AppointmentStatus) as string[];

/** Estado de la cita; undefined si no se envía. */
export function parseAppointmentStatus(value: unknown): AppointmentStatus | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !STATUSES.includes(value)) {
    throw new AppError('Estado de cita inválido', 400);
  }
  return value as AppointmentStatus;
}

/**
 * Precio pactado de un paquete que se vende: de 0 al precio de lista, con
 * céntimos. Más que el de lista dejaría un descuento negativo y la comisión
 * calculada sobre un precio inflado.
 */
export function parseNegotiatedPrice(value: unknown, listPrice: Prisma.Decimal.Value): Prisma.Decimal {
  let price: Prisma.Decimal;
  try {
    price = new Prisma.Decimal(typeof value === 'number' || typeof value === 'string' ? value : NaN);
  } catch {
    throw new AppError('Precio inválido', 400);
  }
  if (!price.isFinite() || price.isNegative()) throw new AppError('El precio debe ser mayor o igual a 0', 400);
  if (!price.equals(price.toDecimalPlaces(2))) throw new AppError('El precio no puede tener más de dos decimales', 400);
  assertWithinListPrice(price, listPrice);
  return price;
}

export function assertWithinListPrice(price: Prisma.Decimal, listPrice: Prisma.Decimal.Value): void {
  const list = new Prisma.Decimal(listPrice);
  if (price.greaterThan(list)) {
    throw new AppError(`El precio pactado no puede ser mayor que el de lista (S/ ${list.toFixed(2)})`, 400);
  }
}
