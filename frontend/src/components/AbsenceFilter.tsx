import { useMemo } from 'react';
import { History } from 'lucide-react';
import { Select } from './Select';
import { getLocalDateString } from '../utils/dateUtils';
import {
  ABSENCE_MONTH_PRESETS, NO_ABSENCE, dateKeyText, hasAbsence, isDateKey, monthsAgoKey, monthsText, type AbsenceValue,
} from '../utils/leadTexts';
import '../styles/absence-filter.css';

const ANY = '';
const CUSTOM = 'custom';
/** Al pasar a «Personalizado» sin antigüedad previa: última visita hasta hace 3 meses, un año hacia atrás. */
const CUSTOM_START_MONTHS = 3;
const CUSTOM_SPAN_MONTHS = 12;

interface Props {
  value: AbsenceValue;
  onChange: (value: AbsenceValue) => void;
  /** La fecha límite que aplicó el servidor (hora de la clínica), si ya respondió para estos meses. */
  serverLimitKey?: string | null;
  /** Lo que se lee cuando no hay antigüedad elegida. */
  idleHint: string;
  /** Se añade al texto de «no vienen desde…» (por ejemplo, dónde están los que nunca asistieron). */
  monthsNote?: string;
  /** Prefijo de los ids de las dos fechas. */
  idPrefix: string;
}

/**
 * «No vienen desde»: clientes antiguos por su última visita. Opciones hechas
 * (hace 2, 3, 4, 6 meses, 1 año o más) y «Personalizado…» con dos fechas.
 * Lo usan Leads y Deudas, con las mismas palabras.
 */
export function AbsenceFilter({ value, onChange, serverLimitKey, idleHint, monthsNote, idPrefix }: Props) {
  const { months, from, to } = value;
  const custom = from !== '';
  const today = getLocalDateString();
  const options = useMemo(() => {
    const presets = months === null || (ABSENCE_MONTH_PRESETS as readonly number[]).includes(months)
      ? [...ABSENCE_MONTH_PRESETS]
      : [...ABSENCE_MONTH_PRESETS, months].sort((a, b) => a - b); // un enlace con otro número de meses
    return [
      { value: ANY, label: 'Cualquier antigüedad' },
      ...presets.map((m) => ({ value: String(m), label: `Hace ${monthsText(m)} o más` })),
      { value: CUSTOM, label: 'Personalizado…' },
    ];
  }, [months]);
  // Mientras llega la respuesta del servidor, la fecha límite de este equipo.
  const limitKey = months !== null ? (serverLimitKey || monthsAgoKey(today, months)) : '';

  const select = (next: string) => {
    if (next === ANY) onChange(NO_ABSENCE);
    else if (next === CUSTOM) {
      // Parte de lo que ya se estaba viendo: nunca quedan fechas a medias.
      const end = limitKey || monthsAgoKey(today, CUSTOM_START_MONTHS);
      onChange({ months: null, from: monthsAgoKey(end, CUSTOM_SPAN_MONTHS), to: end });
    } else onChange({ ...NO_ABSENCE, months: Number(next) });
  };
  // Una fecha borrada o al revés no se aplica: se queda la anterior.
  const changeDate = (key: 'from' | 'to', next: string) => {
    if (!isDateKey(next)) return;
    const range = { from, to, [key]: next };
    if (range.from <= range.to) onChange({ months: null, ...range });
  };
  const hint = custom
    ? `Pacientes cuya última visita fue entre el ${dateKeyText(from)} y el ${dateKeyText(to)}.`
    : months !== null
      ? `Pacientes que no vienen desde el ${dateKeyText(limitKey)} o antes.${monthsNote ? ` ${monthsNote}` : ''}`
      : idleHint;

  return (
    <div className={`absence-filter${hasAbsence(value) ? ' absence-filter--active' : ''}`}>
      <div className="absence-filter__controls">
        <Select
          label="No vienen desde"
          icon={<History size={16} strokeWidth={2} aria-hidden="true" />}
          options={options}
          value={custom ? CUSTOM : months !== null ? String(months) : ANY}
          onChange={(e) => select(e.target.value)}
        />
        {custom && (
          <>
            <label htmlFor={`${idPrefix}-from`} className="absence-filter__date">
              <span className="field-label">Última visita desde</span>
              <input
                id={`${idPrefix}-from`}
                type="date"
                className="absence-filter__input"
                value={from}
                max={to}
                onChange={(e) => changeDate('from', e.target.value)}
              />
            </label>
            <label htmlFor={`${idPrefix}-to`} className="absence-filter__date">
              <span className="field-label">Hasta</span>
              <input
                id={`${idPrefix}-to`}
                type="date"
                className="absence-filter__input"
                value={to}
                min={from}
                max={today}
                onChange={(e) => changeDate('to', e.target.value)}
              />
            </label>
          </>
        )}
      </div>
      <p className="absence-filter__hint" aria-live="polite">{hint}</p>
    </div>
  );
}
