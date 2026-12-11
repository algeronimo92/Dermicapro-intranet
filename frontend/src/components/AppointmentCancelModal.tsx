import React, { useId, useState } from 'react';
import type { AdjustmentResult } from '../services/serviceInstances.service';
import { Modal } from './Modal';
import { Button } from './Button';
import {
  AppointmentActionAlert,
  AppointmentActionSummary,
  type AppointmentActionTarget,
} from './AppointmentActionSummary';
import { appointmentsService } from '../services/appointments.service';
import { PackagesWithoutAppointmentPrompt } from './PackagesWithoutAppointmentPrompt';
import { AppointmentStatus, type PackageWithoutAppointment } from '../types';
import { appointmentActionError, type AppointmentActionError } from '../utils/appointmentActionErrors';
import { money } from '../utils/debtTexts';

interface Props {
  target: AppointmentActionTarget;
  onClose: () => void;
  /** `stopped`: los tratamientos que además se cancelaron desde la pregunta. */
  onCancelled: (stopped?: AdjustmentResult[]) => void;
  /** La cita ya no está como se veía: cerrar y volver a cargar. */
  onStale: () => void;
  /** El paciente simplemente no vino: pasar a «Registrar que no asistió». Sólo se ofrece en una cita pasada. */
  onMarkNoShowInstead?: () => void;
}

/**
 * Cancelar una cita, con su motivo. Cancelar nunca cambia cuánto debe el
 * paciente: el tratamiento sigue debiéndose a su precio (con orden de pago o
 * sin ella). Si la cancelación deja un tratamiento sin ninguna cita, antes de
 * avisar a la pantalla (`onCancelled`) se pregunta qué hacer con él.
 */
export const AppointmentCancelModal: React.FC<Props> = ({
  target,
  onClose,
  onCancelled,
  onStale,
  onMarkNoShowInstead,
}) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AppointmentActionError | null>(null);
  // La cita ya se canceló y dejó tratamientos sin ninguna cita: falta preguntar por ellos.
  const [leftWithoutAppointment, setLeftWithoutAppointment] = useState<PackageWithoutAppointment[] | null>(null);
  const describedBy = useId();
  const hasReason = reason.trim() !== '';

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      const cancelled = await appointmentsService.updateAppointment(target.appointmentId, {
        status: AppointmentStatus.cancelled,
        changeReason: reason.trim(),
        expectedStatus: target.status,
        expectedScheduledDate: target.date,
      });
      const left = cancelled.packagesWithoutAppointment ?? [];
      if (left.length > 0) {
        setLeftWithoutAppointment(left);
        return;
      }
      onCancelled();
    } catch (err) {
      setError(appointmentActionError(err, 'No se pudo cancelar la cita. Vuelve a intentar.'));
      setSaving(false);
    }
  };

  if (leftWithoutAppointment) {
    return <PackagesWithoutAppointmentPrompt packages={leftWithoutAppointment} onDone={onCancelled} />;
  }

  return (
    <Modal
      isOpen={true}
      title="Cancelar cita"
      onClose={saving ? () => undefined : onClose}
      size="small"
      describedBy={describedBy}
      dismissible={!saving && !hasReason}
    >
      <div className="aptact">
        <div id={describedBy} className="aptact-intro">
          <AppointmentActionSummary target={target} />
          <p className="aptact-lead">La cita sale de la agenda y no se puede recuperar tal como estaba.</p>
        </div>

        <ul className="aptact-text">
          <li>Su deuda no cambia: sigue debiendo {money(target.patientDebt)}.</li>
          <li>
            Si era la única cita de un tratamiento sin ningún pago, habrá que generar su orden de pago otra vez.
          </li>
          <li>Si pagó una reserva, queda como saldo a favor.</li>
          {target.isPast && (
            <li>
              Si simplemente no vino, usa «No asistió»: una cita cancelada no cuenta como «No asistió».
              {onMarkNoShowInstead && (
                <>
                  {' '}
                  <button type="button" className="aptact-link" onClick={onMarkNoShowInstead} disabled={saving}>
                    Registrar que no asistió en su lugar
                  </button>
                </>
              )}
            </li>
          )}
        </ul>

        <div className="aptact-field">
          <label htmlFor="appointment-cancel-reason" className="aptact-label">
            Por qué se cancela <span className="aptact-label__hint">(obligatorio)</span>
          </label>
          <textarea
            id="appointment-cancel-reason"
            className="aptact-input"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={2}
            disabled={saving}
          />
        </div>

        <AppointmentActionAlert error={error} onRefresh={onStale} />

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving} autoFocus>Volver</Button>
          <Button
            variant="danger"
            onClick={submit}
            disabled={saving || !hasReason}
            title={hasReason ? undefined : 'Escribe por qué se cancela'}
          >
            {saving ? 'Guardando…' : 'Sí, cancelar la cita'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
