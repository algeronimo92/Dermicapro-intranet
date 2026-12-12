import { createVersionGuard, fetchPublishedBuildId, type VersionGuard } from './utils/versionGuard';

/** Cada cuánto se pregunta al servidor con la app abierta. */
const BACKGROUND_CHECK_MS = 60 * 1000;
const REFRESH_PARAM = '_dp_refresh';

let guard: VersionGuard | null = null;

/** El guardián activo (null en desarrollo, donde no hay version.json). */
export function getVersionGuard(): VersionGuard | null {
  return guard;
}

/** Engancha el guardián de versión a la página. Llamar una vez, al arrancar. */
export function startVersionGuard(): void {
  if (guard || __BUILD_ID__ === 'dev') return;

  const currentUrl = new URL(window.location.href);
  if (currentUrl.searchParams.has(REFRESH_PARAM)) {
    currentUrl.searchParams.delete(REFRESH_PARAM);
    window.history.replaceState(window.history.state, '', currentUrl.href);
  }

  guard = createVersionGuard({
    currentBuildId: __BUILD_ID__,
    fetchServerBuildId: () => fetchPublishedBuildId(),
    reload: () => {
      // Una URL nueva fuerza una solicitud del documento aunque el navegador
      // conserve el HTML anterior para la URL original.
      const refreshUrl = new URL(window.location.href);
      refreshUrl.searchParams.set(REFRESH_PARAM, String(Date.now()));
      window.location.replace(refreshUrl.href);
    },
    storage: window.sessionStorage,
  });
  const active = guard;

  void active.checkNow();

  // Página sacada de la caché de atrás/adelante: su JS es el de entonces.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void active.checkNow();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void active.checkInBackground();
  });

  window.setInterval(() => {
    if (document.visibilityState === 'visible') void active.checkInBackground();
  }, BACKGROUND_CHECK_MS);

  // Un import dinámico de un build que ya no está en el servidor.
  window.addEventListener('vite:preloadError', (event) => {
    if (active.onChunkLoadError()) event.preventDefault();
  });
}
