import { EventEmitter } from 'events';
import { NextFunction, Request, Response } from 'express';
import { isBodilessPath, requestLogger, sanitize } from '../requestLogger';

const SECRETS = {
  apiKey: 'AIzaSy-CLAVE-GEMINI-REAL-0001',
  newPassword: 'NuevaClave#2026',
  currentPassword: 'ClaveVieja#2025',
  confirmNewPassword: 'NuevaClave#2026-bis',
  refreshToken: 'eyJhbGciOi.refresh.token',
  pin: '4821',
  smtpPass: 'smtp-pass-123',
  clientSecret: 'oauth-client-secret',
  Authorization: 'Bearer abc.def.ghi',
};

function run(originalUrl: string, body: unknown, status = 400, responseBody: unknown = { error: 'Revisa los datos' }): string {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const res = Object.assign(new EventEmitter(), { statusCode: status, json: jest.fn() }) as unknown as Response & EventEmitter;
  const req = { id: 'req-1', method: 'POST', originalUrl, path: originalUrl.split('?')[0], body, ip: '127.0.0.1' } as unknown as Request;
  requestLogger(req, res, jest.fn() as NextFunction);
  res.json(responseBody);
  res.emit('finish');
  const lines = [...error.mock.calls, ...log.mock.calls].map(([line]) => String(line));
  error.mockRestore();
  log.mockRestore();
  expect(lines).toHaveLength(1);
  return lines[0];
}

describe('requestLogger', () => {
  it('una respuesta 400 no deja en el log ninguna clave, contraseña, token ni PIN', () => {
    const line = run('/api/users/me/password', { ...SECRETS, name: 'Ana' });
    for (const value of Object.values(SECRETS)) expect(line).not.toContain(value);
    const entry = JSON.parse(line);
    expect(entry.request_body).toMatchObject({ apiKey: '[REDACTED]', newPassword: '[REDACTED]', pin: '[REDACTED]', name: 'Ana' });
  });

  it('tacha también dentro de objetos anidados y de arreglos, y los arreglos siguen siendo arreglos', () => {
    const body = { items: [{ productId: 'p1', token: 'tok-secreto-1' }, { productId: 'p2', nested: { apiKey: 'k-secreta-2' } }], tags: ['a', 'b'] };
    const line = run('/api/inventory/purchases', body);
    expect(line).not.toContain('tok-secreto-1');
    expect(line).not.toContain('k-secreta-2');
    const entry = JSON.parse(line);
    expect(Array.isArray(entry.request_body.items)).toBe(true);
    expect(entry.request_body.items[0]).toEqual({ productId: 'p1', token: '[REDACTED]' });
    expect(entry.request_body.tags).toEqual(['a', 'b']);
  });

  it('tacha lo que la respuesta devuelva con nombres sensibles', () => {
    const line = run('/api/x', {}, 500, { error: 'falló', accessToken: 'acc-tok-999' });
    expect(line).not.toContain('acc-tok-999');
  });

  it.each([
    '/api/settings/integrations/invoice-ai',
    '/api/settings/integrations/invoice-ai/test?x=1',
    '/api/auth/login',
    '/api/auth/me/password',
  ])('nunca registra cuerpos de %s', url => {
    const line = run(url, { model: 'gemini-3.8-flash', email: 'ana@clinica.pe', algo: 'valor-visible' }, 401, { error: 'Sesión vencida', detalle: 'eco' });
    const entry = JSON.parse(line);
    expect(entry.request_body).toBeUndefined();
    expect(entry.response_body).toBeUndefined();
    expect(line).not.toContain('valor-visible');
    expect(line).not.toContain('ana@clinica.pe');
    expect(entry).toMatchObject({ event: 'http_request', status: 401, uri: url });
  });

  it('una respuesta correcta no registra cuerpos', () => {
    const entry = JSON.parse(run('/api/patients', { firstName: 'Ana', dni: '12345678' }, 200));
    expect(entry.request_body).toBeUndefined();
  });

  it('pin se tacha sólo con ese nombre exacto (no «shipping»)', () => {
    expect(sanitize({ PIN: '1', shipping: 'x', opinion: 'y' })).toEqual({ PIN: '[REDACTED]', shipping: 'x', opinion: 'y' });
  });

  it('las rutas sin cuerpo se reconocen por la ruta completa, no por un parecido', () => {
    expect(isBodilessPath('/api/auth')).toBe(true);
    expect(isBodilessPath('/api/AUTH/refresh')).toBe(true);
    expect(isBodilessPath('/api/authors')).toBe(false);
    expect(isBodilessPath('/api/settings/email')).toBe(false);
  });
});
