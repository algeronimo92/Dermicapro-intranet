import { generateJsonFromFile, GeminiError, listGeminiModels } from '../gemini.client';

const fetchMock = jest.fn();
beforeAll(() => { (global as unknown as { fetch: jest.Mock }).fetch = fetchMock; });
beforeEach(() => fetchMock.mockReset());

const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('listGeminiModels', () => {
  it('envía la clave en la cabecera (no en la URL) y deja sólo los modelos que leen documentos', async () => {
    fetchMock.mockResolvedValue(reply(200, { models: [
      { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/gemini-embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-3.8-flash-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/imagen-4', displayName: 'Imagen', supportedGenerationMethods: ['predict'] },
    ] }));
    expect(await listGeminiModels('clave-secreta-123456789')).toEqual([{ id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/v1beta/models?');
    expect(url).not.toContain('clave-secreta');
    expect(init.headers['x-goog-api-key']).toBe('clave-secreta-123456789');
  });

  it('una clave rechazada por Google se informa como clave no válida', async () => {
    fetchMock.mockResolvedValue(reply(400, { error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }));
    await expect(listGeminiModels('x'.repeat(30))).rejects.toMatchObject({ reason: 'invalid_key', statusCode: 400 });
  });

  it('sin conexión responde con un error claro', async () => {
    fetchMock.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(listGeminiModels('x'.repeat(30))).rejects.toBeInstanceOf(GeminiError);
  });
});

describe('generateJsonFromFile', () => {
  const params = {
    apiKey: 'k'.repeat(30), model: 'gemini-3.8-flash', prompt: 'lee', schema: { type: 'OBJECT' },
    file: { mimeType: 'application/pdf', content: Buffer.from('%PDF-1.7') },
  };

  it('manda el archivo en base64 y pide JSON con el esquema', async () => {
    fetchMock.mockResolvedValue(reply(200, {
      candidates: [{ content: { parts: [{ text: '{"isInvoice":true,' }, { text: '"items":[]}' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 40 },
    }));
    const result = await generateJsonFromFile(params);
    expect(result).toEqual({ data: { isInvoice: true, items: [] }, usage: { inputTokens: 900, outputTokens: 40 } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/models\/gemini-3\.8-flash:generateContent$/);
    const body = JSON.parse(init.body);
    expect(body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'application/pdf', data: Buffer.from('%PDF-1.7').toString('base64') });
    expect(body.generationConfig).toEqual({ responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' } });
  });

  it('no arma la URL con un modelo de nombre extraño', async () => {
    await expect(generateJsonFromFile({ ...params, model: '../otro' })).rejects.toMatchObject({ reason: 'model' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['respuesta bloqueada', { promptFeedback: { blockReason: 'SAFETY' } }, 'blocked'],
    ['respuesta que no es JSON', { candidates: [{ content: { parts: [{ text: 'no pude' }] } }] }, 'unavailable'],
  ])('%s: error para llenar a mano', async (_label, body, reason) => {
    fetchMock.mockResolvedValue(reply(200, body));
    await expect(generateJsonFromFile(params)).rejects.toMatchObject({ reason });
  });

  it('límite de uso de la cuenta', async () => {
    fetchMock.mockResolvedValue(reply(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }));
    await expect(generateJsonFromFile(params)).rejects.toMatchObject({ reason: 'quota', statusCode: 429 });
  });
});
