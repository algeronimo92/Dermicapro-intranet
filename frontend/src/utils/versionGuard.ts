/**
 * Detecta que la pestaña corre un build anterior al publicado y la recarga
 * sin que nadie pierda lo que está escribiendo.
 *
 * Por qué existe: el navegador puede mostrar una copia guardada de la app
 * (pestaña restaurada, atrás/adelante, acceso directo en una tablet) que pide
 * JS y CSS viejos que siguen en su caché, y se veía el ERP de antes del
 * rediseño. nginx ya sirve index.html con no-store; esto cubre lo que quede.
 *
 * - Al arrancar o al restaurar la página: si el servidor tiene otro build,
 *   recarga en el acto (todavía no hay nada que perder).
 * - Con la app en uso: sólo lo anota, y recarga en el siguiente cambio de
 *   pantalla, nunca en medio de un formulario.
 * - Nunca recarga dos veces seguidas hacia el mismo build (evita bucles si el
 *   servidor y el navegador no se ponen de acuerdo).
 */

export interface VersionGuardDeps {
  /** Build que está corriendo en esta pestaña. */
  currentBuildId: string;
  /** Build publicado en el servidor, o null si no se pudo saber. */
  fetchServerBuildId: () => Promise<string | null>;
  reload: () => void;
  /** sessionStorage: sobrevive a la recarga, no a cerrar la pestaña. */
  storage: Pick<Storage, 'getItem' | 'setItem'>;
}

export const RELOAD_TARGET_KEY = 'dermicapro-version-reload-target';
export const CHUNK_RELOAD_KEY = 'dermicapro-chunk-reload-build';

export interface VersionGuard {
  /** Arranque o página restaurada: recarga ya si hay un build nuevo. */
  checkNow: () => Promise<void>;
  /** App en uso: si hay un build nuevo, lo deja pendiente. */
  checkInBackground: () => Promise<void>;
  /** Cambio de pantalla: aplica una actualización pendiente o busca una. */
  onNavigation: () => Promise<void>;
  /** Falló la carga de un archivo del build (ya no existe): recarga una vez. */
  onChunkLoadError: () => boolean;
  hasPendingUpdate: () => boolean;
}

export function createVersionGuard(deps: VersionGuardDeps): VersionGuard {
  const { currentBuildId, fetchServerBuildId, reload, storage } = deps;
  let pendingBuildId: string | null = null;
  let versionRequest: Promise<string | null> | null = null;

  /** Recarga hacia `target` salvo que ya lo hayamos intentado en esta pestaña. */
  const reloadTowards = (target: string): boolean => {
    if (storage.getItem(RELOAD_TARGET_KEY) === target) return false;
    storage.setItem(RELOAD_TARGET_KEY, target);
    reload();
    return true;
  };

  const readServerBuild = (): Promise<string | null> => {
    versionRequest ??= fetchServerBuildId().finally(() => { versionRequest = null; });
    return versionRequest;
  };

  const checkInBackground = async (): Promise<void> => {
    const serverBuildId = await readServerBuild();
    if (serverBuildId) {
      pendingBuildId = serverBuildId === currentBuildId ? null : serverBuildId;
    }
  };

  return {
    async checkNow() {
      const target = await readServerBuild();
      if (target && target !== currentBuildId) reloadTowards(target);
    },
    checkInBackground,
    async onNavigation() {
      const target = pendingBuildId;
      pendingBuildId = null;
      if (target && reloadTowards(target)) return;

      // La pantalla nueva ya está abierta. Si la consulta detecta un cambio,
      // la próxima navegación lo aplica sin interrumpir lo que se haga aquí.
      await checkInBackground();
    },
    onChunkLoadError() {
      if (storage.getItem(CHUNK_RELOAD_KEY) === currentBuildId) return false;
      storage.setItem(CHUNK_RELOAD_KEY, currentBuildId);
      reload();
      return true;
    },
    hasPendingUpdate: () => pendingBuildId !== null,
  };
}

/** Lee /version.json sin caché. Cualquier fallo es "no se sabe" (null). */
export async function fetchPublishedBuildId(
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetchFn(`/version.json?t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && typeof (body as { buildId?: unknown }).buildId === 'string') {
      return (body as { buildId: string }).buildId;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
