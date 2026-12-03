import type { GoldenOffer, GoldenOfferFormData } from '../services/goldenOffers.service';

/** Una fila del formulario: un servicio de la oferta, como se escribe. */
export interface OfferItemDraft {
  key: string;
  servicePackageId: string;
  price: string;
  isGift: boolean;
}

export interface OfferDraft {
  name: string;
  minReservation: string;
  commissionTotal: string;
  isActive: boolean;
  items: OfferItemDraft[];
}

let nextKey = 0;
export const newItemDraft = (isGift = false): OfferItemDraft => ({
  key: `item-${nextKey += 1}`, servicePackageId: '', price: '', isGift,
});

/** Una oferta nueva empieza con lo mínimo que la hace una golden offer: algo que se cobra y un regalo. */
export const emptyOfferDraft = (): OfferDraft => ({
  name: '', minReservation: '', commissionTotal: '', isActive: true,
  items: [newItemDraft(false), newItemDraft(true)],
});

export const draftFromOffer = (offer: GoldenOffer): OfferDraft => ({
  name: offer.name,
  minReservation: String(offer.minReservation),
  commissionTotal: String(offer.commissionTotal),
  isActive: offer.isActive,
  items: offer.items.map((item) => ({
    key: item.id, servicePackageId: item.servicePackageId, price: item.isGift ? '' : String(item.price), isGift: item.isGift,
  })),
});

const amount = (value: string): number | null => {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

/** Precio total de la oferta según lo escrito (los regalos no suman). */
export const draftTotal = (draft: OfferDraft): number =>
  draft.items.reduce((sum, item) => sum + (item.isGift ? 0 : amount(item.price) ?? 0), 0);

/** Lo primero que le falta al formulario, o null si se puede guardar. */
export function offerDraftError(draft: OfferDraft): string | null {
  if (draft.name.trim() === '') return 'Póngale un nombre a la oferta';
  const filled = draft.items.filter((item) => item.servicePackageId !== '');
  if (filled.length !== draft.items.length) return 'Elija el servicio de cada fila, o quite la fila que sobra';
  if (!filled.some((item) => !item.isGift)) return 'La oferta necesita al menos un servicio que se cobre';
  if (filled.filter((item) => !item.isGift).length > 1) return 'La oferta lleva un solo servicio que se cobra; marque los demás como regalo';
  if (new Set(filled.map((item) => item.servicePackageId)).size !== filled.length) {
    return 'El mismo servicio está dos veces en la oferta';
  }
  if (filled.some((item) => !item.isGift && amount(item.price) === null)) {
    return 'Escriba el precio de cada servicio que se cobra';
  }
  const total = draftTotal(draft);
  const minReservation = amount(draft.minReservation);
  if (minReservation === null) return 'Escriba la separación mínima (0 si no pide separación)';
  if (minReservation > total) return 'La separación mínima no puede pasar del precio de la oferta';
  if (amount(draft.commissionTotal) === null) return 'Escriba la comisión de la oferta (0 si no paga comisión)';
  return null;
}

export const offerDraftToData = (draft: OfferDraft): GoldenOfferFormData => ({
  name: draft.name.trim(),
  minReservation: amount(draft.minReservation) ?? 0,
  commissionTotal: amount(draft.commissionTotal) ?? 0,
  isActive: draft.isActive,
  items: draft.items.map((item) => (
    item.isGift
      ? { servicePackageId: item.servicePackageId, isGift: true }
      : { servicePackageId: item.servicePackageId, price: amount(item.price) ?? 0, isGift: false }
  )),
});
