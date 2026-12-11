import React from 'react';
import { Check } from 'lucide-react';

const STAFF_FEATURES = [
  'Historial clínico y seguimiento de pacientes',
  'Agenda y gestión de citas en tiempo real',
  'Órdenes de pago y comisiones automáticas',
  'Analíticas y reportes ejecutivos',
];

interface AuthLayoutProps {
  children: React.ReactNode;
  /** Texto bajo el logo. Por defecto, el del sistema de gestión. */
  tagline?: string;
  /** Lista con check bajo el texto. Por defecto, la del sistema de gestión; [] para ninguna. */
  features?: string[];
  /** Etiqueta bajo el nombre (por defecto «Skincare Clinic»). */
  tag?: string;
}

/**
 * Panel de marca a la izquierda y formulario a la derecha: login y recuperar
 * contraseña del personal, y login del portal del paciente.
 */
export function AuthLayout({
  children,
  tagline = 'Gestión integral para tu clínica de estética y dermatología',
  features = STAFF_FEATURES,
  tag = 'Skincare Clinic',
}: AuthLayoutProps) {
  return (
    <div className="login-page">
      {/* ── Panel de marca (izquierda) ── */}
      <div className="login-brand-panel">
        <img src="/logo-mark-256.png" alt="" className="login-brand-watermark" aria-hidden="true" />

        <div className="login-brand-content">
          <div className="login-brand-logo">
            <img src="/logo-mark-256.png" alt="" className="login-brand-mark" />
            <span className="login-brand-text">
              <span className="login-brand-name">DermicaPro</span>
              <span className="login-brand-tag">{tag}</span>
            </span>
          </div>
          <p className="login-brand-tagline">{tagline}</p>
          {features.length > 0 && (
            <ul className="login-brand-features">
              {features.map(feature => (
                <li key={feature}>
                  <span className="login-feature-icon" aria-hidden="true"><Check size={16} strokeWidth={2.5} /></span>
                  {feature}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="login-brand-footer">
          <span>DermicaPro</span>
          <span>Trujillo, Perú</span>
        </div>
      </div>

      {/* ── Panel derecho ── */}
      <div className="login-form-panel">
        <div className="login-form-container">
          <div className="login-mobile-logo">
            <img src="/logo-mark-64.png" alt="" width={28} height={28} />
            <span>DermicaPro</span>
          </div>

          {children}
        </div>
      </div>
    </div>
  );
}
