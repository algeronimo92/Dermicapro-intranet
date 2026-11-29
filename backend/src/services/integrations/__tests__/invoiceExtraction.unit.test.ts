import {
  CREDIT_NOTE_WARNING, extractInvoice, INVOICE_SCHEMA, invoicePrompt, MAX_EXTRACTED_ITEMS, normalizeExtraction,
  prepareFilesForReading, runInvoiceRead,
} from '../invoiceExtraction.service';
import { generateJsonFromFiles, GeminiError } from '../gemini.client';
import { getInvoiceAiConfig, recordInvoiceAiFailure, recordInvoiceAiSuccess, StoredKeyUnreadableError } from '../invoiceAi.service';

jest.mock('uuid', () => ({ v4: () => 'test-upload-id' }));
jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../gemini.client', () => ({
  ...jest.requireActual('../gemini.client'),
  generateJsonFromFiles: jest.fn(),
}));
jest.mock('../invoiceAi.service', () => ({
  ...jest.requireActual('../invoiceAi.service'),
  getInvoiceAiConfig: jest.fn(),
  recordInvoiceAiFailure: jest.fn(),
  recordInvoiceAiSuccess: jest.fn(),
}));

const generate = generateJsonFromFiles as jest.Mock;
const config = getInvoiceAiConfig as jest.Mock;
const recordFailure = recordInvoiceAiFailure as jest.Mock;
const recordSuccess = recordInvoiceAiSuccess as jest.Mock;

const CLINIC = '20615564819';
const NOW = new Date('2026-11-29T15:00:00.000Z');
const read = (raw: unknown, readFiles?: number) => normalizeExtraction(raw, CLINIC, NOW, readFiles);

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
    { description: 'Protector solar FPS 50 x 50 ml', quantity: 12, unit: 'UND', code: '7750000000017', unitsPerPackage: null },
    { description: 'Gel limpiador 200 ml', quantity: 6, unit: null, code: null },
  ],
};

beforeEach(() => jest.resetAllMocks());

describe('normalizeExtraction', () => {
  it('deja los datos listos para el formulario', () => {
    const result = read(good);
    expect(result.fields).toEqual({
      documentType: 'Factura',
      series: 'F001',
      number: '00012345',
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
    expect(result.items[0]).toEqual({
      description: 'Protector solar FPS 50 x 50 ml', quantity: 12, unit: 'UND', code: '7750000000017', unitsPerPackage: null,
    });
    expect(result.warnings).toEqual([]);
    expect(result.readFiles).toBe(1);
    expect(result.itemsDiscarded).toBe(0);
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

  describe('serie y número', () => {
    it('se devuelven por separado, normalizados', () => {
      expect(read({ ...good, series: ' f 001', number: '45871' }).fields).toMatchObject({ series: 'F001', number: '45871' });
    });

    it('si el modelo los junta en number, se separan', () => {
      const result = read({ ...good, series: null, number: 'E001-000789' });
      expect(result.fields).toMatchObject({ series: 'E001', number: '000789' });
      expect(result.documentNumber).toBe('E001-000789');
    });

    it('lo que no tiene el formato de SUNAT queda vacío y se avisa', () => {
      const result = read({ ...good, series: 'FACTURA01', number: 'ABC' });
      expect(result.fields.series).toBeUndefined();
      expect(result.fields.number).toBeUndefined();
      expect(result.documentNumber).toBeNull();
      expect(result.warnings[0]).toMatch(/serie, número/);
    });
  });

  describe('líneas', () => {
    it('cuenta y avisa las líneas descartadas, en vez de perderlas en silencio', () => {
      const items = [{ description: '', quantity: 3 }, { description: 'Sérum', quantity: 0 }, { description: 'Crema', quantity: '4' }];
      const result = read({ ...good, items });
      expect(result.items).toEqual([{ description: 'Crema', quantity: 4, unit: null, code: null, unitsPerPackage: null }]);
      expect(result.itemsDiscarded).toBe(2);
      expect(result.warnings).toContain('2 líneas de producto no se pudieron leer bien (descripción o cantidad ilegible): agrégalas a mano.');
    });

    it('una sola línea descartada se dice en singular', () => {
      expect(read({ ...good, items: [...good.items, { description: 'Tónico', quantity: -1 }] }).warnings)
        .toContain('1 línea de producto no se pudo leer bien (descripción o cantidad ilegible): agrégala a mano.');
    });

    it('avisa cuando no se leyó ninguna línea', () => {
      const result = read({ ...good, items: [] });
      expect(result.warnings).toContain('No se leyó ninguna línea de producto: agrégalas a mano.');
      expect(result.itemsDiscarded).toBe(0);
    });

    it(`avisa si el comprobante pasa de ${MAX_EXTRACTED_ITEMS} líneas`, () => {
      const items = Array.from({ length: MAX_EXTRACTED_ITEMS + 3 }, (_, i) => ({ description: `Producto ${i}`, quantity: 1 }));
      const result = read({ ...good, items });
      expect(result.items).toHaveLength(MAX_EXTRACTED_ITEMS);
      expect(result.itemsDiscarded).toBe(3);
      expect(result.warnings).toContainEqual(expect.stringMatching(/más de 200 líneas/));
    });

    it('con líneas pero sin totales, avisa que puede faltar una página', () => {
      const result = read({ ...good, taxableSubtotal: null, tax: null, total: null });
      expect(result.warnings).toContainEqual(expect.stringMatching(/puede faltar una página/));
      expect(result.warnings.join(' ')).not.toMatch(/subtotal gravado, IGV, total/);
    });

    it('la cantidad es la facturada: nunca se multiplica por el empaque', () => {
      const result = read({ ...good, items: [{ description: 'Guantes de nitrilo x 100', quantity: 2, unit: 'CJA', unitsPerPackage: 100 }] });
      expect(result.items[0]).toMatchObject({ quantity: 2, unit: 'CJA', unitsPerPackage: 100 });
    });

    it.each([
      [100, 100], ['50', 50], [10_000, 10_000],
      [1, null], [0, null], [-5, null], [12.5, null], [10_001, null], ['x 50 ml', null], [null, null], [undefined, null], [true, null],
    ])('unitsPerPackage %p → %p', (value, expected) => {
      const result = read({ ...good, items: [{ description: 'Producto', quantity: 1, unitsPerPackage: value }] });
      expect(result.items[0].unitsPerPackage).toBe(expected);
    });
  });

  it.each(['Nota de crédito', 'Nota de débito'])('%s: avisa que no suma stock y lleva a Devoluciones', documentType => {
    expect(read({ ...good, documentType }).warnings).toContain(CREDIT_NOTE_WARNING);
    expect(CREDIT_NOTE_WARNING).toBe('Es una nota de crédito/débito: no suma stock. Si devolviste productos, regístralo en Devoluciones.');
  });

  it('devuelve cuántos archivos se leyeron', () => {
    expect(read(good, 3).readFiles).toBe(3);
  });

  it('rechaza un archivo que no es un comprobante', () => {
    expect(() => read({ isInvoice: false, items: [] })).toThrow(expect.objectContaining({ statusCode: 422 }));
  });

  it('una respuesta vacía o extraña no rompe: todo queda por llenar', () => {
    const result = read(null);
    expect(result.fields).toEqual({});
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringMatching(/^No se pudo leer:/),
      'No se leyó ninguna línea de producto: agrégalas a mano.',
    ]);
  });
});

describe('instrucción y esquema', () => {
  it('con varios archivos, dice que son páginas del mismo comprobante', () => {
    expect(invoicePrompt(3)).toMatch(/Estos 3 archivos son las páginas, en orden, de UN SOLO comprobante/);
    expect(invoicePrompt(1)).not.toMatch(/páginas/);
  });

  it('quantity es la cantidad facturada y «x 50 ml» no es unidades por empaque', () => {
    const prompt = invoicePrompt(1);
    expect(prompt).toMatch(/quantity es 2 \(no 200\)/);
    expect(prompt).toMatch(/"x 50 ml".*NO es unidades por empaque/);
    const item = INVOICE_SCHEMA.properties.items.items.properties;
    expect(item.quantity.description).toMatch(/sin multiplicar/);
    expect(item.unitsPerPackage).toMatchObject({ type: 'INTEGER', nullable: true });
    expect((INVOICE_SCHEMA.properties.series as { description?: string }).description).toMatch(/sin el número/);
  });
});

describe('prepareFilesForReading', () => {
  const pdf = (size = 100) => ({ mimetype: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(size)]), size: size + 8 }) as Express.Multer.File;

  it('pide al menos un archivo y como máximo cinco', () => {
    expect(() => prepareFilesForReading([])).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => prepareFilesForReading(undefined)).toThrow(/Adjunta/);
    expect(() => prepareFilesForReading(Array.from({ length: 6 }, () => pdf()))).toThrow(/hasta 5 archivos/);
    expect(prepareFilesForReading([pdf(), pdf()])).toHaveLength(2);
  });

  it('revisa el contenido real de cada archivo', () => {
    const fake = { mimetype: 'application/pdf', buffer: Buffer.from('no soy un pdf'), size: 13 } as Express.Multer.File;
    expect(() => prepareFilesForReading([pdf(), fake])).toThrow(/no coincide/);
  });

  it('no pasa de 15 MB en total', () => {
    const four = 4 * 1024 * 1024;
    expect(() => prepareFilesForReading([pdf(four), pdf(four), pdf(four), pdf(four)])).toThrow(/15 MB/);
    expect(prepareFilesForReading([pdf(four), pdf(four), pdf(four)])).toHaveLength(3);
  });
});

describe('fotos HEIC y WebP (iPhone, Android) que el navegador no pudo convertir', () => {
  const file = (mimetype: string, head: Buffer) => ({ mimetype, buffer: Buffer.concat([head, Buffer.alloc(64)]), size: head.length + 64 }) as Express.Multer.File;
  const heic = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp' + brand, 'latin1')]);

  it('acepta HEIC/HEIF reales y las manda a leer con su tipo', () => {
    expect(prepareFilesForReading([file('image/heic', heic('heic'))])).toEqual([{ mimeType: 'image/heic', content: expect.any(Buffer) }]);
    expect(prepareFilesForReading([file('image/heif', heic('mif1'))])).toHaveLength(1);
  });

  it('acepta WebP real', () => {
    const webp = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP', 'latin1')]);
    expect(prepareFilesForReading([file('image/webp', webp)])).toHaveLength(1);
  });

  it('rechaza lo que dice ser HEIC o WebP y no lo es', () => {
    expect(() => prepareFilesForReading([file('image/heic', Buffer.from('%PDF-1.7 disfrazado'))])).toThrow(/no coincide/);
    expect(() => prepareFilesForReading([file('image/heic', heic('isom'))])).toThrow(/no coincide/); // un MP4, no una foto
    expect(() => prepareFilesForReading([file('image/webp', Buffer.from('RIFF....AVI '))])).toThrow(/no coincide/);
  });
});

describe('runInvoiceRead / extractInvoice', () => {
  const files = [{ mimeType: 'application/pdf', content: Buffer.from('%PDF-1.7') }, { mimeType: 'application/pdf', content: Buffer.from('%PDF-1.7') }];
  const ctx = { requestId: 'req-1', userId: 'u1' };
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => { logSpy.mockRestore(); warnSpy.mockRestore(); });

  it('una sola llamada con todos los archivos y la instrucción de páginas; registra éxito y duración', async () => {
    config.mockResolvedValue({ apiKey: 'k'.repeat(30), model: 'gemini-3.8-flash' });
    generate.mockResolvedValue({ data: good, usage: { inputTokens: 1200, outputTokens: 80 } });
    const result = await extractInvoice(files, CLINIC, ctx);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ files, model: 'gemini-3.8-flash', prompt: expect.stringMatching(/Estos 2 archivos/) });
    expect(result).toMatchObject({ readFiles: 2, model: 'gemini-3.8-flash', usage: { inputTokens: 1200 } });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(recordSuccess).toHaveBeenCalled();
    const event = JSON.parse(logSpy.mock.calls.find(([line]) => String(line).includes('invoice_ai_extraction'))![0]);
    expect(event).toMatchObject({ request_id: 'req-1', user_id: 'u1', files: 2, input_tokens: 1200, duration_ms: expect.any(Number) });
  });

  it('un fallo de Gemini queda registrado con lo que dijo Google, nunca con la clave', async () => {
    const apiKey = 'AIzaSy-clave-secreta-de-prueba-1234';
    config.mockResolvedValue({ apiKey, model: 'gemini-3.8-flash' });
    generate.mockRejectedValue(new GeminiError('Gemini no admitió este archivo...', 400, 'unsupported', {
      httpStatus: 400, googleStatus: 'INVALID_ARGUMENT', googleMessage: 'Unsupported MIME type',
    }));
    await expect(extractInvoice(files, CLINIC, ctx)).rejects.toMatchObject({ reason: 'unsupported' });
    const line = warnSpy.mock.calls.map(([l]) => String(l)).find(l => l.includes('invoice_ai_failed'))!;
    expect(JSON.parse(line)).toMatchObject({
      event: 'invoice_ai_failed', request_id: 'req-1', user_id: 'u1', model: 'gemini-3.8-flash', reason: 'unsupported',
      google_http_status: 400, google_status: 'INVALID_ARGUMENT', google_message: 'Unsupported MIME type', duration_ms: expect.any(Number),
    });
    expect(line).not.toContain(apiKey);
    expect(recordFailure).toHaveBeenCalledWith('Gemini no admitió este archivo...');
    expect(recordSuccess).not.toHaveBeenCalled();
  });

  it('una clave guardada que ya no se puede descifrar queda registrada como fallo', async () => {
    config.mockRejectedValue(new StoredKeyUnreadableError());
    await expect(extractInvoice(files, CLINIC, ctx)).rejects.toBeInstanceOf(StoredKeyUnreadableError);
    expect(recordFailure).toHaveBeenCalled();
    expect(warnSpy.mock.calls.map(([l]) => String(l)).join()).toContain('"reason":"key_unreadable"');
  });

  it('sin integración activa: 503 sin llamar a Gemini', async () => {
    config.mockResolvedValue(null);
    await expect(extractInvoice(files, CLINIC, ctx)).rejects.toMatchObject({ statusCode: 503 });
    expect(generate).not.toHaveBeenCalled();
  });

  it('la prueba con una clave escrita no guarda rastro', async () => {
    generate.mockResolvedValue({ data: good, usage: { inputTokens: 1, outputTokens: 1 } });
    await runInvoiceRead({ apiKey: 'k'.repeat(30), model: 'gemini-3.8-flash' }, files, CLINIC, { source: 'test', record: false });
    generate.mockRejectedValue(new GeminiError('x', 502, 'unavailable'));
    await expect(runInvoiceRead({ apiKey: 'k'.repeat(30), model: 'gemini-3.8-flash' }, files, CLINIC, { source: 'test', record: false }))
      .rejects.toBeInstanceOf(GeminiError);
    expect(recordSuccess).not.toHaveBeenCalled();
    expect(recordFailure).not.toHaveBeenCalled();
  });

  it('si no es un comprobante, Gemini igual respondió: cuenta como lectura correcta', async () => {
    generate.mockResolvedValue({ data: { isInvoice: false, items: [] }, usage: { inputTokens: 1, outputTokens: 1 } });
    await expect(runInvoiceRead({ apiKey: 'k'.repeat(30), model: 'gemini-3.8-flash' }, files, CLINIC, { source: 'extract', record: true }))
      .rejects.toMatchObject({ statusCode: 422 });
    expect(recordSuccess).toHaveBeenCalled();
  });
});
