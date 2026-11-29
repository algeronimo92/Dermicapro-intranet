import { describe, expect, it } from '@jest/globals';
import {
  applyReadMerge,
  editedFields,
  formatDocumentNumber,
  normalizeFieldValue,
  planReadMerge,
  readConflicts,
  readErrorMessage,
  readSummary,
  sameFieldValue,
  saveErrorInfo,
  seriesNumberError,
  type FieldValues,
} from '../invoiceEntry';

const options = {
  documentType: ['Factura', 'Boleta', 'Nota de crédito', 'Nota de débito'],
  currency: ['PEN', 'USD'],
  paymentCondition: ['Contado', 'Crédito'],
};

const empty = (): FieldValues => ({
  documentType: '', series: '', number: '', issuerRuc: '', issuerName: '', issueDate: '', issueTime: '',
  taxableSubtotal: '', discount: '', tax: '', total: '', currency: 'PEN', paymentCondition: 'Contado',
});

const httpError = (status: number, data: unknown, headers: Record<string, unknown> = {}) =>
  ({ isAxiosError: true, response: { status, data, headers } });

describe('normalizar y comparar campos', () => {
  it('serie en mayúsculas sin espacios, fecha y hora recortadas', () => {
    expect(normalizeFieldValue('series', ' f 001 ')).toBe('F001');
    expect(normalizeFieldValue('issuerRuc', '2060 1234 567')).toBe('20601234567');
    expect(normalizeFieldValue('issueDate', '2026-11-20T00:00:00.000Z')).toBe('2026-11-20');
    expect(normalizeFieldValue('issueTime', '10:15:30')).toBe('10:15');
  });

  it('los importes se comparan por su valor', () => {
    expect(sameFieldValue('total', '120.5', '120.50')).toBe(true);
    expect(sameFieldValue('total', '120.5', '120.6')).toBe(false);
    expect(sameFieldValue('total', '', '0')).toBe(false);
    expect(sameFieldValue('series', 'f001', 'F001')).toBe(true);
  });

  it('editedFields: lo que cambió desde que se llenó', () => {
    const baseline = empty();
    expect(editedFields({ ...baseline, total: '10', currency: 'USD' }, baseline)).toEqual(['total', 'currency']);
    expect(editedFields({ ...baseline, total: '' }, baseline)).toEqual([]);
  });
});

describe('combinar una lectura con lo escrito', () => {
  it('formulario vacío: lo leído llena todo sin preguntar', () => {
    const current = empty();
    const plan = planReadMerge(current, current, {
      documentType: 'Factura', series: 'F001', number: '45871', issuerRuc: '20601234567', total: '118.00',
    }, options);
    expect(readConflicts(plan)).toHaveLength(0);
    const merged = applyReadMerge(plan, current, current, false);
    expect(merged.values).toMatchObject({ documentType: 'Factura', series: 'F001', number: '45871', total: '118.00' });
    expect(merged.readMarked.sort()).toEqual(['documentType', 'issuerRuc', 'number', 'series', 'total']);
  });

  it('donde la IA no trajo dato se conserva lo que había, incluidos Moneda y Condición de pago', () => {
    const baseline = empty();
    const current = { ...baseline, currency: 'USD', paymentCondition: 'Crédito', discount: '5' };
    const plan = planReadMerge(current, baseline, { total: '100' }, options);
    const merged = applyReadMerge(plan, current, baseline, false);
    expect(merged.values).toMatchObject({ currency: 'USD', paymentCondition: 'Crédito', discount: '5', total: '100' });
  });

  it('pregunta solo por los campos cambiados a mano cuya lectura es distinta', () => {
    // Primera lectura dejó total 100 y RUC; la persona corrigió el total y escribió la hora.
    const baseline = { ...empty(), total: '100', issuerRuc: '20601234567' };
    const current = { ...baseline, total: '110', issueTime: '09:30' };
    const plan = planReadMerge(current, baseline, { total: '100.00', issuerRuc: '20601234567', issueTime: '09:30', tax: '18' }, options);
    expect(readConflicts(plan).map(c => [c.name, c.mine, c.read])).toEqual([['total', '110', '100.00']]);
    expect(plan.unchanged.sort()).toEqual(['issueTime', 'issuerRuc']);
  });

  it('«Conservar lo que escribí» deja lo suyo y llena lo demás; sigue contando como cambio a mano', () => {
    const baseline = { ...empty(), total: '100' };
    const current = { ...baseline, total: '110' };
    const plan = planReadMerge(current, baseline, { total: '100', tax: '18' }, options);
    const kept = applyReadMerge(plan, current, baseline, true);
    expect(kept.values).toMatchObject({ total: '110', tax: '18' });
    expect(kept.readMarked).toEqual(['tax']);
    expect(editedFields(kept.values, kept.baseline)).toEqual(['total']);
  });

  it('«Usar lo leído» reemplaza y ya no cuenta como cambio a mano', () => {
    const baseline = { ...empty(), currency: 'PEN' };
    const current = { ...baseline, currency: 'USD' };
    const plan = planReadMerge(current, baseline, { currency: 'PEN' }, options);
    expect(readConflicts(plan)).toHaveLength(1);
    const replaced = applyReadMerge(plan, current, baseline, false);
    expect(replaced.values.currency).toBe('PEN');
    expect(editedFields(replaced.values, replaced.baseline)).toEqual([]);
  });

  it('un campo que la persona vació no se pregunta: se llena con lo leído', () => {
    const baseline = { ...empty(), issuerName: 'Distribuidora SAC' };
    const current = { ...baseline, issuerName: '' };
    const plan = planReadMerge(current, baseline, { issuerName: 'Distribuidora SAC' }, options);
    expect(readConflicts(plan)).toHaveLength(0);
  });

  it('ignora un valor de lista que no está entre sus opciones', () => {
    const current = empty();
    const plan = planReadMerge(current, current, { documentType: 'Recibo', currency: 'EUR' }, options);
    expect(plan.changes).toHaveLength(0);
  });
});

describe('textos', () => {
  it('resumen de la lectura', () => {
    expect(readSummary({ readFiles: 2, items: new Array(14).fill({}), itemsDiscarded: 1 }, 2))
      .toBe('Se leyeron 2 archivos · 14 líneas · 1 línea no se pudo leer');
    expect(readSummary({ readFiles: 1, items: [{} as never], itemsDiscarded: 0 }, 1)).toBe('Se leyó 1 archivo · 1 línea');
    expect(readSummary({ readFiles: 0, items: [], itemsDiscarded: 3 }, 3))
      .toBe('Se leyeron 3 archivos · ninguna línea de producto · 3 líneas no se pudieron leer');
  });

  it('serie-número', () => {
    expect(formatDocumentNumber('F001', '45871')).toBe('F001-45871');
    expect(formatDocumentNumber(null, null)).toBe('');
  });

  it('serie y número van juntos o ninguno', () => {
    expect(seriesNumberError('', '')).toBeNull();
    expect(seriesNumberError('f001', '00045871')).toBeNull();
    expect(seriesNumberError('F001', '')).toContain('juntos');
    expect(seriesNumberError('', '12')).toContain('juntos');
    expect(seriesNumberError('F0012', '1')).toContain('hasta 4');
    expect(seriesNumberError('F001', '12a')).toContain('solo dígitos');
  });
});

describe('mensajes de error al leer', () => {
  it('usa el mensaje del servidor', () => {
    expect(readErrorMessage(httpError(502, { error: 'Gemini no respondió. Intenta de nuevo en un momento.' })))
      .toBe('Gemini no respondió. Intenta de nuevo en un momento.');
  });

  it('el 429 propio de lecturas muestra su mensaje y cuándo reintentar', () => {
    const message = readErrorMessage(httpError(429, {
      error: 'Llegaste al límite de lecturas con IA por ahora: llena los datos a mano',
      message: 'Puedes leer hasta 60 facturas por hora.',
    }, { 'retry-after': '600' }));
    expect(message).toBe('Llegaste al límite de lecturas con IA por ahora: llena los datos a mano. Puedes leer hasta 60 facturas por hora. Puedes volver a intentar en 10 minutos.');
  });

  it('tiempo agotado en el navegador', () => {
    expect(readErrorMessage({ isAxiosError: true, code: 'ECONNABORTED' })).toContain('tardó demasiado');
    expect(readErrorMessage({ isAxiosError: true, code: 'ETIMEDOUT' })).toContain('tardó demasiado');
  });

  it('sin conexión y errores desconocidos', () => {
    expect(readErrorMessage({ isAxiosError: true, code: 'ERR_NETWORK' })).toContain('No se pudo conectar');
    expect(readErrorMessage(new Error('x'))).toBe('No se pudo leer el comprobante. Llena los datos a mano.');
    expect(readErrorMessage(httpError(500, {}))).toBe('No se pudo leer el comprobante. Llena los datos a mano.');
  });
});

describe('mensajes de error al guardar', () => {
  it('503/502 de almacenamiento: se puede guardar sin la foto', () => {
    expect(saveErrorInfo(httpError(503, { error: 'Almacenamiento de adjuntos no disponible' }))).toMatchObject({ storage: true });
    expect(saveErrorInfo(httpError(502, { error: 'No se pudieron guardar los adjuntos' }))).toMatchObject({ storage: true });
  });

  it('409 de comprobante repetido trae el enlace a la existente', () => {
    const info = saveErrorInfo(httpError(409, { error: 'Ese comprobante ya está registrado: Factura F001-45871 de X.', existingId: 'abc' }));
    expect(info).toEqual({ message: 'Ese comprobante ya está registrado: Factura F001-45871 de X.', storage: false, existingId: 'abc' });
  });

  it('409 sin existingId (otra categoría que no se puede ver) no inventa enlace', () => {
    expect(saveErrorInfo(httpError(409, { error: 'Esta factura ya está registrada' }))).toEqual({
      message: 'Esta factura ya está registrada', storage: false, existingId: undefined,
    });
  });
});
