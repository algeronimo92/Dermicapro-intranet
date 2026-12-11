import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal } from './Modal';
import { Button } from './Button';
import {
  AppointmentActionAlert,
  AppointmentActionSummary,
  type AppointmentActionTarget,
} from './AppointmentActionSummary';
import { appointmentsService } from '../services/appointments.service';
import { AppointmentStatus } from '../types';
import { appointmentActionError, type AppointmentActionError } from '../utils/appointmentActionErrors';
import { freedSessionsText } from '../utils/debtTexts';

interface Props {
  target: AppointmentActionTarget;
  onClose: () => void;
  onMarked: () => void;
  /** La cita ya no está como se veía: cerrar y volver a cargar. */
  onStale: () => void;
}

/** Registrar que el paciente no asistió a una cita que ya pasó y en la que nadie lo registró. */
export const AppointmentNoShowModal: React.FC<Props> = ({ target, onClose, onMarked, onStale }) => {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AppointmentActionError | null>(null);
  const describedBy = useId();

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      await appointmentsService.updateAppointment(target.appointmentId, {
        status: AppointmentStatus.no_show,
        expectedStatus: target.status,
        expectedScheduledDate: target.date,
      });
      onMarked();
    } catch (err) {
      setError(appointmentActionError(err, 'No se pudo guardar. Vuelve a intentar.'));
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={true}
      title="Registrar que no asistió"
      onClose={saving ? () => undefined : onClose}
      size="small"
      describedBy={describedBy}
    >
      <div className="aptact">
        <div id={describedBy} className="aptact-intro">
          <AppointmentActionSummary target={target} />
          <p className="aptact-lead">Quedará registrado que no vino a esta cita.</p>
        </div>

        <ul className="aptact-text">
          <li>{freedSessionsText(target.treatments)}</li>
          <li>Su deuda no cambia.</li>
          <li>
            ¿Sí asistió? No lo registres aquí: abre la cita y registra la atención.{' '}
            <Link to={`/appointments/${target.appointmentId}`} target="_blank" rel="noopener noreferrer">
              Abrir la cita
            </Link>
          </li>
        </ul>

        <AppointmentActionAlert error={error} onRefresh={onStale} />

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving} autoFocus>Volver</Button>
          <Button variant="primary" onClick={submit} disabled={saving}>
            {saving ? 'Guardando…' : 'Registrar que no asistió'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
