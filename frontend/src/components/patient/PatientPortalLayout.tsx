import React, { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  CalendarDays, FileText, Home, KeyRound, LogOut, Menu, Sparkles, Wallet, X, LucideIcon,
} from 'lucide-react';
import { usePatientAuth } from '../../contexts/PatientAuthContext';
import '../../styles/patient-portal.css';

interface NavItem {
  label: string;
  icon: LucideIcon;
  /** Sin ruta: todavía no existe y se muestra como «Pronto». */
  to?: string;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Inicio', icon: Home, to: '/patient/dashboard' },
  { label: 'Mis citas', icon: CalendarDays },
  { label: 'Mis tratamientos', icon: Sparkles },
  { label: 'Historial médico', icon: FileText },
  { label: 'Mis pagos', icon: Wallet },
  { label: 'Cambiar contraseña', icon: KeyRound, to: '/patient/change-password' },
];

/** Barra lateral (carbón y dorado, como la del sistema de gestión) y contenido del portal. */
export const PatientPortalLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { patient, logout } = usePatientAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  const initials = `${patient?.firstName?.[0] ?? ''}${patient?.lastName?.[0] ?? ''}`.toUpperCase() || '?';

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const handleLogout = async () => {
    await logout();
    navigate('/patient/login');
  };

  return (
    <div className="portal">
      <header className="portal-topbar">
        <button
          type="button"
          className="portal-topbar__menu"
          onClick={() => setMenuOpen(true)}
          aria-label="Abrir menú"
          aria-expanded={menuOpen}
          aria-controls="portal-sidebar"
        >
          <Menu size={22} aria-hidden />
        </button>
        <span className="portal-brand portal-brand--compact">
          <img src="/logo-mark-64.png" alt="" width={26} height={26} />
          DermicaPro
        </span>
        <span className="portal-avatar portal-avatar--sm" aria-hidden>{initials}</span>
      </header>

      <div className={`portal-overlay${menuOpen ? ' is-visible' : ''}`} onClick={() => setMenuOpen(false)} aria-hidden />

      <aside id="portal-sidebar" className={`portal-sidebar${menuOpen ? ' is-open' : ''}`}>
        <div className="portal-sidebar__header">
          <span className="portal-brand">
            <img src="/logo-mark-64.png" alt="" width={32} height={32} />
            <span>
              <span className="portal-brand__name">DermicaPro</span>
              <span className="portal-brand__tag">Portal del paciente</span>
            </span>
          </span>
          <button type="button" className="portal-sidebar__close" onClick={() => setMenuOpen(false)} aria-label="Cerrar menú">
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="portal-user">
          <span className="portal-avatar" aria-hidden>{initials}</span>
          <span className="portal-user__text">
            <span className="portal-user__name">{patient?.firstName} {patient?.lastName}</span>
            <span className="portal-user__dni">DNI {patient?.dni}</span>
          </span>
        </div>

        <nav className="portal-nav" aria-label="Portal del paciente">
          {NAV_ITEMS.map(({ label, icon: Icon, to }) => to ? (
            <NavLink
              key={label}
              to={to}
              onClick={() => setMenuOpen(false)}
              className={({ isActive }) => `portal-nav__item${isActive ? ' is-active' : ''}`}
            >
              <Icon size={18} aria-hidden />
              {label}
            </NavLink>
          ) : (
            <span key={label} className="portal-nav__item is-disabled" aria-disabled="true">
              <Icon size={18} aria-hidden />
              {label}
              <span className="portal-nav__soon">Pronto</span>
            </span>
          ))}
        </nav>

        <button type="button" className="portal-logout" onClick={handleLogout}>
          <LogOut size={18} aria-hidden />
          Cerrar sesión
        </button>
      </aside>

      <main className="portal-main">{children}</main>
    </div>
  );
};
