import { describe, expect, it } from '@jest/globals';
import { isPendingInvoice, pendingFromForm, withoutAttachments } from '../pendingInvoice';

describe('factura preparada (se guarda al registrar la compra)', () => {
  it('toma lo que se muestra de los campos del formulario y conserva el formulario para guardarlo después', () => {
    const form = new FormData();
    form.set('documentType', 'Factura');
    form.set('series', 'F001');
    form.set('number', '45871');
    form.set('issuerRuc', '20512345671');
    form.set('issuerName', 'DISTRIBUIDORA DERMO PERU S.A.C.');
    form.set('issueDate', '2026-11-27');
    form.set('currency', 'PEN');
    form.set('total', '1770.00');
    const pending = pendingFromForm(form);
    expect(pending).toMatchObject({
      pending: true, documentType: 'Factura', series: 'F001', number: '45871', issuerRuc: '20512345671',
      issuerName: 'DISTRIBUIDORA DERMO PERU S.A.C.', issueDate: '2026-11-27', currency: 'PEN', total: '1770.00',
    });
    expect(pending.form).toBe(form);
    expect(isPendingInvoice(pending)).toBe(true);
  });

  it('sin serie ni número quedan vacíos; una factura ya guardada no es preparada', () => {
    const pending = pendingFromForm(new FormData());
    expect([pending.series, pending.number, pending.currency, pending.issuerName]).toEqual([null, null, 'PEN', 'Comprobante']);
    expect(isPendingInvoice({ id: 'x', documentType: 'Factura', issuerRuc: '', issuerName: '', issueDate: '', currency: 'PEN', total: '0' })).toBe(false);
    expect(isPendingInvoice(null)).toBe(false);
  });
});

describe('usar la factura preparada sin la foto (si el almacenamiento falla)', () => {
  it('quita solo los adjuntos y conserva los datos y lo leído', () => {
    const form = new FormData();
    form.set('documentType', 'Factura');
    form.set('issuerRuc', '20512345671');
    form.append('attachments', new File(['x'], 'foto.jpg', { type: 'image/jpeg' }));
    const extracted = { fields: {}, items: [], warnings: [] } as never;
    const pending = pendingFromForm(form, extracted);
    const light = withoutAttachments(pending);
    expect(light.form.getAll('attachments')).toHaveLength(0);
    expect(light.form.get('issuerRuc')).toBe('20512345671');
    expect(light.extracted).toBe(extracted);
    expect(pending.form.getAll('attachments')).toHaveLength(1); // la original no cambia
  });
});
