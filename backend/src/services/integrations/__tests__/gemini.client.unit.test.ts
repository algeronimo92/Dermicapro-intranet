import { GENERATE_TIMEOUT_MS, generateJsonFromFiles, GeminiError, geminiTiming, isConfigurationFailure, listGeminiModels } from '../gemini.client';

const fetchMock = jest.fn();
beforeAll(() => {
  (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  geminiTiming.retryDelayMs = 1;
});
beforeEach(() => fetchMock.mockReset());

const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const googleError = (code: number, status: string, message = 'detalle de Google') => reply(code, { error: { code, status, message } });
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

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

describe('generateJsonFromFiles', () => {
  const pdf = { mimeType: 'application/pdf', content: Buffer.from('%PDF-1.7') };
  const photo = { mimeType: 'image/jpeg', content: Buffer.from([0xff, 0xd8, 0xff, 0x01]) };
  const params = { apiKey: 'k'.repeat(30), model: 'gemini-3.8-flash', prompt: 'lee', schema: { type: 'OBJECT' }, files: [pdf] };
  const ok = reply(200, {
    candidates: [{ content: { parts: [{ text: '{"isInvoice":true,' }, { text: '"items":[]}' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 40 },
  });

  it('manda el archivo en base64 y pide JSON con el esquema', async () => {
    fetchMock.mockResolvedValue(ok);
    const result = await generateJsonFromFiles(params);
    expect(result).toEqual({ data: { isInvoice: true, items: [] }, usage: { inputTokens: 900, outputTokens: 40 } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/models\/gemini-3\.8-flash:generateContent$/);
    const body = JSON.parse(init.body);
    expect(body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'application/pdf', data: Buffer.from('%PDF-1.7').toString('base64') });
    expect(body.generationConfig).toEqual({ responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' } });
  });

  it('varios archivos van en una sola llamada, en orden y antes de la instrucción', async () => {
    fetchMock.mockResolvedValue(ok);
    await generateJsonFromFiles({ ...params, files: [photo, pdf] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const parts = JSON.parse(fetchMock.mock.calls[0][1].body).contents[0].parts;
    expect(parts.map((part: { inlineData?: { mimeType: string }; text?: string }) => part.inlineData?.mimeType ?? part.text))
      .toEqual(['image/jpeg', 'application/pdf', 'lee']);
  });

  it('el plazo hacia Gemini es de 50 s (el nginx de producción corta a los 60)', () => {
    expect(GENERATE_TIMEOUT_MS).toBe(50_000);
  });

  it('no arma la URL con un modelo de nombre extraño', async () => {
    await expect(generateJsonFromFiles({ ...params, model: '../otro' })).rejects.toMatchObject({ reason: 'model' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['respuesta bloqueada', { promptFeedback: { blockReason: 'SAFETY' } }, 'blocked'],
    ['respuesta que no es JSON', { candidates: [{ content: { parts: [{ text: 'no pude' }] }, finishReason: 'STOP' }] }, 'bad_response'],
    ['respuesta cortada', { candidates: [{ content: { parts: [{ text: '{"items":[{"desc' }] }, finishReason: 'MAX_TOKENS' }] }, 'truncated'],
    ['respuesta detenida por otro motivo', { candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'RECITATION' }] }, 'blocked'],
  ])('%s: error para llenar a mano, sin invitar a reintentar', async (_label, body, reason) => {
    fetchMock.mockResolvedValue(reply(200, body));
    const error = await generateJsonFromFiles(params).catch(e => e);
    expect(error).toMatchObject({ reason });
    expect(error.message).toMatch(/a mano/);
    expect(error.message).not.toMatch(/Intenta de nuevo/i);
  });

  it('límite de uso de la cuenta', async () => {
    fetchMock.mockResolvedValue(reply(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }));
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason: 'quota', statusCode: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('conserva el status HTTP, error.status y error.message de Google (sin la clave)', async () => {
    fetchMock.mockResolvedValue(googleError(400, 'INVALID_ARGUMENT', `Bad schema for key ${'k'.repeat(30)}: enum not allowed`));
    const error: GeminiError = await generateJsonFromFiles(params).catch(e => e);
    expect(error).toMatchObject({ reason: 'unsupported', httpStatus: 400, googleStatus: 'INVALID_ARGUMENT' });
    expect(error.googleMessage).toBe('Bad schema for key [clave]: enum not allowed');
    expect(error.message).not.toMatch(/Intenta de nuevo/i);
  });

  it('recorta un mensaje de Google muy largo', async () => {
    fetchMock.mockResolvedValue(googleError(400, 'INVALID_ARGUMENT', 'x'.repeat(5000)));
    const error: GeminiError = await generateJsonFromFiles(params).catch(e => e);
    expect(error.googleMessage).toHaveLength(300);
  });

  it.each([
    [403, 'PERMISSION_DENIED', 'permission'],
    [401, 'UNAUTHENTICATED', 'invalid_key'],
    [404, 'NOT_FOUND', 'model'],
    [400, 'FAILED_PRECONDITION', 'precondition'],
    [413, 'INVALID_ARGUMENT', 'too_large'],
  ])('%s %s se clasifica como %s', async (code, status, reason) => {
    fetchMock.mockResolvedValue(googleError(code, status));
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason, httpStatus: code });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('un 400 por tamaño dice qué hacer', async () => {
    fetchMock.mockResolvedValue(googleError(400, 'INVALID_ARGUMENT', 'Request payload size exceeds the limit: 20971520 bytes.'));
    const error = await generateJsonFromFiles(params).catch(e => e);
    expect(error).toMatchObject({ reason: 'too_large' });
    expect(error.message).toMatch(/fotos más cerca o sube el PDF/);
  });

  it('un esquema rechazado no se confunde con un archivo pesado', async () => {
    fetchMock.mockResolvedValue(googleError(400, 'INVALID_ARGUMENT',
      'Invalid JSON payload received. Unknown name "nullable" at \'generation_config.response_schema\': Cannot find field.'));
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason: 'unsupported' });
  });

  it('clave, permiso, precondición y modelo son fallos de configuración; el resto no', () => {
    expect(['invalid_key', 'permission', 'precondition', 'model'].every(r => isConfigurationFailure(r as never))).toBe(true);
    expect(['quota', 'timeout', 'unsupported', 'unavailable', 'blocked'].some(r => isConfigurationFailure(r as never))).toBe(false);
  });

  it.each([500, 503])('reintenta una sola vez ante un %s pasajero de Google', async code => {
    fetchMock.mockResolvedValueOnce(googleError(code, 'UNAVAILABLE')).mockResolvedValueOnce(ok);
    await expect(generateJsonFromFiles(params)).resolves.toMatchObject({ usage: { inputTokens: 900 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('si el reintento también falla, avisa que Gemini no responde', async () => {
    fetchMock.mockResolvedValue(googleError(503, 'UNAVAILABLE'));
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason: 'unavailable', httpStatus: 503, statusCode: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('no reintenta un 502 ni un fallo de conexión', async () => {
    fetchMock.mockResolvedValue(googleError(502, 'UNAVAILABLE'));
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason: 'unavailable' });
    fetchMock.mockReset();
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tiempo agotado: «la lectura tardó demasiado», sin reintento', async () => {
    fetchMock.mockRejectedValue(timeout());
    const error = await generateJsonFromFiles(params).catch(e => e);
    expect(error).toMatchObject({ reason: 'timeout', statusCode: 504 });
    expect(error.message).toMatch(/tardó demasiado/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('el tiempo también puede vencer mientras llega el cuerpo de la respuesta', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => { throw timeout(); } });
    await expect(generateJsonFromFiles(params)).rejects.toMatchObject({ reason: 'timeout' });
  });
});
