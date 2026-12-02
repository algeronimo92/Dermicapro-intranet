import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { appointmentWhen, type AppointmentTreatmentLine } from '../utils/debtTexts';
import type { AppointmentActionError } from '../utils/appointmentActionErrors';
import '../styles/appointment-action-modal.css';

/** La cita sobre la que se va a actuar desde otra pantalla (por ejemplo, Deudas). */
export interface AppointmentActionTarget {
  appointmentId: string;
  patientName: string;
  /** Fecha y hora de la cita (ISO). */
  date: string;
  status: 'reserved' | 'in_progress' | 'no_show';
  /** La cita ya pasó (es de un día anterior a hoy). */
  isPast: boolean;
  /** Los tratamientos de la cita que se conocen en esa pantalla. */
  treatments: AppointmentTreatmentLine[];
  /** Lo que el paciente ya recibió en sesiones y no ha pagado (0 si nada). */
  attendedUnpaid: number;
  /** Lo que el paciente debe hoy, tal como lo informó el servidor. */
  patientDebt: number;
}

/** Paciente, sesión y tratamiento, fecha y hora: lo mismo en los tres modales. */
export const AppointmentActionSummary: React.FC<{ target: AppointmentActionTarget; id?: string }> = ({ target, id }) => (
  <div className="aptact-summary" id={id}>
    <strong className="aptact-summary__patient">{target.patientName}</strong>
    {target.treatments.map((line) => (
      <span key={`${line.serviceInstanceId}-${line.sessionNumber}`} className="aptact-summary__treatment">
        {line.sessionNumber ? `Sesión ${line.sessionNumber} de ` : ''}
        {[line.serviceName, line.packageLabel].filter(Boolean).join(' · ')}
      </span>
    ))}
    <span className="aptact-summary__date">{appointmentWhen(target.date)}</span>
  </div>
);

/** El error de una acción, sobre los botones. No cierra el modal ni borra lo escrito. */
export const AppointmentActionAlert: React.FC<{
  error: AppointmentActionError | null;
  /** Cerrar el modal y volver a cargar la pantalla de la que se vino. */
  onRefresh: () => void;
}> = ({ error, onRefresh }) => {
  if (!error) return null;
  return (
    <div className="aptact-error" role="alert">
      <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
      <span>{error.text}</span>
      {error.stale && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRefresh}>Cerrar y actualizar</button>
      )}
    </div>
  );
};
