import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { getVersionGuard } from '../startVersionGuard';

/**
 * Si mientras la app estaba abierta se publicó un build nuevo, recarga al
 * cambiar de pantalla: ya se dejó la anterior, así que no se pierde nada a
 * medio escribir. La recarga abre la pantalla a la que se iba.
 */
export function VersionReloadOnNavigation(): null {
  const { pathname } = useLocation();
  const previousPathname = useRef(pathname);

  useEffect(() => {
    if (previousPathname.current === pathname) return;
    previousPathname.current = pathname;
    void getVersionGuard()?.onNavigation();
  }, [pathname]);

  return null;
}
