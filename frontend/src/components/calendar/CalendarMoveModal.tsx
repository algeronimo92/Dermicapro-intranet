import React, { useId, useState } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Appointment } from '../../types';
import { Modal } from '../Modal';
import { Button } from '../Button';
import { AppointmentActionAlert } from '../AppointmentActionSummary';
import { appointmentsService } from '../../services/appointments.service';
import { appointmentActionError, type AppointmentActionError } from '../../utils/appointmentActionErrors';
import {
  appointmentDuration,
  appointmentStart,
  overlappingAppointments,
  patientName,
  treatmentSummary,
} from '../../utils/calendarAppointments';
import { clockRange, countText, minutesText, shortDate } from '../../utils/calendarTexts';
import type { ScheduleChange } from './TimeGrid';
import '../../styles/appointment-action-modal.css';

/** Lo que hace falta para deshacer un cambio recién guardado. */
export interface AppliedChange {
  appointmentId: string;
  patientName: string;
  previousDate: string;
  previousDuration: number;
  newDate: string;
  status: Appointment['status'];
}

interface Props {
  change: ScheduleChange;
  /** Las citas que hay en pantalla: para avisar si el nuevo horario ya está ocupado. */
  appointments: Appointment[];
  onClose: () => void;
  onSaved: (applied: AppliedChange) => void;
  /** La cita ya no está como se veía: cerrar y volver a cargar la agenda. */
  onStale: () => void;
}

/**
 * Confirmar un cambio de hora o de duración hecho arrastrando en la agenda.
 * Antes se guardaba al soltar: un arrastre sin querer movía la cita, sin motivo
 * y aunque otra persona la acabara de cambiar.
 */
export const CalendarMoveModal: React.FC<Props> = ({ change, appointments, onClose, onSaved, onStale }) => {
  const { appointment, start, durationMinutes } = change;
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AppointmentActionError | null>(null);
  const describedBy = useId();

  const previousStart = appointmentStart(appointment);
  const previousDuration = appointmentDuration(appointment);
  const dateChanges = previousStart.getTime() !== start.getTime();
  const durationChanges = previousDuration !== durationMinutes;
  const busy = overlappingAppointments(appointments, start, durationMinutes, appointment.id);

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      await appointmentsService.updateAppointment(appointment.id, {
        ...(dateChanges ? { scheduledDate: start.toISOString() } : {}),
        ...(durationChanges ? { durationMinutes } : {}),
        ...(reason.trim() ? { changeReason: reason.trim() } : {}),
        expectedStatus: appointment.status,
        expectedScheduledDate: appointment.scheduledDate,
      });
      onSaved({
        appointmentId: appointment.id,
        patientName: patientName(appointment),
        previousDate: appointment.scheduledDate,
        previousDuration,
        newDate: start.toISOString(),
        status: appointment.status,
      });
    } catch (err) {
      setError(appointmentActionError(err, 'No se pudo guardar el cambio. Vuelve a intentar.'));
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={true}
      title={dateChanges ? 'Mover cita' : 'Cambiar duración'}
      onClose={saving ? () => undefined : onClose}
      size="medium"
      describedBy={describedBy}
      dismissible={!saving && reason.trim() === ''}
    >
      <div className="aptact">
        <div id={describedBy} className="aptact-intro">
          <div className="aptact-summary">
            <strong className="aptact-summary__patient">{patientName(appointment)}</strong>
            <span className="aptact-summary__treatment">{treatmentSummary(appointment)}</span>
          </div>
          <div className="cal-move">
            <div className="cal-move__side">
              <span className="cal-move__label">Ahora</span>
              <strong>{shortDate(previousStart)}</strong>
              <span>{clockRange(previousStart, previousDuration)}</span>
              <span className="cal-move__duration">{minutesText(previousDuration)}</span>
            </div>
            <ArrowRight size={20} aria-hidden="true" className="cal-move__arrow" />
            <div className="cal-move__side cal-move__side--new">
              <span className="cal-move__label">Quedará</span>
              <strong>{shortDate(start)}</strong>
              <span>{clockRange(start, durationMinutes)}</span>
              <span className="cal-move__duration">{minutesText(durationMinutes)}</span>
            </div>
          </div>
        </div>

        {busy.length > 0 && (
          <p className="aptact-warning">
            <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
            <span>
              En ese horario ya hay {countText(busy.length, 'otra cita', 'otras citas')}:{' '}
              {busy.slice(0, 3).map(patientName).join(', ')}
              {busy.length > 3 ? ` y ${busy.length - 3} más` : ''}. El sistema no lo impide: revisa que haya cabina y personal.
            </span>
          </p>
        )}

        {dateChanges && (
          <ul className="aptact-text">
            <li>No se le avisa al paciente: avísale tú.</li>
          </ul>
        )}

        <div className="aptact-field">
          <label htmlFor="calendar-move-reason" className="aptact-label">
            Motivo <span className="aptact-label__hint">(opcional; queda en el historial de la cita)</span>
          </label>
          <input
            id="calendar-move-reason"
            type="text"
            className="aptact-input"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={200}
            disabled={saving}
          />
        </div>

        <AppointmentActionAlert error={error} onRefresh={onStale} />

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Dejar como estaba
          </Button>
          <Button variant="primary" onClick={submit} disabled={saving}>
            {saving ? 'Guardando…' : dateChanges ? 'Mover cita' : 'Guardar duración'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
