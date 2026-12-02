import React from 'react';
import { ArrowRight } from 'lucide-react';
import type { CameForDone } from '../../utils/appointmentInterest';
import '../../styles/manual-commission.css';

/**
 * «Vino por → Se hizo» de una cita, en corto (tablas y tarjetas). Si vino por
 * lo mismo que se hizo, una sola línea.
 */
export const VisitSummaryLine: React.FC<{ visit: CameForDone }> = ({ visit }) => {
  if (!visit.cameFor && !visit.done) return <span className="visit-line visit-line--empty">Sin tratamientos</span>;
  if (visit.same || !visit.cameFor) {
    return (
      <span className="visit-line">
        <span className="visit-line__label">{visit.same ? 'Vino por y se hizo' : 'Se hizo'}</span>{' '}
        <span className="visit-line__value">{visit.done ?? visit.cameFor}</span>
      </span>
    );
  }
  return (
    <span className="visit-line visit-line--changed">
      <span>
        <span className="visit-line__label">Vino por</span>{' '}
        <span className="visit-line__value">{visit.cameFor}</span>
      </span>
      <span>
        <ArrowRight size={12} aria-hidden="true" className="visit-line__arrow" />
        <span className="visit-line__label">Se hizo</span>{' '}
        <span className="visit-line__value">{visit.done ?? 'nada todavía'}</span>
      </span>
    </span>
  );
};
