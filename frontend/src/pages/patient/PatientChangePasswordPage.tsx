import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, ChevronLeft, Circle } from 'lucide-react';
import { usePatientAuth } from '../../contexts/PatientAuthContext';
import { apiErrorMessage } from '../../utils/apiError';
import { PatientPortalLayout } from '../../components/patient/PatientPortalLayout';
import { Button } from '../../components/Button';

const PatientChangePasswordPage: React.FC = () => {
  const { changePassword } = usePatientAuth();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Validaciones de contraseña
  const hasMinLength = newPassword.length >= 8;
  const hasUppercase = /[A-Z]/.test(newPassword);
  const hasLowercase = /[a-z]/.test(newPassword);
  const hasNumber = /[0-9]/.test(newPassword);
  const passwordsMatch = newPassword === confirmNewPassword && newPassword !== '';

  const isValidPassword = hasMinLength && hasUppercase && hasLowercase && hasNumber && passwordsMatch;

  const requirements = [
    { ok: hasMinLength, text: 'Mínimo 8 caracteres' },
    { ok: hasUppercase, text: 'Al menos una mayúscula' },
    { ok: hasLowercase, text: 'Al menos una minúscula' },
    { ok: hasNumber, text: 'Al menos un número' },
    { ok: passwordsMatch, text: 'Las contraseñas coinciden' },
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!isValidPassword) {
      setError('La contraseña no cumple con los requisitos');
      return;
    }

    setIsSubmitting(true);

    try {
      await changePassword({
        currentPassword,
        newPassword,
        confirmNewPassword,
      });
      setSuccess('Contraseña actualizada correctamente');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');

      // Volver al inicio después de 2 segundos
      setTimeout(() => {
        navigate('/patient/dashboard');
      }, 2000);
    } catch (err) {
      setError(apiErrorMessage(err, 'Error al cambiar la contraseña'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <PatientPortalLayout>
      <Link to="/patient/dashboard" className="portal-back">
        <ChevronLeft size={16} aria-hidden /> Volver al inicio
      </Link>

      <header className="portal-page-header">
        <h1 className="portal-title">Cambiar contraseña</h1>
        <p className="portal-subtitle">Ingresa tu contraseña actual y define una nueva contraseña segura.</p>
      </header>

      <form onSubmit={handleSubmit} className="portal-card portal-form" noValidate>
        <div className="portal-field">
          <label htmlFor="portal-current-password" className="portal-label">Contraseña actual</label>
          <input
            id="portal-current-password"
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
            autoComplete="current-password"
            className="portal-input"
          />
        </div>

        <div className="portal-field">
          <label htmlFor="portal-new-password" className="portal-label">Nueva contraseña</label>
          <input
            id="portal-new-password"
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            autoComplete="new-password"
            aria-describedby="portal-password-rules"
            className="portal-input"
          />
        </div>

        <div className="portal-field">
          <label htmlFor="portal-confirm-password" className="portal-label">Confirmar nueva contraseña</label>
          <input
            id="portal-confirm-password"
            type="password"
            value={confirmNewPassword}
            onChange={(e) => setConfirmNewPassword(e.target.value)}
            required
            autoComplete="new-password"
            className="portal-input"
          />
        </div>

        <div className="portal-rules" id="portal-password-rules">
          <p className="portal-rules__title">La nueva contraseña debe tener:</p>
          <ul className="portal-rules__list">
            {requirements.map(({ ok, text }) => (
              <li key={text} className={ok ? 'is-ok' : undefined}>
                {ok ? <Check size={14} strokeWidth={3} aria-hidden /> : <Circle size={14} aria-hidden />}
                {text}
                <span className="sr-only">{ok ? ' (cumplido)' : ' (pendiente)'}</span>
              </li>
            ))}
          </ul>
        </div>

        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {success && <div className="alert alert-success" role="status">{success}</div>}

        <div className="portal-form__actions">
          <Button type="submit" variant="primary" disabled={isSubmitting || !isValidPassword}>
            {isSubmitting ? 'Cambiando...' : 'Cambiar contraseña'}
          </Button>
        </div>
      </form>
    </PatientPortalLayout>
  );
};

export default PatientChangePasswordPage;
