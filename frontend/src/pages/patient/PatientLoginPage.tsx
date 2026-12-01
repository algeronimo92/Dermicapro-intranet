import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, IdCard, Info, Lock } from 'lucide-react';
import { usePatientAuth } from '../../contexts/PatientAuthContext';
import { apiErrorMessage } from '../../utils/apiError';
import { AuthLayout } from '../../components/AuthLayout';
import '../../styles/patient-portal.css';

const PatientLoginPage: React.FC = () => {
  const { login, isAuthenticated, isLoading } = usePatientAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Redirigir si ya está autenticado
  if (isAuthenticated) {
    return <Navigate to="/patient/dashboard" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsSubmitting(true);

    try {
      await login(email, password);
      navigate('/patient/dashboard');
    } catch (err) {
      setError(apiErrorMessage(err, 'Error al iniciar sesión'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout
      tag="Portal del paciente"
      tagline="Tu espacio personal en DermicaPro. Muy pronto también tus citas, tratamientos y pagos."
      features={[]}
    >
      {isLoading ? (
        <div className="portal-login-loading" role="status">Cargando...</div>
      ) : (
        <>
          <div className="login-form-header">
            <h1 className="login-welcome">Portal del paciente</h1>
            <p className="login-subtitle">Ingresa con los datos que te dio la clínica</p>
          </div>

          <form onSubmit={handleSubmit} className="login-form">
            <div className="login-form-group">
              <label htmlFor="portal-user" className="login-form-label">Usuario (DNI)</label>
              <div className="login-input-wrapper">
                <IdCard className="login-input-icon" size={16} aria-hidden />
                <input
                  id="portal-user"
                  type="text"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  className="login-form-input login-input-with-icon"
                  placeholder="Ingresa tu DNI"
                  autoComplete="username"
                />
              </div>
            </div>

            <div className="login-form-group">
              <label htmlFor="portal-password" className="login-form-label">Contraseña</label>
              <div className="login-input-wrapper">
                <Lock className="login-input-icon" size={16} aria-hidden />
                <input
                  id="portal-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="login-form-input login-input-with-icon login-input-with-toggle"
                  placeholder="••••••••"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="login-password-toggle"
                  onClick={() => setShowPassword(!showPassword)}
                  onMouseDown={(e) => e.preventDefault()}
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {error && (
              <div className="login-error" role="alert">
                <span className="login-error-icon">⚠</span>
                {error}
              </div>
            )}

            <button type="submit" className="login-submit-btn" disabled={isSubmitting}>
              {isSubmitting ? <><span className="login-spinner" />Ingresando...</> : 'Ingresar'}
            </button>
          </form>

          <div className="portal-login-note">
            <Info size={16} aria-hidden />
            <p>
              Tu usuario y contraseña inicial es tu número de DNI. Si no tienes acceso o
              olvidaste tu contraseña, comunícate con la clínica.
            </p>
          </div>

          <Link to="/login" className="portal-login-staff">Acceso para el personal</Link>
        </>
      )}
    </AuthLayout>
  );
};

export default PatientLoginPage;
