import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import { DateTimePicker } from './DateTimePicker';
import {
  AppointmentActionAlert,
  AppointmentActionSummary,
  type AppointmentActionTarget,
} from './AppointmentActionSummary';
import { appointmentsService, type RescheduleAppointmentResult } from '../services/appointments.service';
import { appointmentActionError, type AppointmentActionError } from '../utils/appointmentActionErrors';
import { isDateTimeInPast, localToUTC, parseLocalDateTime } from '../utils/dateUtils';
import { money, sessionsRef, shortDay, shortDayTime } from '../utils/debtTexts';

interface Props {
  target: AppointmentActionTarget;
  onClose: () => void;
  onRescheduled: (result: RescheduleAppointmentResult) => void;
  /** La cita ya no está como se veía: cerrar y volver a cargar. */
  onStale: () => void;
}

/**
 * Dar una nueva fecha a una cita. Si la cita sigue reservada, se mueve; si el
 * paciente no asistió, el servidor crea una cita nueva sólo para las sesiones
 * que siguen sin fecha y el «No asistió» sigue contado.
 */
export const AppointmentRescheduleModal: React.FC<Props> = ({ target, onClose, onRescheduled, onStale }) => {
  // 'YYYY-MM-DDTHH:mm' en hora local; vacío mientras falte la fecha o la hora.
  const [newDate, setNewDate] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AppointmentActionError | null>(null);
  // El calendario no deja elegir días anteriores a hoy; la hora se revisa aparte.
  const [today] = useState(() => new Date());
  const describedBy = useId();
  const pickerRef = useRef<HTMLDivElement>(null);

  // Al abrir, el foco va a la fecha: es lo único que hay que elegir.
  useEffect(() => {
    pickerRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);

  const inPast = newDate !== '' && isDateTimeInPast(parseLocalDateTime(newDate));
  const missed = target.status === 'no_show';
  const ready = newDate !== '' && !inPast;

  const submit = async () => {
    try {
      setSaving(true);
      setError(null);
      const result = await appointmentsService.reschedule(target.appointmentId, {
        scheduledDate: localToUTC(newDate),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        expectedStatus: target.status,
        expectedScheduledDate: target.date,
      });
      onRescheduled(result);
    } catch (err) {
      setError(appointmentActionError(err, 'No se pudo reagendar la cita. Vuelve a intentar.'));
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={true}
      title="Reagendar cita"
      onClose={saving ? () => undefined : onClose}
      size="medium"
      describedBy={describedBy}
      dismissible={!saving && newDate === '' && reason.trim() === ''}
    >
      <div className="aptact">
        <div id={describedBy} className="aptact-intro">
          <AppointmentActionSummary target={target} />
          <p className="aptact-lead">
            {missed
              ? `Se crea una cita nueva ${sessionsRef(target.treatments)}. El «No asistió» del ${shortDay(target.date)} sigue contando.`
              : 'Esta misma cita pasa a la nueva fecha.'}
          </p>
        </div>

        <ul className="aptact-text">
          <li>
            El sistema no revisa si el horario está libre: mira la agenda antes.{' '}
            <Link to="/appointments" target="_blank" rel="noopener noreferrer">Ver agenda</Link>
          </li>
          <li>No se le avisa al paciente: avísale tú.</li>
        </ul>

        {target.attendedUnpaid > 0 && (
          <p className="aptact-warning">
            <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
            <span>
              Tiene {money(target.attendedUnpaid)} en sesiones hechas sin pagar: acuerda el pago antes de darle fecha.
            </span>
          </p>
        )}

        <div ref={pickerRef}>
          <DateTimePicker
            label="Nueva fecha y hora"
            value={newDate}
            onChange={setNewDate}
            minDate={today}
            timeSlotInterval={30}
            disabled={saving}
            error={inPast ? 'Esa fecha y hora ya pasaron. Elige una posterior.' : undefined}
          />
        </div>

        <div className="aptact-field">
          <label htmlFor="appointment-reschedule-reason" className="aptact-label">
            Motivo <span className="aptact-label__hint">(opcional)</span>
          </label>
          <input
            id="appointment-reschedule-reason"
            type="text"
            className="aptact-input"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={200}
            disabled={saving}
          />
        </div>

        <AppointmentActionAlert error={error} onRefresh={onStale} />

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
          <Button
            variant="primary"
            onClick={submit}
            disabled={saving || !ready}
            title={ready ? undefined : 'Elige primero la nueva fecha y la hora'}
          >
            {saving ? 'Guardando…' : ready ? `Reagendar para el ${shortDayTime(parseLocalDateTime(newDate))}` : 'Reagendar'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
