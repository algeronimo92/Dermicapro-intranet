import React from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, FileText, Hourglass, IdCard, KeyRound, Mail, Phone, Sparkles, Wallet, LucideIcon } from 'lucide-react';
import { usePatientAuth } from '../../contexts/PatientAuthContext';
import { PatientPortalLayout } from '../../components/patient/PatientPortalLayout';

/** Lo que el portal mostrará más adelante: hoy todavía no consulta esos datos. */
const COMING_SOON: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: CalendarDays, title: 'Mis citas', text: 'Fecha, hora y tratamiento de tus próximas visitas.' },
  { icon: Sparkles, title: 'Mis tratamientos', text: 'Las sesiones que llevas y las que te quedan.' },
  { icon: FileText, title: 'Historial médico', text: 'Tus registros y fotos de antes y después.' },
  { icon: Wallet, title: 'Mis pagos', text: 'Lo que pagaste, lo pendiente y tu saldo a favor.' },
];

const PatientDashboardPage: React.FC = () => {
  const { patient } = usePatientAuth();

  return (
    <PatientPortalLayout>
      <header className="portal-page-header">
        <h1 className="portal-title">Hola, {patient?.firstName}</h1>
        <p className="portal-subtitle">Este es tu espacio personal en DermicaPro.</p>
      </header>

      {/* Todavía no hay datos del paciente en el portal: no se muestran cifras inventadas */}
      <section className="portal-notice" role="status">
        <span className="portal-notice__icon" aria-hidden><Hourglass size={20} /></span>
        <div>
          <h2 className="portal-notice__title">Estamos preparando tu información</h2>
          <p className="portal-notice__text">
            Muy pronto verás aquí tu próxima cita, las sesiones que te quedan y tus pagos.
            Mientras tanto, para cualquier consulta comunícate con la clínica.
          </p>
        </div>
      </section>

      <div className="portal-grid">
        <section className="portal-card" aria-labelledby="portal-soon-title">
          <h2 id="portal-soon-title" className="portal-card__title">Muy pronto en tu portal</h2>
          <ul className="portal-soon">
            {COMING_SOON.map(({ icon: Icon, title, text }) => (
              <li key={title} className="portal-soon__item">
                <span className="portal-soon__icon" aria-hidden><Icon size={18} /></span>
                <span className="portal-soon__body">
                  <span className="portal-soon__title">{title}</span>
                  <span className="portal-soon__text">{text}</span>
                </span>
                <span className="portal-pill">Próximamente</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="portal-card" aria-labelledby="portal-profile-title">
          <h2 id="portal-profile-title" className="portal-card__title">Mis datos</h2>
          <dl className="portal-profile">
            <div className="portal-profile__row">
              <dt><IdCard size={16} aria-hidden /> DNI</dt>
              <dd>{patient?.dni}</dd>
            </div>
            <div className="portal-profile__row">
              <dt><Mail size={16} aria-hidden /> Correo</dt>
              <dd>{patient?.email || 'No registrado'}</dd>
            </div>
            <div className="portal-profile__row">
              <dt><Phone size={16} aria-hidden /> Teléfono</dt>
              <dd>{patient?.phone || 'No registrado'}</dd>
            </div>
          </dl>
          <p className="portal-hint">¿Algún dato está mal? Avísale a la clínica para corregirlo.</p>
          <Link to="/patient/change-password" className="btn btn-secondary btn-md portal-card__action">
            <KeyRound size={16} aria-hidden /> Cambiar contraseña
          </Link>
        </section>
      </div>
    </PatientPortalLayout>
  );
};

export default PatientDashboardPage;
