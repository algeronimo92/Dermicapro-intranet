import { canSellGoldenOffer, goldenOfferPlan, reservationError } from '../goldenOffer';
import { cabinReservationHint } from '../cabinReservation';
import type { GoldenOffer } from '../../services/goldenOffers.service';
import { formatSoles } from '../money';

/** Los montos se escriben con el formateador de la app (usa un espacio que no parte la línea). */
const S = (amount: number): string => formatSoles(amount);

const offer: GoldenOffer = {
  id: 'o1', name: 'Bioestimulador + HIFU de regalo', price: 2000, minReservation: 500, commissionTotal: 50, isActive: true,
  items: [
    { id: 'i1', servicePackageId: 'p1', serviceName: 'Bioestimulador', packageLabel: 'Individual', sessions: 1, price: 2000, listPrice: 1900, isGift: false },
    { id: 'i2', servicePackageId: 'p2', serviceName: 'HIFU Rostro + Papada', packageLabel: 'Individual', sessions: 1, price: 0, listPrice: 400, isGift: true },
  ],
};

describe('quién vende una golden offer', () => {
  it('sólo el personal de cabina, con el paciente en atención', () => {
    for (const role of ['admin', 'medical_staff', 'assistant']) {
      expect(canSellGoldenOffer(role, 'in_progress')).toBe(true);
      expect(canSellGoldenOffer(role, 'reserved')).toBe(false);
      expect(canSellGoldenOffer(role, 'attended')).toBe(false);
    }
    expect(canSellGoldenOffer('sales', 'in_progress')).toBe(false);
    expect(canSellGoldenOffer(undefined, 'in_progress')).toBe(false);
  });
});

describe('separación de la golden offer', () => {
  it('exige el mínimo y no deja pasar del precio', () => {
    expect(reservationError('', offer)).toBe('Escriba cuánto paga de separación');
    expect(reservationError('499', offer)).toBe(`La separación mínima de esta oferta es ${S(500)}`);
    expect(reservationError('500', offer)).toBeNull();
    expect(reservationError('2000', offer)).toBeNull();
    expect(reservationError('2001', offer)).toBe(`La separación no puede pasar del precio de la oferta (${S(2000)})`);
  });
});

describe('lo que pasa al vender, en palabras', () => {
  it('cambio: sale lo que vino a hacerse, lo pagado se hace hoy y el regalo queda pendiente', () => {
    const plan = goldenOfferPlan(offer, 'replace', 'HIFU 12D - Abdomen');

    expect(plan.lines).toEqual([
      'HIFU 12D - Abdomen sale de esta cita: ya no se hace.',
      'Bioestimulador se hace hoy, en esta cita.',
      'HIFU Rostro + Papada (regalo) queda pendiente: agéndelo en su próxima cita, desde «Sesiones pendientes».',
      `El paciente queda debiendo ${S(2000)} por la oferta; lo que paga ahora de separación queda como saldo a favor para pagarla.`,
    ]);
    expect(plan.commissionNote).toContain('Quien separó la cita cobra lo de su servicio y usted el resto');
    expect(plan.soldNotice(500)).toBe(`Golden offer vendida. Se cobraron ${S(500)} de separación. Falta agendar el regalo: HIFU Rostro + Papada.`);
  });

  it('además de lo suyo: todo queda pendiente de agendar y la comisión es entera', () => {
    const plan = goldenOfferPlan(offer, 'add', null);

    expect(plan.lines[0]).toBe('Lo que vino a hacerse hoy se hace igual.');
    expect(plan.lines[1]).toBe('Bioestimulador y HIFU Rostro + Papada (regalo) quedan pendientes: agéndelos en su próxima cita, desde «Sesiones pendientes».');
    expect(plan.commissionNote).toBe(`Comisión: ${S(50)} para usted, cuando el paciente venga a hacerse la oferta.`);
    expect(plan.soldNotice(500)).toBe(`Golden offer vendida. Se cobraron ${S(500)} de separación. Falta agendarla en su próxima cita.`);
  });
});

describe('aviso de separación para cabina en Nueva cita', () => {
  it('a la vendedora no se le dice nada: no se le exige separación', () => {
    expect(cabinReservationHint('sales', 1, 0)).toBeNull();
  });

  it('sin tratamientos nuevos no hay nada que separar', () => {
    expect(cabinReservationHint('assistant', 0, 0)).toBeNull();
  });

  it('S/ 30 por tratamiento nuevo', () => {
    expect(cabinReservationHint('assistant', 1, undefined)).toEqual({
      enough: false,
      text: `Para que esta venta le genere comisión, la cita debe separarse con al menos ${S(30)}.`,
    });
    expect(cabinReservationHint('medical_staff', 2, 30)?.text)
      .toBe(`Para que esta venta le genere comisión, la cita debe separarse con al menos ${S(60)} (${S(30)} por cada tratamiento nuevo).`);
    expect(cabinReservationHint('admin', 2, 60)).toEqual({
      enough: true,
      text: 'Con esta separación, la venta le genera comisión cuando el paciente venga a su cita.',
    });
  });
});
