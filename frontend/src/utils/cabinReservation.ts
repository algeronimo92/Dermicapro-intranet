import { formatSoles } from './money';

/** Separación mínima por tratamiento nuevo para que cabina comisione lo que agenda (igual que el servidor). */
export const CABIN_MIN_RESERVATION = 30;

const CABIN_ROLES: readonly string[] = ['admin', 'medical_staff', 'assistant'];

export interface CabinReservationHint {
  /** La separación escrita alcanza para que la venta comisione. */
  enough: boolean;
  text: string;
}

/**
 * Lo que el personal de cabina necesita saber al separar una cita: sus ventas
 * sólo le comisionan con S/ 30 de separación por tratamiento nuevo. A las
 * vendedoras no se les exige, así que no ven nada. Sin tratamientos nuevos
 * tampoco hay nada que decir (seguir un paquete ya vendido no pide otra).
 */
export function cabinReservationHint(
  roleName: string | undefined | null,
  newPackages: number,
  reservationAmount: number | undefined,
): CabinReservationHint | null {
  if (!roleName || !CABIN_ROLES.includes(roleName) || newPackages < 1) return null;
  const needed = CABIN_MIN_RESERVATION * newPackages;
  const paid = reservationAmount ?? 0;
  if (paid >= needed) {
    return { enough: true, text: 'Con esta separación, la venta le genera comisión cuando el paciente venga a su cita.' };
  }
  const perPackage = newPackages > 1 ? ` (${formatSoles(CABIN_MIN_RESERVATION)} por cada tratamiento nuevo)` : '';
  return {
    enough: false,
    text: `Para que esta venta le genere comisión, la cita debe separarse con al menos ${formatSoles(needed)}${perPackage}.`,
  };
}
