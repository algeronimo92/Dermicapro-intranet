import React, { useEffect, useId, useRef, useState } from 'react';
import { CalendarClock, CircleCheck } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import { ConcludeTreatmentModal } from './ConcludeTreatmentModal';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import type { PackageWithoutAppointment } from '../types';
import type { AdjustmentResult } from '../services/serviceInstances.service';
import {
  canConcludeTreatments,
  packageFacts,
  packageName,
  seesCommissionNote,
  treatmentStoppedText,
  withoutAppointmentQuestion,
} from '../utils/pendingTreatment';
import '../styles/appointment-action-modal.css';
import '../styles/packages-without-appointment.css';

interface Props {
  /** Lo que devolvió el servidor al cancelar la cita (`packagesWithoutAppointment`). */
  packages: PackageWithoutAppointment[];
  /**
   * Ya se respondió por todos (o se cerró la ventana). `stopped` son los
   * tratamientos que se cancelaron: si hay alguno, la pantalla debe recargar
   * sus datos (precio, deuda y saldo a favor cambiaron).
   */
  onDone: (stopped: AdjustmentResult[]) => void;
}

type Answer = { kind: 'reschedule' } | { kind: 'stopped'; result: AdjustmentResult };

/**
 * Tras cancelar una cita: por cada tratamiento que quedó sin ninguna cita y
 * nunca empezó se pregunta si el paciente va a reagendar o ya no lo quiere.
 * «Va a reagendar» no cambia nada; «Ya no lo quiere» abre el mismo flujo de
 * «Cancelar tratamiento» de la ficha del paciente, que muestra qué va a pasar
 * antes de guardar. Cerrar sin responder deja el tratamiento como pendiente.
 */
export const PackagesWithoutAppointmentPrompt: React.FC<Props> = ({ packages, onDone }) => {
  const { user } = useAuth();
  const toast = useToast();
  const describedBy = useId();
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const roleName = typeof user?.role === 'string' ? user.role : user?.role?.name;
  const canStop = canConcludeTreatments(roleName);
  const single = packages.length === 1;

  const finish = (all: Record<string, Answer>) =>
    onDone(Object.values(all).flatMap((answer) => (answer.kind === 'stopped' ? [answer.result] : [])));

  const answer = (id: string, given: Answer) => {
    const next = { ...answers, [id]: given };
    setAnswers(next);
    setStoppingId(null);
    if (packages.every((pkg) => next[pkg.id])) finish(next);
  };

  const firstUnanswered = packages.find((pkg) => !answers[pkg.id])?.id;

  // Al responder uno, sus botones desaparecen y el foco se iría al fondo de la
  // página: se lleva al siguiente sin responder (teclado y lector de pantalla).
  const bodyRef = useRef<HTMLDivElement>(null);
  const answeredCount = Object.keys(answers).length;
  useEffect(() => {
    if (answeredCount === 0 || stoppingId || !firstUnanswered) return;
    const root = bodyRef.current;
    if (!root || root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>(`[data-pwa-primary="${firstUnanswered}"]`)?.focus();
  }, [answeredCount, stoppingId, firstUnanswered]);

  const stopping = packages.find((pkg) => pkg.id === stoppingId);
  if (stopping) {
    return (
      <ConcludeTreatmentModal
        serviceInstanceId={stopping.id}
        attendedSessions={0}
        showCommissionNote={seesCommissionNote(roleName)}
        onClose={() => setStoppingId(null)}
        onConcluded={(result) => {
          toast.success(treatmentStoppedText(packageName(stopping), 0, result.balanceDelta));
          answer(stopping.id, { kind: 'stopped', result });
        }}
      />
    );
  }

  const actions = (pkg: PackageWithoutAppointment, autoFocus: boolean) => (
    <div className="pwa-actions">
      <Button
        variant="primary"
        onClick={() => answer(pkg.id, { kind: 'reschedule' })}
        autoFocus={autoFocus}
        data-pwa-primary={pkg.id}
        aria-label={single ? undefined : `Va a reagendar ${packageName(pkg)}`}
      >
        Va a reagendar
      </Button>
      <Button
        variant="secondary"
        onClick={() => setStoppingId(pkg.id)}
        disabled={!canStop}
        aria-label={single ? undefined : `Ya no quiere ${packageName(pkg)}`}
      >
        Ya no lo quiere
      </Button>
    </div>
  );


  return (
    <Modal
      isOpen={true}
      title={single ? 'Tratamiento sin cita' : 'Tratamientos sin cita'}
      onClose={() => finish(answers)}
      size={single ? 'small' : 'medium'}
      describedBy={describedBy}
      dismissible={false}
    >
      <div className="aptact pwa" ref={bodyRef}>
        <p id={describedBy} className="aptact-lead">{withoutAppointmentQuestion(packages)}</p>

        {single ? (
          <p className="pwa-facts">{packageFacts(packages[0])} · ninguna sesión hecha</p>
        ) : (
          <ul className="pwa-list">
            {packages.map((pkg) => {
              const given = answers[pkg.id];
              return (
                <li key={pkg.id} className="pwa-item">
                  <div className="pwa-item__info">
                    <strong className="pwa-item__name">{packageName(pkg)}</strong>
                    <span className="pwa-facts">{packageFacts(pkg)} · ninguna sesión hecha</span>
                  </div>
                  {!given && actions(pkg, pkg.id === firstUnanswered)}
                  {given?.kind === 'reschedule' && (
                    <span className="pwa-answer">
                      <CalendarClock size={16} aria-hidden="true" />
                      Va a reagendar: sigue pendiente
                    </span>
                  )}
                  {given?.kind === 'stopped' && (
                    <span className="pwa-answer pwa-answer--stopped">
                      <CircleCheck size={16} aria-hidden="true" />
                      Tratamiento cancelado
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <ul className="aptact-text">
          <li>
            Si va a reagendar, no cambia nada: el tratamiento sigue en «Sesiones pendientes» para agregarlo cuando le cree su próxima cita.
          </li>
          <li>
            Si ya no lo quiere, se cancela el tratamiento. Antes de confirmar verá si debe algo o si se suma algo a su saldo a favor.
          </li>
        </ul>

        {!canStop && (
          <p className="pwa-note" role="note">
            Su usuario no puede cancelar tratamientos. Si el paciente ya no lo quiere, avise a administración.
          </p>
        )}

        {single ? actions(packages[0], true) : (
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => finish(answers)}>Cerrar</Button>
          </div>
        )}
      </div>
    </Modal>
  );
};
