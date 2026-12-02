import React, { useEffect, useId, useMemo, useState } from 'react';
import { Info } from 'lucide-react';
import { Modal } from '../Modal';
import { Button } from '../Button';
import { Select } from '../Select';
import { useAuth } from '../../contexts/AuthContext';
import commissionsService, { Commission } from '../../services/commissions.service';
import { usersService, StaffUser } from '../../services/users.service';
import type { AppointmentInterest } from '../../types';
import { Role } from '../../types';
import { apiErrorMessage } from '../../utils/apiError';
import {
  cameForDone,
  doneTreatments,
  SessionLike,
  summarizeVisit,
  treatmentName,
} from '../../utils/appointmentInterest';
import {
  defaultTreatmentId,
  MANUAL_NOTE_MAX,
  noteError,
  parseCommissionAmount,
} from '../../utils/commissionRules';
import { formatDateTime } from '../../utils/dateUtils';
import { formatSoles } from '../../utils/money';
import '../../styles/manual-commission.css';

/** Lo que el formulario necesita de la cita (el detalle de la cita lo trae todo). */
export interface ManualCommissionAppointment {
  id: string;
  scheduledDate: string;
  patient?: { firstName: string; lastName: string } | null;
  interests?: AppointmentInterest[];
  appointmentServices?: SessionLike[];
}

interface Props {
  appointment: ManualCommissionAppointment;
  /** Tratamiento desde el que se abrió (botón «Registrar comisión» de la cita). */
  initialServiceInstanceId?: string;
  /** Tratamientos que ya tienen una comisión de cabina: id → cómo está (p. ej. «pendiente»). */
  taken?: ReadonlyMap<string, string>;
  onClose: () => void;
  onCreated: (commission: Commission) => void;
}

interface Errors {
  treatment?: string;
  person?: string;
  amount?: string;
  notes?: string;
}

/**
 * Registrar a mano la comisión de una venta hecha en cabina, sobre una cita ya
 * atendida. El servidor vuelve a comprobar todo (cita atendida, tratamiento de
 * la cita, monto, una sola por tratamiento); aquí se avisa antes de enviar.
 */
export const ManualCommissionModal: React.FC<Props> = ({
  appointment, initialServiceInstanceId, taken, onClose, onCreated,
}) => {
  const { user } = useAuth();
  const roleName = typeof user?.role === 'string' ? user.role : user?.role?.name;
  const isAdmin = roleName === Role.admin;
  const ids = useId();
  const fieldId = (name: string) => `${ids}-${name}`;

  const treatments = useMemo(() => doneTreatments(appointment.appointmentServices), [appointment.appointmentServices]);
  const visit = useMemo(
    () => cameForDone(summarizeVisit(appointment.interests, treatments)),
    [appointment.interests, treatments],
  );
  const takenIds = useMemo(() => new Set(taken?.keys() ?? []), [taken]);

  const [treatmentId, setTreatmentId] = useState<string | null>(() => (
    initialServiceInstanceId && !takenIds.has(initialServiceInstanceId)
      ? initialServiceInstanceId
      : defaultTreatmentId(treatments, takenIds)
  ));
  const [personId, setPersonId] = useState('');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const [staff, setStaff] = useState<StaffUser[] | null>(null);
  const [staffError, setStaffError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    usersService.getStaff()
      .then((list) => { if (active) setStaff(list); })
      .catch((err) => {
        if (active) setStaffError(apiErrorMessage(err, 'No se pudo cargar la lista del personal. Cierre y vuelva a abrir el formulario.'));
      });
    return () => { active = false; };
  }, [isAdmin]);

  const selected = treatments.find((treatment) => treatment.serviceInstanceId === treatmentId) ?? null;
  const maxPrice = selected?.price ?? null;
  const allTaken = treatments.length > 0 && treatments.every((treatment) => takenIds.has(treatment.serviceInstanceId));
  const dirty = amount.trim() !== '' || notes.trim() !== '';

  const validate = (): { errors: Errors; amountValue: number | null } => {
    const next: Errors = {};
    if (!selected) next.treatment = 'Elija el tratamiento que se comisiona';
    if (isAdmin && !personId) next.person = 'Elija a quién se le paga la comisión';
    const parsed = parseCommissionAmount(amount, maxPrice);
    if (!parsed.ok) next.amount = parsed.error;
    const note = noteError(notes);
    if (note) next.notes = note;
    return { errors: next, amountValue: parsed.ok ? parsed.value : null };
  };

  const focusFirstError = (found: Errors) => {
    const order: Array<keyof Errors> = ['treatment', 'person', 'amount', 'notes'];
    const first = order.find((name) => found[name]);
    if (!first) return;
    const target = first === 'treatment'
      ? document.querySelector<HTMLElement>(`input[name="${fieldId('treatment')}"]:not(:disabled)`)
      : document.getElementById(fieldId(first));
    target?.focus();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const result = validate();
    setErrors(result.errors);
    if (Object.keys(result.errors).length > 0 || !selected || result.amountValue === null) {
      focusFirstError(result.errors);
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      const created = await commissionsService.createManualCommission({
        appointmentId: appointment.id,
        serviceInstanceId: selected.serviceInstanceId,
        ...(isAdmin ? { salesPersonId: personId } : {}),
        commissionAmount: result.amountValue,
        notes: notes.trim(),
      });
      onCreated(created);
    } catch (err) {
      setServerError(apiErrorMessage(err, 'No se pudo registrar la comisión. Revise su conexión e inténtelo de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const patientName = appointment.patient
    ? `${appointment.patient.firstName} ${appointment.patient.lastName}`
    : 'Paciente';

  return (
    <Modal
      isOpen={true}
      title="Registrar comisión de cabina"
      onClose={saving ? () => undefined : onClose}
      dismissible={!dirty && !saving}
      describedBy={fieldId('intro')}
    >
      <form className="mcom" onSubmit={submit} noValidate>
        <dl className="mcom__facts">
          <dt>Paciente</dt>
          <dd>{patientName}</dd>
          <dt>Cita</dt>
          <dd>{formatDateTime(appointment.scheduledDate, {
            weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
          })}</dd>
          {visit.cameFor && (
            <>
              <dt>Vino por</dt>
              <dd>{visit.cameFor}</dd>
            </>
          )}
          <dt>Se hizo</dt>
          <dd>{visit.done ?? 'La cita no tiene tratamientos'}</dd>
        </dl>

        <p className="mcom__intro" id={fieldId('intro')}>
          <Info size={16} aria-hidden="true" />
          <span>
            La comisión nace <strong>pendiente</strong>: administración la revisa y la aprueba. Se libera cuando el
            paciente haya pagado al menos una parte del tratamiento.
          </span>
        </p>

        {treatments.length === 0 ? (
          <div className="alert alert-warning" role="alert">
            Esta cita no tiene tratamientos, así que no hay sobre qué registrar una comisión.
          </div>
        ) : allTaken ? (
          <div className="alert alert-info" role="status">
            {treatments.length === 1
              ? 'Este tratamiento ya tiene una comisión de cabina registrada.'
              : 'Todos los tratamientos de esta cita ya tienen una comisión de cabina registrada.'}
            {' '}Puede verla en Comisiones.
          </div>
        ) : (
          <>
            <fieldset
              className="mcom__field mcom__fieldset"
              aria-describedby={errors.treatment ? fieldId('treatment-error') : undefined}
            >
              <legend className="mcom__label">Tratamiento que se comisiona</legend>
              <div className="mcom__options">
                {treatments.map((treatment) => {
                  const takenStatus = taken?.get(treatment.serviceInstanceId);
                  const checked = treatmentId === treatment.serviceInstanceId;
                  return (
                    <label
                      key={treatment.serviceInstanceId}
                      className={`mcom__option${checked ? ' mcom__option--checked' : ''}${takenStatus ? ' mcom__option--disabled' : ''}`}
                    >
                      <input
                        type="radio"
                        name={fieldId('treatment')}
                        value={treatment.serviceInstanceId}
                        checked={checked}
                        disabled={!!takenStatus || saving}
                        onChange={() => {
                          setTreatmentId(treatment.serviceInstanceId);
                          setErrors((current) => ({ ...current, treatment: undefined, amount: undefined }));
                        }}
                      />
                      <span className="mcom__option-body">
                        <span className="mcom__option-name">{treatmentName(treatment)}</span>
                        <span className="mcom__option-meta">
                          {treatment.price !== null && <span>Precio: {formatSoles(treatment.price)}</span>}
                          {treatment.saleOrigin === 'upsell' && <span className="sale-origin-badge">Venta en cabina</span>}
                          {takenStatus && <span>Ya tiene una comisión de cabina ({takenStatus})</span>}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {errors.treatment && (
                <span className="error-message" id={fieldId('treatment-error')} role="alert">{errors.treatment}</span>
              )}
            </fieldset>

            <div className="mcom__field">
              {isAdmin ? (
                <>
                  <label className="mcom__label" htmlFor={fieldId('person')}>¿A quién se le paga?</label>
                  <Select
                    id={fieldId('person')}
                    value={personId}
                    onChange={(e) => {
                      setPersonId(e.target.value);
                      setErrors((current) => ({ ...current, person: undefined }));
                    }}
                    disabled={saving || staff === null}
                    placeholder={staff === null && !staffError ? 'Cargando personal…' : 'Elija a la persona'}
                    options={(staff ?? []).map((person) => ({
                      value: person.id,
                      label: person.role?.displayName
                        ? `${person.firstName} ${person.lastName} · ${person.role.displayName}`
                        : `${person.firstName} ${person.lastName}`,
                    }))}
                    error={errors.person}
                  />
                  {staffError && <span className="error-message" role="alert">{staffError}</span>}
                  <span className="mcom__hint">Quien hizo la venta en cabina.</span>
                </>
              ) : (
                <>
                  <span className="mcom__label">¿A quién se le paga?</span>
                  <p className="mcom__static">
                    A usted{user ? `, ${user.firstName} ${user.lastName}` : ''}.
                  </p>
                  <span className="mcom__hint">Si la venta la hizo otra persona, debe registrarla ella o administración.</span>
                </>
              )}
            </div>

            <div className="mcom__field">
              <label className="mcom__label" htmlFor={fieldId('amount')}>Monto de la comisión</label>
              <div className="mcom__amount">
                <span className="mcom__amount-prefix" aria-hidden="true">S/</span>
                <input
                  id={fieldId('amount')}
                  className={`input mcom__amount-input${errors.amount ? ' input-error' : ''}`}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={amount}
                  disabled={saving}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setErrors((current) => ({ ...current, amount: undefined }));
                  }}
                  aria-invalid={!!errors.amount}
                  aria-describedby={`${fieldId('amount-hint')}${errors.amount ? ` ${fieldId('amount-error')}` : ''}`}
                />
              </div>
              {errors.amount && (
                <span className="error-message" id={fieldId('amount-error')} role="alert">{errors.amount}</span>
              )}
              <span className="mcom__hint" id={fieldId('amount-hint')}>
                {maxPrice !== null
                  ? `En soles, mayor que 0 y hasta ${formatSoles(maxPrice)} (el precio del tratamiento).`
                  : 'En soles, mayor que 0 y no mayor que el precio del tratamiento.'}
              </span>
            </div>

            <div className="mcom__field">
              <label className="mcom__label" htmlFor={fieldId('notes')}>¿Qué se cambió o se vendió en cabina?</label>
              <textarea
                id={fieldId('notes')}
                className={`mcom__textarea${errors.notes ? ' input-error' : ''}`}
                rows={3}
                maxLength={MANUAL_NOTE_MAX}
                value={notes}
                disabled={saving}
                placeholder="Por ejemplo: vino por HIFU y en la evaluación se le recomendó y aceptó el bioestimulador."
                onChange={(e) => {
                  setNotes(e.target.value);
                  setErrors((current) => ({ ...current, notes: undefined }));
                }}
                aria-invalid={!!errors.notes}
                aria-describedby={`${fieldId('notes-hint')}${errors.notes ? ` ${fieldId('notes-error')}` : ''}`}
              />
              {errors.notes && (
                <span className="error-message" id={fieldId('notes-error')} role="alert">{errors.notes}</span>
              )}
              <span className="mcom__hint" id={fieldId('notes-hint')}>
                Administración lo lee para aprobarla. {notes.length}/{MANUAL_NOTE_MAX}
              </span>
            </div>
          </>
        )}

        {serverError && <div className="alert alert-error" role="alert">{serverError}</div>}

        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {treatments.length === 0 || allTaken ? 'Cerrar' : 'Cancelar'}
          </Button>
          {treatments.length > 0 && !allTaken && (
            <Button type="submit" variant="primary" isLoading={saving} disabled={saving}>
              Registrar comisión
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
};
