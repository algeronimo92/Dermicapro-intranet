import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, ClipboardCheck, PackageX, SearchCheck, TriangleAlert } from 'lucide-react';
import {
  INVENTORY_CHANGED_EVENT,
  notificationsService,
  type UserNotifications,
} from '../services/notifications.service';
import { summarizeNotifications } from './inventory/CountNotices';
import '../styles/notifications.css';

const REFRESH_MS = 3 * 60 * 1000;
const PANEL_WIDTH = 340;
const EDGE = 8;

interface NotificationBellProps {
  /** Al navegar desde el panel (en móvil cierra el menú). */
  onNavigate?: () => void;
}

/**
 * Campana del menú. Cada aviso llega por separado y la campana aparece si hay
 * cualquiera:
 * - productos en alerta de stock (admin e inventario),
 * - que falta el conteo de hoy (quien puede registrar conteos, sea cual sea su
 *   rol: el conteo se puede delegar a una asistente),
 * - conteos recientes con bajas fuera de lo normal (admin).
 * A quien sólo recibe el aviso del conteo no se le muestra el bloque de stock:
 * afirmaría algo que el sistema no le está informando.
 */
export function NotificationBell({ onNavigate }: NotificationBellProps) {
  const navigate = useNavigate();
  const [data, setData] = useState<UserNotifications | null>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    notificationsService.getMine().then(setData).catch(() => { /* se reintenta en el próximo ciclo */ });
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    window.addEventListener('focus', load);
    window.addEventListener(INVENTORY_CHANGED_EVENT, load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
      window.removeEventListener(INVENTORY_CHANGED_EVENT, load);
    };
  }, [load]);

  // El panel se abre hacia arriba desde la campana (está en el pie del menú).
  // En pantallas angostas se achica para no salirse.
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const width = Math.min(PANEL_WIDTH, window.innerWidth - EDGE * 2);
    const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE));
    setPosition({ left, bottom: window.innerHeight - rect.top + EDGE, width });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const summary = summarizeNotifications(data);
  if (!summary.visible) return null;

  const lowStock = data?.lowStock ?? null;
  const count = lowStock?.count ?? 0;

  const go = (to: string) => {
    setOpen(false);
    onNavigate?.();
    navigate(to);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`sidebar-icon-btn notification-bell${summary.hasAlerts ? ' has-alerts' : ''}`}
        onClick={() => { setOpen(o => !o); if (!open) load(); }}
        aria-label={summary.label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Notificaciones"
      >
        <Bell size={19} strokeWidth={1.75} />
        {summary.badge && <span className="notification-bell__badge" aria-hidden>{summary.badge}</span>}
      </button>

      {open && position && createPortal(
        <div
          ref={panelRef}
          className="notification-panel"
          role="dialog"
          aria-label="Notificaciones"
          style={{ left: position.left, bottom: position.bottom, width: position.width }}
        >
          <div className="notification-panel__header">
            <h2>Notificaciones</h2>
          </div>

          {summary.countTask && (
            <button type="button" className="notification-panel__task" onClick={() => go('/inventory/counts')}>
              <ClipboardCheck size={16} aria-hidden />
              <span>
                <strong>{summary.countTask.title}</strong>
                <span className="notification-panel__meta">{summary.countTask.detail} Toca para ir a Conteos.</span>
              </span>
            </button>
          )}

          {summary.unusual && (
            <button
              type="button"
              className="notification-panel__task notification-panel__task--review"
              onClick={() => go(`/inventory/counts/${summary.unusual!.countId}`)}
            >
              <SearchCheck size={16} aria-hidden />
              <span>
                <strong>{summary.unusual.title}</strong>
                <span className="notification-panel__meta">Toca para ver el más reciente y revisarlo.</span>
              </span>
            </button>
          )}

          {lowStock && (count === 0 ? (
            <p className="notification-panel__empty">
              {summary.countTask || summary.unusual ? 'Ningún producto está en alerta de stock.' : 'Todo en orden: ningún producto está en alerta de stock.'}
            </p>
          ) : (
            <>
              <p className="notification-panel__summary">
                <TriangleAlert size={16} aria-hidden />
                {count === 1 ? '1 producto llegó' : `${count} productos llegaron`} a su stock mínimo
              </p>
              <ul className="notification-panel__list">
                {lowStock.items.map(item => (
                  <li key={item.id}>
                    <button type="button" onClick={() => go(`/inventory/${item.id}`)}>
                      <span className={`notification-panel__icon${item.stock === 0 ? ' is-out' : ''}`} aria-hidden>
                        {item.stock === 0 ? <PackageX size={16} /> : <TriangleAlert size={16} />}
                      </span>
                      <span className="notification-panel__text">
                        <span className="notification-panel__name">{item.name}</span>
                        <span className="notification-panel__meta">
                          {[item.brand, item.presentation].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className={`notification-panel__stock${item.stock === 0 ? ' is-out' : ''}`}>
                        {item.stock === 0 ? 'Agotado' : `${item.stock} / mín. ${item.minStock}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {count > lowStock.items.length && (
                <p className="notification-panel__more">y {count - lowStock.items.length} más…</p>
              )}
            </>
          ))}

          {!lowStock && !summary.countTask && !summary.unusual && (
            <p className="notification-panel__empty">Todo en orden: el conteo de hoy ya está hecho.</p>
          )}

          {lowStock && (
            <div className="notification-panel__footer">
              <Link to="/inventory/shopping-list" onClick={() => { setOpen(false); onNavigate?.(); }}>
                Ver lista de compras
              </Link>
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
