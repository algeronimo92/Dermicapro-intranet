import React, { useEffect, useId, useState } from 'react';
import { Modal } from '../Modal';
import { Button } from '../Button';
import { ManualCommissionModal } from './ManualCommissionModal';
import { appointmentsService } from '../../services/appointments.service';
import commissionsService, { Commission } from '../../services/commissions.service';
import { patientsService } from '../../services/patients.service';
import { Appointment, AppointmentStatus, Patient } from '../../types';
import { apiErrorMessage } from '../../utils/apiError';
import { doneTreatments, joinNames } from '../../utils/appointmentInterest';
import { takenStatusByTreatment } from '../../utils/commissionRules';
import { formatDateTime } from '../../utils/dateUtils';
import '../../styles/manual-commission.css';

interface Props {
  onClose: () => void;
  onCreated: (commission: Commission) => void;
}

const SEARCH_MIN = 2;
const SEARCH_DELAY_MS = 300;

const appointmentDate = (iso: string): string => formatDateTime(iso, {
  weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

/**
 * «Agregar comisión» desde la pantalla Comisiones. Paso 1: buscar al paciente
 * y elegir una de sus citas atendidas. Paso 2: el mismo formulario que se abre
 * desde la cita.
 */
export const AddCommissionModal: React.FC<Props> = ({ onClose, onCreated }) => {
  const searchId = useId();
  const [search, setSearch] = useState('');
  const [patients, setPatients] = useState<Patient[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [patient, setPatient] = useState<Patient | null>(null);
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [appointmentsError, setAppointmentsError] = useState<string | null>(null);

  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ appointment: Appointment; taken: Map<string, string> } | null>(null);

  const term = search.trim();

  useEffect(() => {
    if (patient || term.length < SEARCH_MIN) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError(null);
      patientsService.getPatients({ search: term, limit: 8 })
        .then((response) => { if (active) setPatients(response.data); })
        .catch((err) => {
          if (active) setSearchError(apiErrorMessage(err, 'No se pudo buscar al paciente. Revise su conexión e inténtelo de nuevo.'));
        })
        .finally(() => { if (active) setSearching(false); });
    }, SEARCH_DELAY_MS);
    return () => { active = false; window.clearTimeout(timer); };
  }, [term, patient]);

  useEffect(() => {
    if (!patient) return;
    let active = true;
    appointmentsService.getAppointments({ patientId: patient.id, status: AppointmentStatus.attended, limit: 30 })
      .then((response) => { if (active) setAppointments(response.data); })
      .catch((err) => {
        if (active) setAppointmentsError(apiErrorMessage(err, 'No se pudieron cargar las citas del paciente. Inténtelo de nuevo.'));
      });
    return () => { active = false; };
  }, [patient]);

  const choosePatient = (next: Patient | null) => {
    setPatient(next);
    setAppointments(null);
    setAppointmentsError(null);
    setOpenError(null);
  };

  /** El formulario necesita el detalle de la cita (trae «vino por») y saber qué tratamientos ya tienen comisión. */
  const openAppointment = async (id: string) => {
    setOpeningId(id);
    setOpenError(null);
    try {
      const [appointment, manual] = await Promise.all([
        appointmentsService.getAppointment(id),
        commissionsService.getAllCommissions({ appointmentId: id, origin: 'manual', limit: 50 }),
      ]);
      setChosen({ appointment, taken: takenStatusByTreatment(manual.data ?? []) });
    } catch (err) {
      setOpenError(apiErrorMessage(err, 'No se pudo abrir la cita. Inténtelo de nuevo.'));
    } finally {
      setOpeningId(null);
    }
  };

  if (chosen) {
    return (
      <ManualCommissionModal
        appointment={chosen.appointment}
        taken={chosen.taken}
        onClose={onClose}
        onCreated={onCreated}
      />
    );
  }

  return (
    <Modal isOpen={true} title="Agregar comisión de cabina" onClose={onClose}>
      <div className="mcom">
        <p className="mcom__empty">
          Para una venta hecha en cabina: busque al paciente y elija la cita atendida en la que se hizo.
        </p>

        {!patient ? (
          <div className="mcom__field">
            <label className="mcom__label" htmlFor={searchId}>Paciente</label>
            <input
              id={searchId}
              className="input mcom__search-input"
              type="search"
              autoComplete="off"
              placeholder="Nombre, apellido o DNI"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div aria-live="polite">
              {searchError && <div className="alert alert-error" role="alert">{searchError}</div>}
              {!searchError && term.length < SEARCH_MIN && (
                <span className="mcom__hint">Escriba al menos {SEARCH_MIN} letras o números.</span>
              )}
              {!searchError && term.length >= SEARCH_MIN && searching && !patients && (
                <span className="mcom__hint">Buscando…</span>
              )}
              {!searchError && term.length >= SEARCH_MIN && patients && patients.length === 0 && !searching && (
                <p className="mcom__empty">Ningún paciente coincide con «{term}». Revise el nombre o pruebe con el DNI.</p>
              )}
            </div>
            {term.length >= SEARCH_MIN && patients && patients.length > 0 && (
              <ul className="mcom__results" aria-label="Pacientes encontrados">
                {patients.map((found) => (
                  <li key={found.id}>
                    <button type="button" className="mcom__result" onClick={() => choosePatient(found)}>
                      <span className="mcom__result-title">{found.firstName} {found.lastName}</span>
                      <span className="mcom__result-sub">DNI {found.dni}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <>
            <div className="mcom__chosen">
              <span>Paciente: <strong>{patient.firstName} {patient.lastName}</strong> · DNI {patient.dni}</span>
              <button type="button" className="mcom__link" onClick={() => choosePatient(null)}>Cambiar paciente</button>
            </div>

            <div className="mcom__field">
              <span className="mcom__label" id={`${searchId}-appointments`}>Cita atendida</span>
              {appointmentsError && <div className="alert alert-error" role="alert">{appointmentsError}</div>}
              {!appointments && !appointmentsError && <span className="mcom__hint" role="status">Cargando citas…</span>}
              {appointments && appointments.length === 0 && (
                <p className="mcom__empty">
                  Este paciente todavía no tiene citas atendidas. La comisión se registra cuando la cita ya fue
                  atendida.
                </p>
              )}
              {appointments && appointments.length > 0 && (
                <ul className="mcom__results" aria-labelledby={`${searchId}-appointments`}>
                  {appointments.map((appointment) => {
                    const names = joinNames(
                      doneTreatments((appointment.appointmentServices ?? []).filter((session) => !session.deletedAt))
                        .map((treatment) => treatment.service.name),
                    );
                    return (
                      <li key={appointment.id}>
                        <button
                          type="button"
                          className="mcom__result"
                          disabled={openingId !== null}
                          onClick={() => openAppointment(appointment.id)}
                        >
                          <span className="mcom__result-title">{appointmentDate(appointment.scheduledDate)}</span>
                          <span className="mcom__result-sub">
                            {openingId === appointment.id ? 'Abriendo…' : names ? `Se hizo: ${names}` : 'Sin tratamientos'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {openError && <div className="alert alert-error" role="alert">{openError}</div>}
            </div>
          </>
        )}

        <div className="modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button>
        </div>
      </div>
    </Modal>
  );
};
