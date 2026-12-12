import { jest } from '@jest/globals';
import {
  CHUNK_RELOAD_KEY,
  RELOAD_TARGET_KEY,
  createVersionGuard,
  fetchPublishedBuildId,
} from '../versionGuard';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

function setup(serverBuildId: string | null, currentBuildId = 'build-A') {
  const reload = jest.fn();
  const storage = memoryStorage();
  let server = serverBuildId;
  const guard = createVersionGuard({
    currentBuildId,
    fetchServerBuildId: async () => server,
    reload,
    storage,
  });
  return { guard, reload, storage, setServer: (id: string | null) => { server = id; } };
}

describe('createVersionGuard', () => {
  it('al arrancar con el mismo build no recarga', async () => {
    const { guard, reload } = setup('build-A');
    await guard.checkNow();
    expect(reload).not.toHaveBeenCalled();
  });

  it('al arrancar con un build viejo recarga en el acto', async () => {
    const { guard, reload, storage } = setup('build-B');
    await guard.checkNow();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(RELOAD_TARGET_KEY)).toBe('build-B');
  });

  it('no entra en bucle: hacia el mismo build sólo recarga una vez', async () => {
    const { guard, reload } = setup('build-B');
    await guard.checkNow();
    await guard.checkNow();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('un deploy posterior sí vuelve a recargar', async () => {
    const { guard, reload, setServer } = setup('build-B');
    await guard.checkNow();
    setServer('build-C');
    await guard.checkNow();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('si no se sabe la versión del servidor no hace nada', async () => {
    const { guard, reload } = setup(null);
    await guard.checkNow();
    await guard.checkInBackground();
    await guard.onNavigation();
    expect(reload).not.toHaveBeenCalled();
  });

  it('con la app en uso no recarga hasta el siguiente cambio de pantalla', async () => {
    const { guard, reload } = setup('build-B');
    await guard.checkInBackground();
    expect(reload).not.toHaveBeenCalled();
    expect(guard.hasPendingUpdate()).toBe(true);

    await guard.onNavigation();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(guard.hasPendingUpdate()).toBe(false);
  });

  it('cambiar de pantalla sin build nuevo no recarga', async () => {
    const { guard, reload } = setup('build-A');
    await guard.checkInBackground();
    await guard.onNavigation();
    expect(reload).not.toHaveBeenCalled();
  });

  it('detecta un build al navegar antes de la siguiente comprobación periódica', async () => {
    const { guard, reload, setServer } = setup('build-A');
    await guard.checkNow();
    setServer('build-B');

    await guard.onNavigation();
    expect(guard.hasPendingUpdate()).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    await guard.onNavigation();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('un archivo del build que ya no existe recarga una sola vez', () => {
    const { guard, reload, storage } = setup('build-A');
    expect(guard.onChunkLoadError()).toBe(true);
    expect(guard.onChunkLoadError()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(CHUNK_RELOAD_KEY)).toBe('build-A');
  });
});

describe('fetchPublishedBuildId', () => {
  const respond = (ok: boolean, body: unknown) =>
    (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

  it('devuelve el buildId del servidor y pide sin caché', async () => {
    const fetchFn = jest.fn(respond(true, { buildId: 'build-B' }));
    await expect(fetchPublishedBuildId(fetchFn)).resolves.toBe('build-B');
    expect(fetchFn.mock.calls[0][0]).toMatch(/^\/version\.json\?t=\d+$/);
    expect(fetchFn.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
  });

  it('una respuesta con error o sin buildId es "no se sabe"', async () => {
    await expect(fetchPublishedBuildId(respond(false, {}))).resolves.toBeNull();
    await expect(fetchPublishedBuildId(respond(true, { otro: 1 }))).resolves.toBeNull();
    await expect(fetchPublishedBuildId(respond(true, '<html>'))).resolves.toBeNull();
  });

  it('un fallo de red es "no se sabe"', async () => {
    const failing = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    await expect(fetchPublishedBuildId(failing)).resolves.toBeNull();
  });
});
