import { normalizeExtraction } from '../invoiceExtraction.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));

const CLINIC = '20615564819';
const NOW = new Date('2026-11-29T15:00:00.000Z');
const read = (raw: unknown) => normalizeExtraction(raw, CLINIC, NOW);

const good = {
  isInvoice: true,
  documentType: 'Factura',
  series: 'F001',
  number: '00012345',
  issuerRuc: '20123456789',
  issuerName: '  Distribuidora   Dermo S.A.C. ',
  customerRuc: CLINIC,
  issueDate: '2026-11-27',
  issueTime: '9:05',
  currency: 'PEN',
  taxableSubtotal: 1000,
  discount: 0,
  tax: 180,
  total: 1180,
  paymentCondition: 'Contado',
  items: [
    { description: 'Protector solar FPS 50 x 50 ml', quantity: 12, unit: 'UND', code: '7750000000017' },
    { description: 'Gel limpiador 200 ml', quantity: 6, unit: null, code: null },
  ],
};

describe('normalizeExtraction', () => {
  it('deja los datos listos para el formulario', () => {
    const result = read(good);
    expect(result.fields).toEqual({
      documentType: 'Factura',
      issuerRuc: '20123456789',
      issuerName: 'Distribuidora Dermo S.A.C.',
      issueDate: '2026-11-27',
      issueTime: '09:05',
      currency: 'PEN',
      taxableSubtotal: '1000.00',
      tax: '180.00',
      total: '1180.00',
      paymentCondition: 'Contado',
    });
    expect(result.documentNumber).toBe('F001-00012345');
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toEqual({ description: 'Protector solar FPS 50 x 50 ml', quantity: 12, unit: 'UND', code: '7750000000017' });
    expect(result.warnings).toEqual([]);
  });

  it('descarta lo que no es válido y avisa qué falta, en vez de darlo por bueno', () => {
    const result = read({ ...good, issuerRuc: '2012345', issueDate: '27/11/2026', documentType: 'Guía', total: -5 });
    expect(result.fields.issuerRuc).toBeUndefined();
    expect(result.fields.issueDate).toBeUndefined();
    expect(result.fields.documentType).toBeUndefined();
    expect(result.fields.total).toBeUndefined();
    expect(result.warnings[0]).toMatch(/No se pudo leer: tipo de documento, RUC del emisor, fecha de emisión, total/);
  });

  it('no acepta una fecha futura (lectura equivocada)', () => {
    expect(read({ ...good, issueDate: '2027-03-01' }).fields.issueDate).toBeUndefined();
  });

  it('avisa si los importes no cuadran', () => {
    expect(read({ ...good, total: 1280 }).warnings).toContainEqual(expect.stringMatching(/no da el total/));
    expect(read({ ...good, total: 1180.03 }).warnings).toEqual([]);
  });

  it('avisa si el comprobante está a nombre de otro RUC', () => {
    expect(read({ ...good, customerRuc: '20999999991' }).warnings).toContainEqual(expect.stringMatching(/otro RUC \(20999999991\)/));
  });

  it('ignora líneas sin descripción o con cantidad inválida', () => {
    const items = [{ description: '', quantity: 3 }, { description: 'Sérum', quantity: 0 }, { description: 'Crema', quantity: '4' }];
    expect(read({ ...good, items }).items).toEqual([{ description: 'Crema', quantity: 4, unit: null, code: null }]);
  });

  it('rechaza un archivo que no es un comprobante', () => {
    expect(() => read({ isInvoice: false, items: [] })).toThrow(expect.objectContaining({ statusCode: 422 }));
  });

  it('una respuesta vacía o extraña no rompe: todo queda por llenar', () => {
    const result = read(null);
    expect(result.fields).toEqual({});
    expect(result.items).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });
});
