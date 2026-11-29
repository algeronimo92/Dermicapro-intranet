import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  clearPurchaseDraft,
  draftHasContent,
  loadPurchaseDraft,
  parsePurchaseDraft,
  purchaseDraftKey,
  savePurchaseDraft,
  type PurchaseDraft,
} from '../purchaseDraft';

const draft = (patch: Partial<PurchaseDraft> = {}): Omit<PurchaseDraft, 'savedAt'> => ({
  clientRequestId: '0b6f3c1e-5d0a-4c55-9f1f-6a3b1a2f9d10',
  purchaseDate: '2026-11-20',
  note: '',
  invoice: null,
  lines: [{ productId: 'p1', quantity: '3' }],
  readItems: [],
  readTotal: 0,
  readAdded: 0,
  aliases: [],
  ...patch,
});

beforeEach(() => window.localStorage.clear());

describe('borrador de la compra', () => {
  it('se guarda y se retoma por persona', () => {
    expect(savePurchaseDraft('u1', draft())).toBe(true);
    expect(loadPurchaseDraft('u1')).toMatchObject({ lines: [{ productId: 'p1', quantity: '3' }], purchaseDate: '2026-11-20' });
    // Otra persona en el mismo equipo no ve el borrador.
    expect(loadPurchaseDraft('u2')).toBeNull();
  });

  it('sin contenido no se guarda y borra el anterior', () => {
    savePurchaseDraft('u1', draft());
    savePurchaseDraft('u1', draft({ lines: [] }));
    expect(window.localStorage.getItem(purchaseDraftKey('u1'))).toBeNull();
    expect(draftHasContent(draft({ lines: [], note: '  ' }))).toBe(false);
    expect(draftHasContent(draft({ lines: [], note: 'Carga inicial' }))).toBe(true);
  });

  it('se borra al registrar', () => {
    savePurchaseDraft('u1', draft());
    clearPurchaseDraft('u1');
    expect(loadPurchaseDraft('u1')).toBeNull();
  });

  it('un borrador dañado o de otra versión se descarta sin romper la pantalla', () => {
    window.localStorage.setItem(purchaseDraftKey('u1'), '{no es json');
    expect(loadPurchaseDraft('u1')).toBeNull();
    expect(parsePurchaseDraft({ version: 99, ...draft() })).toBeNull();
    expect(parsePurchaseDraft({ version: 1, ...draft(), clientRequestId: 'x' })).toBeNull();
  });

  it('una fecha borrada o a medio escribir no pierde el avance', () => {
    const parsed = parsePurchaseDraft({ version: 1, ...draft(), purchaseDate: '', savedAt: 'nada' });
    expect(parsed?.purchaseDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(parsed?.lines).toHaveLength(1);
    expect(Number.isNaN(new Date(parsed!.savedAt).getTime())).toBe(false);
  });

  it('limpia las partes que no sirven y conserva el resto', () => {
    const parsed = parsePurchaseDraft({
      version: 1,
      ...draft(),
      lines: [{ productId: 'p1', quantity: '3a' }, { quantity: '2' }, null],
      readItems: [
        { key: 'b-0', description: 'GEL', quantity: 2, productId: 'p1', source: 'hackeado', quantityText: '2', packChoice: 'x' },
        { key: 'b-1', description: 'sin cantidad' },
      ],
      readTotal: 3,
      readAdded: 7,
      invoice: { id: 'inv', documentType: 'Factura', issuerRuc: '20123456789', issuerName: 'Prov', issueDate: '2026-11-20', currency: 'PEN', total: 10 },
    });
    expect(parsed?.lines).toEqual([{ productId: 'p1', quantity: '3' }]);
    expect(parsed?.readItems).toHaveLength(1);
    expect(parsed?.readItems[0]).toMatchObject({ source: 'none', packChoice: null, unit: null });
    expect(parsed?.readTotal).toBe(3);
    // No pueden haberse agregado más líneas de las que había.
    expect(parsed?.readAdded).toBe(0);
    expect(parsed?.invoice).toMatchObject({ id: 'inv', total: '10' });
  });

  it('si el navegador no deja guardar, la pantalla sigue (sin borrador)', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceeded'); });
    expect(savePurchaseDraft('u1', draft())).toBe(false);
    setItem.mockRestore();
    const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError'); });
    expect(loadPurchaseDraft('u1')).toBeNull();
    getItem.mockRestore();
  });
});
