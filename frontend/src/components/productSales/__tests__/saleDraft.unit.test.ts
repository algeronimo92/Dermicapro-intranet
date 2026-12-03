import { clearSaleDraft, loadSaleDraft, parseSaleDraft, saveSaleDraft, saleDraftKey } from '../saleDraft';

const base = {
  version: 1,
  savedAt: '2026-12-03T15:00:00.000Z',
  clientRequestId: 'abc12345-def',
  lines: [{ productId: 'p1', quantity: 2 }],
  payments: [{ method: 'cash', amount: '20' }],
  customerMode: 'none',
  patient: null,
  customerName: '',
  note: '',
  sellerId: '',
};

describe('saleDraft', () => {
  beforeEach(() => localStorage.clear());

  it('acepta un borrador válido', () => {
    expect(parseSaleDraft(base)).toMatchObject({ clientRequestId: 'abc12345-def', lines: [{ productId: 'p1', quantity: 2 }] });
  });

  it('descarta lo que no sirve sin romper', () => {
    expect(parseSaleDraft({ ...base, version: 2 })).toBeNull();
    expect(parseSaleDraft({ ...base, clientRequestId: 'x' })).toBeNull();
    const draft = parseSaleDraft({
      ...base,
      lines: [{ productId: 'p1', quantity: 2 }, { productId: 'p1', quantity: 5 }, { quantity: 1 }, { productId: 'p2', quantity: -1 }],
      payments: [{ method: 'account_credit', amount: '10' }, { method: 'yape', amount: '1.234' }],
      customerMode: 'patient',
    });
    expect(draft?.lines).toEqual([{ productId: 'p1', quantity: 2 }, { productId: 'p2', quantity: 1 }]);
    // Nunca con saldo a favor.
    expect(draft?.payments).toEqual([{ method: 'yape', amount: '1.23' }]);
    // Modo paciente sin paciente elegido: queda sin cliente.
    expect(draft?.customerMode).toBe('none');
  });

  it('guarda por persona, y sin productos no deja borrador', () => {
    const typed = parseSaleDraft(base)!;
    expect(saveSaleDraft('u1', { ...typed })).toBe(true);
    expect(loadSaleDraft('u1')?.lines).toEqual(base.lines);
    expect(loadSaleDraft('u2')).toBeNull();
    saveSaleDraft('u1', { ...typed, lines: [] });
    expect(localStorage.getItem(saleDraftKey('u1'))).toBeNull();
    saveSaleDraft('u1', typed);
    clearSaleDraft('u1');
    expect(loadSaleDraft('u1')).toBeNull();
  });

  it('un borrador dañado no rompe la pantalla', () => {
    localStorage.setItem(saleDraftKey('u1'), '{no es json');
    expect(loadSaleDraft('u1')).toBeNull();
  });
});
