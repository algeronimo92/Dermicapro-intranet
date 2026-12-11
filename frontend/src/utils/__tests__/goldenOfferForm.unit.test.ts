import { draftFromOffer, draftTotal, emptyOfferDraft, offerDraftError, offerDraftToData, OfferDraft } from '../goldenOfferForm';
import type { GoldenOffer } from '../../services/goldenOffers.service';

const valid = (): OfferDraft => ({
  name: 'Bioestimulador + HIFU de regalo', minReservation: '500', commissionTotal: '50', isActive: true,
  items: [
    { key: 'a', servicePackageId: 'bio', price: '2000', isGift: false },
    { key: 'b', servicePackageId: 'hifu', price: '', isGift: true },
  ],
});

describe('formulario de golden offer', () => {
  it('una oferta nueva empieza con algo que se cobra y un regalo', () => {
    expect(emptyOfferDraft().items.map((item) => item.isGift)).toEqual([false, true]);
  });

  it('el precio de la oferta suma lo que se cobra; el regalo no suma', () => {
    expect(draftTotal(valid())).toBe(2000);
  });

  it('completa: se puede guardar y el regalo viaja sin precio', () => {
    expect(offerDraftError(valid())).toBeNull();
    expect(offerDraftToData(valid())).toEqual({
      name: 'Bioestimulador + HIFU de regalo', minReservation: 500, commissionTotal: 50, isActive: true,
      items: [
        { servicePackageId: 'bio', price: 2000, isGift: false },
        { servicePackageId: 'hifu', isGift: true },
      ],
    });
  });

  it('dice lo primero que falta, en orden', () => {
    const draft = valid();
    expect(offerDraftError({ ...draft, name: ' ' })).toBe('Póngale un nombre a la oferta');
    expect(offerDraftError({ ...draft, items: [draft.items[0], { ...draft.items[1], servicePackageId: '' }] }))
      .toBe('Elija el servicio de cada fila, o quite la fila que sobra');
    expect(offerDraftError({ ...draft, items: [draft.items[1]] })).toBe('La oferta necesita al menos un servicio que se cobre');
    expect(offerDraftError({ ...draft, items: [draft.items[0], { key: 'c', servicePackageId: 'otro', price: '300', isGift: false }] }))
      .toBe('La oferta lleva un solo servicio que se cobra; marque los demás como regalo');
    expect(offerDraftError({ ...draft, items: [draft.items[0], { ...draft.items[1], servicePackageId: 'bio' }] }))
      .toBe('El mismo servicio está dos veces en la oferta');
    expect(offerDraftError({ ...draft, items: [{ ...draft.items[0], price: '' }, draft.items[1]] }))
      .toBe('Escriba el precio de cada servicio que se cobra');
    expect(offerDraftError({ ...draft, minReservation: '' })).toBe('Escriba la separación mínima (0 si no pide separación)');
    expect(offerDraftError({ ...draft, minReservation: '2500' })).toBe('La separación mínima no puede pasar del precio de la oferta');
    expect(offerDraftError({ ...draft, commissionTotal: '' })).toBe('Escriba la comisión de la oferta (0 si no paga comisión)');
  });

  it('al editar, el formulario arranca con lo guardado', () => {
    const offer: GoldenOffer = {
      id: 'o1', name: 'Oferta', price: 2000, minReservation: 500, commissionTotal: 50, isActive: false,
      items: [
        { id: 'i1', servicePackageId: 'bio', serviceName: 'Bio', packageLabel: 'Individual', sessions: 1, price: 2000, listPrice: 1900, isGift: false },
        { id: 'i2', servicePackageId: 'hifu', serviceName: 'HIFU', packageLabel: 'Individual', sessions: 1, price: 0, listPrice: 400, isGift: true },
      ],
    };
    expect(draftFromOffer(offer)).toEqual({
      name: 'Oferta', minReservation: '500', commissionTotal: '50', isActive: false,
      items: [
        { key: 'i1', servicePackageId: 'bio', price: '2000', isGift: false },
        { key: 'i2', servicePackageId: 'hifu', price: '', isGift: true },
      ],
    });
  });
});
