import { Request, Response } from 'express';
import { putInvoiceAiSettings, testInvoiceAiRead } from '../integrationSettings.controller';
import { listGeminiModels } from '../../services/integrations/gemini.client';
import { getInvoiceAiConfig, saveInvoiceAi, storedApiKey, storedModel } from '../../services/integrations/invoiceAi.service';
import { runInvoiceRead } from '../../services/integrations/invoiceExtraction.service';

jest.mock('uuid', () => ({ v4: () => 'test-upload-id' }));
jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/invoice-attachment-storage', () => ({ invoiceAttachmentStorage: undefined }));
jest.mock('../../services/integrations/gemini.client', () => ({
  ...jest.requireActual('../../services/integrations/gemini.client'),
  listGeminiModels: jest.fn(),
}));
jest.mock('../../services/integrations/invoiceAi.service', () => ({
  ...jest.requireActual('../../services/integrations/invoiceAi.service'),
  getInvoiceAiConfig: jest.fn(),
  saveInvoiceAi: jest.fn(),
  storedApiKey: jest.fn(),
  storedModel: jest.fn(),
}));
jest.mock('../../services/integrations/invoiceExtraction.service', () => ({
  ...jest.requireActual('../../services/integrations/invoiceExtraction.service'),
  runInvoiceRead: jest.fn(),
}));

const models = listGeminiModels as jest.Mock;
const config = getInvoiceAiConfig as jest.Mock;
const save = saveInvoiceAi as jest.Mock;
const storedKey = storedApiKey as jest.Mock;
const savedModel = storedModel as jest.Mock;
const read = runInvoiceRead as jest.Mock;

const TYPED_KEY = 'AIzaSy-clave-escrita-0000000001';
const STORED_KEY = 'AIzaSy-clave-guardada-000000002';
const pdf = { mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.7 x'), size: 10 };
const request = (body: Record<string, unknown>, files: unknown[] = []) =>
  ({ id: 'req-1', body, files, user: { id: 'admin-1' } }) as unknown as Request;
function response() {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { json: jest.Mock; status: jest.Mock };
}
const run = {
  fields: {}, documentNumber: null, items: [], warnings: [], readFiles: 1, itemsDiscarded: 0,
  usage: { inputTokens: 1500, outputTokens: 90 }, model: 'gemini-3.8-flash', durationMs: 4100,
};

beforeEach(() => {
  jest.resetAllMocks();
  read.mockResolvedValue(run);
  save.mockResolvedValue({ configured: true });
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('Probar lectura', () => {
  it('con la clave guardada (aunque esté en pausa) y deja rastro', async () => {
    config.mockResolvedValue({ apiKey: STORED_KEY, model: 'gemini-3.8-flash' });
    savedModel.mockResolvedValue('gemini-3.8-flash');
    const res = response();
    await testInvoiceAiRead(request({}, [pdf]), res);
    expect(config).toHaveBeenCalledWith({ ignoreEnabled: true });
    expect(read.mock.calls[0][0]).toEqual({ apiKey: STORED_KEY, model: 'gemini-3.8-flash' });
    expect(read.mock.calls[0][3]).toMatchObject({ source: 'test', record: true, userId: 'admin-1' });
    expect(res.json).toHaveBeenCalledWith({
      fields: {}, documentNumber: null, items: [], warnings: [], readFiles: 1, itemsDiscarded: 0,
      durationMs: 4100, inputTokens: 1500, outputTokens: 90, model: 'gemini-3.8-flash',
    });
  });

  it('con clave y modelo escritos, sin guardar nada', async () => {
    const res = response();
    await testInvoiceAiRead(request({ apiKey: TYPED_KEY, model: 'gemini-3.8-pro' }, [pdf]), res);
    expect(config).not.toHaveBeenCalled();
    expect(read.mock.calls[0][0]).toEqual({ apiKey: TYPED_KEY, model: 'gemini-3.8-pro' });
    expect(read.mock.calls[0][3]).toMatchObject({ record: false });
    expect(save).not.toHaveBeenCalled();
  });

  it('sin clave escrita ni guardada: 400 claro', async () => {
    config.mockResolvedValue(null);
    const res = response();
    await testInvoiceAiRead(request({}, [pdf]), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toMatch(/Escribe la clave/);
    expect(read).not.toHaveBeenCalled();
  });

  it('sin archivo: 400', async () => {
    const res = response();
    await testInvoiceAiRead(request({ apiKey: TYPED_KEY }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('el fallo de Gemini se muestra al admin con su motivo', async () => {
    config.mockResolvedValue({ apiKey: STORED_KEY, model: 'gemini-3.8-flash' });
    const { GeminiError } = jest.requireActual('../../services/integrations/gemini.client');
    read.mockRejectedValue(new GeminiError('La clave de Gemini no tiene permiso para usar la API o este modelo.', 400, 'permission'));
    const res = response();
    await testInvoiceAiRead(request({}, [pdf]), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toMatch(/no tiene permiso/);
  });
});

describe('Guardar la integración', () => {
  it('si cambia el modelo con la clave guardada, lo valida contra la cuenta', async () => {
    savedModel.mockResolvedValue('gemini-3.8-flash');
    storedKey.mockResolvedValue(STORED_KEY);
    models.mockResolvedValue([{ id: 'gemini-3.8-flash', label: 'Flash' }]);
    const res = response();
    await putInvoiceAiSettings(request({ model: 'gemini-9-retirado', enabled: true }), res);
    expect(models).toHaveBeenCalledWith(STORED_KEY);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(save).not.toHaveBeenCalled();
  });

  it('pausar sin cambiar el modelo no depende de Google', async () => {
    savedModel.mockResolvedValue('gemini-3.8-flash');
    await putInvoiceAiSettings(request({ model: 'gemini-3.8-flash', enabled: false }), response());
    expect(models).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith({ apiKey: undefined, model: 'gemini-3.8-flash', enabled: false }, 'admin-1');
  });

  it('una clave nueva se valida siempre', async () => {
    models.mockResolvedValue([{ id: 'gemini-3.8-flash', label: 'Flash' }]);
    await putInvoiceAiSettings(request({ apiKey: TYPED_KEY, model: 'gemini-3.8-flash', enabled: false }), response());
    expect(models).toHaveBeenCalledWith(TYPED_KEY);
    expect(save).toHaveBeenCalledWith({ apiKey: TYPED_KEY, model: 'gemini-3.8-flash', enabled: false }, 'admin-1');
  });
});
