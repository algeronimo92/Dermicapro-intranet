import type { GoldenOffer } from '../services/goldenOffers.service';
import { formatSoles } from './money';

/**
 * `replace`: el paciente cambia lo que vino a hacerse por la oferta.
 * `add`: se hace lo suyo y además se lleva la oferta.
 */
export type SaleMode = 'replace' | 'add';

/** Quién puede vender una golden offer: el personal de cabina, nunca ventas. */
export const GOLDEN_OFFER_SELLER_ROLES: readonly string[] = ['admin', 'medical_staff', 'assistant'];

/** La oferta se vende con el paciente en atención y sólo por personal de cabina. */
export const canSellGoldenOffer = (roleName: string | undefined | null, appointmentStatus: string): boolean =>
  !!roleName && GOLDEN_OFFER_SELLER_ROLES.includes(roleName) && appointmentStatus === 'in_progress';

/** Qué tiene de malo el monto de separación escrito, o null si sirve. */
export function reservationError(value: string, offer: Pick<GoldenOffer, 'minReservation' | 'price'>): string | null {
  const amount = value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(amount)) return 'Escriba cuánto paga de separación';
  if (amount < offer.minReservation) return `La separación mínima de esta oferta es ${formatSoles(offer.minReservation)}`;
  if (amount > offer.price) return `La separación no puede pasar del precio de la oferta (${formatSoles(offer.price)})`;
  return null;
}

const joined = (names: string[]): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;

/**
 * Lo que va a pasar al vender, en palabras de cabina: qué se hace hoy, qué
 * queda pendiente de agendar y cómo se reparte la comisión. Sale de la oferta
 * y de la decisión tomada; no inventa montos.
 */
export function goldenOfferPlan(offer: GoldenOffer, mode: SaleMode, replacedName: string | null) {
  const paid = offer.items.filter((item) => !item.isGift).map((item) => item.serviceName);
  const gifts = offer.items.filter((item) => item.isGift).map((item) => item.serviceName);
  const lines: string[] = [];

  if (mode === 'replace') {
    if (replacedName) lines.push(`${replacedName} sale de esta cita: ya no se hace.`);
    lines.push(`${joined(paid)} se hace hoy, en esta cita.`);
    if (gifts.length > 0) {
      lines.push(`${joined(gifts)} (regalo) queda pendiente: agéndelo en su próxima cita, desde «Sesiones pendientes».`);
    }
  } else {
    lines.push('Lo que vino a hacerse hoy se hace igual.');
    lines.push(`${joined([...paid, ...gifts.map((name) => `${name} (regalo)`)])} ${paid.length + gifts.length === 1 ? 'queda pendiente' : 'quedan pendientes'}: agéndelos en su próxima cita, desde «Sesiones pendientes».`);
  }
  lines.push(`El paciente queda debiendo ${formatSoles(offer.price)} por la oferta; lo que paga ahora de separación queda como saldo a favor para pagarla.`);

  const commissionNote = offer.commissionTotal > 0
    ? (mode === 'replace'
      ? `Comisión: ${formatSoles(offer.commissionTotal)} en total. Quien separó la cita cobra lo de su servicio y usted el resto, cuando el paciente se haga la oferta.`
      : `Comisión: ${formatSoles(offer.commissionTotal)} para usted, cuando el paciente venga a hacerse la oferta.`)
    : '';

  return {
    lines,
    commissionNote,
    /** Aviso que queda en la cita después de vender. */
    soldNotice: (reservation: number): string =>
      mode === 'replace'
        ? `Golden offer vendida. Se cobraron ${formatSoles(reservation)} de separación. ${gifts.length > 0 ? `Falta agendar el regalo: ${joined(gifts)}.` : ''}`.trim()
        : `Golden offer vendida. Se cobraron ${formatSoles(reservation)} de separación. Falta agendarla en su próxima cita.`,
  };
}
