import prisma from '../../../config/database';
import { dbRoleContext } from '../../../config/dbRoleContext';
import { encryptSecret } from '../../../utils/secretCipher';
import {
  getInvoiceAiConfig, invoiceAiAvailable, KEY_UNREADABLE_MESSAGE, readInvoiceAiStatus, recordInvoiceAiFailure,
  recordInvoiceAiSuccess, saveInvoiceAi, StoredKeyUnreadableError,
} from '../invoiceAi.service';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {
  integrationSetting: { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  $executeRaw: jest.fn(),
} }));

const findUnique = prisma.integrationSetting.findUnique as jest.Mock;
const upsert = prisma.integrationSetting.upsert as jest.Mock;
const executeRaw = prisma.$executeRaw as unknown as jest.Mock;

const API_KEY = 'AIzaSy-clave-de-prueba-123456789';
const row = (overrides: Record<string, unknown> = {}) => ({
  key: 'invoice_ai', provider: 'gemini', apiKeyEnc: encryptSecret('integration_settings.invoice_ai.api_key', API_KEY),
  model: 'gemini-3.8-flash', enabled: true, updatedAt: new Date('2026-11-01T00:00:00Z'), updatedById: 'admin',
  lastErrorAt: null, lastErrorMessage: null, lastSuccessAt: null, ...overrides,
});
// Una clave cifrada con otro secreto (como si hubiera cambiado SETTINGS_ENCRYPTION_KEY).
const unreadable = () => row({ apiKeyEnc: 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AAAA' });

beforeEach(() => jest.resetAllMocks());

describe('estado de la integración', () => {
  it('incluye el último fallo y la última lectura correcta', async () => {
    findUnique.mockResolvedValue(row({
      lastErrorAt: new Date('2026-11-28T10:00:00Z'), lastErrorMessage: 'Se alcanzó el límite', lastSuccessAt: new Date('2026-11-27T10:00:00Z'),
    }));
    expect(await readInvoiceAiStatus()).toMatchObject({
      configured: true, enabled: true, keyHint: '6789',
      lastErrorAt: new Date('2026-11-28T10:00:00Z'), lastErrorMessage: 'Se alcanzó el límite', lastSuccessAt: new Date('2026-11-27T10:00:00Z'),
    });
  });

  it('sin integración, todo vacío', async () => {
    findUnique.mockResolvedValue(null);
    expect(await readInvoiceAiStatus()).toMatchObject({ configured: false, lastErrorAt: null, lastErrorMessage: null, lastSuccessAt: null });
  });

  it('una clave que ya no se puede descifrar se muestra al admin como fallo y apaga la lectura', async () => {
    findUnique.mockResolvedValue(unreadable());
    const status = await readInvoiceAiStatus();
    expect(status).toMatchObject({ configured: true, keyHint: null, lastErrorMessage: KEY_UNREADABLE_MESSAGE });
    expect(status.lastErrorAt).toBeInstanceOf(Date);
    expect(await invoiceAiAvailable()).toBe(false);
    await expect(getInvoiceAiConfig()).rejects.toBeInstanceOf(StoredKeyUnreadableError);
  });

  it('disponible sólo si está activa y la clave se puede leer', async () => {
    findUnique.mockResolvedValue(row());
    expect(await invoiceAiAvailable()).toBe(true);
    findUnique.mockResolvedValue(row({ enabled: false }));
    expect(await invoiceAiAvailable()).toBe(false);
    findUnique.mockResolvedValue(null);
    expect(await invoiceAiAvailable()).toBe(false);
  });

  it('la prueba del admin usa la clave guardada aunque la integración esté en pausa', async () => {
    findUnique.mockResolvedValue(row({ enabled: false }));
    expect(await getInvoiceAiConfig()).toBeNull();
    expect(await getInvoiceAiConfig({ ignoreEnabled: true })).toEqual({ apiKey: API_KEY, model: 'gemini-3.8-flash' });
  });
});

describe('guardar', () => {
  it('limpia el último fallo: guardar es la respuesta del admin', async () => {
    findUnique.mockResolvedValue(row({ lastErrorAt: new Date(), lastErrorMessage: 'clave revocada' }));
    await saveInvoiceAi({ model: 'gemini-3.8-pro', enabled: true }, 'admin');
    expect(upsert.mock.calls[0][0].update).toMatchObject({ model: 'gemini-3.8-pro', lastErrorAt: null, lastErrorMessage: null });
  });

  it('sin clave nueva no vuelve a guardar una clave que no se puede leer', async () => {
    findUnique.mockResolvedValue(unreadable());
    await expect(saveInvoiceAi({ model: 'gemini-3.8-flash', enabled: false }, 'admin')).rejects.toBeInstanceOf(StoredKeyUnreadableError);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('rastro de la última lectura', () => {
  it('se escribe como dueño de la base, sin tocar updated_at', async () => {
    const roles: (string | null | undefined)[] = [];
    executeRaw.mockImplementation(async () => { roles.push(dbRoleContext.getStore()?.dbRole); return 1; });
    await dbRoleContext.run({ dbRole: 'emp_0123456789abcdef0123456789abcdef' }, async () => {
      await recordInvoiceAiSuccess();
      await recordInvoiceAiFailure('Gemini no está respondiendo');
    });
    expect(roles).toEqual([null, null]);
    const [successSql] = executeRaw.mock.calls[0];
    const [failureSql, ...values] = executeRaw.mock.calls[1];
    expect(successSql.join('')).toMatch(/last_success_at = now\(\), last_error_at = NULL/);
    expect(successSql.join('')).not.toMatch(/updated_at/);
    expect(failureSql.join('')).toMatch(/last_error_at = now\(\)/);
    expect(values).toContain('Gemini no está respondiendo');
  });

  it('si no se puede escribir, la lectura no se rompe', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    executeRaw.mockRejectedValue(new Error('conexión perdida'));
    await expect(recordInvoiceAiFailure('x')).resolves.toBeUndefined();
    await expect(recordInvoiceAiSuccess()).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
