import { createVersionGuard, fetchPublishedBuildId, type VersionGuard } from './utils/versionGuard';

/** Cada cuánto se pregunta al servidor con la app abierta. */
const BACKGROUND_CHECK_MS = 10 * 60 * 1000;

let guard: VersionGuard | null = null;

/** El guardián activo (null en desarrollo, donde no hay version.json). */
export function getVersionGuard(): VersionGuard | null {
  return guard;
}

/** Engancha el guardián de versión a la página. Llamar una vez, al arrancar. */
export function startVersionGuard(): void {
  if (guard || __BUILD_ID__ === 'dev') return;

  guard = createVersionGuard({
    currentBuildId: __BUILD_ID__,
    fetchServerBuildId: () => fetchPublishedBuildId(),
    reload: () => window.location.reload(),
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
