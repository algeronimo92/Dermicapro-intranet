import { useEffect, useId, useState } from 'react';
import { Search, X } from 'lucide-react';
import { patientsService } from '../../services/patients.service';
import type { SalePatient } from '../../services/productSales.service';
import { apiErrorMessage } from '../../utils/apiError';

interface Props {
  value: SalePatient | null;
  onChange: (patient: SalePatient | null) => void;
  disabled?: boolean;
}

const MIN_CHARS = 2;
const MAX_RESULTS = 8;

/**
 * Busca un paciente existente en el servidor (nombre, apellido o DNI). Sólo
 * elige: para un cliente que no es paciente está «Otro nombre».
 */
export function SalePatientPicker({ value, onChange, disabled }: Props) {
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SalePatient[]>([]);
  const [searchedFor, setSearchedFor] = useState('');
  const [error, setError] = useState<string | null>(null);

  const term = query.trim();
  const searching = term.length >= MIN_CHARS && searchedFor !== term && !error;

  useEffect(() => {
    if (term.length < MIN_CHARS) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      patientsService.getPatients({ search: term, limit: MAX_RESULTS })
        .then(res => {
          if (cancelled) return;
          setResults(res.data.map(p => ({ id: p.id, firstName: p.firstName, lastName: p.lastName, dni: p.dni })));
          setError(null);
          setSearchedFor(term);
        })
        .catch(err => { if (!cancelled) setError(apiErrorMessage(err, 'No se pudo buscar pacientes. Revisa la conexión e intenta de nuevo.')); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [term]);

  if (value) {
    return (
      <div className="sale-chosen">
        <span>
          <strong>{value.firstName} {value.lastName}</strong>
          {value.dni && <span className="sale-muted"> · DNI {value.dni}</span>}
        </span>
        <button type="button" className="icon-btn-plain" onClick={() => onChange(null)} aria-label="Quitar el paciente elegido" disabled={disabled}>
          <X size={16} aria-hidden />
        </button>
      </div>
    );
  }

  const showResults = term.length >= MIN_CHARS && searchedFor === term;

  return (
    <div className="sale-patient-picker">
      <label htmlFor={inputId} className="field-label">Paciente</label>
      <div className="sale-search__field">
        <Search size={16} aria-hidden className="sale-search__icon" />
        <input
          id={inputId}
          type="search"
          className="form-input"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setError(null); }}
          placeholder="Nombre, apellido o DNI"
          autoComplete="off"
          disabled={disabled}
        />
      </div>
      {term.length > 0 && term.length < MIN_CHARS && <p className="sale-hint">Escribe al menos {MIN_CHARS} letras o números.</p>}
      {searching && <p className="sale-hint" aria-live="polite">Buscando…</p>}
      {error && <p className="sale-field-error" role="alert">{error}</p>}
      {showResults && (results.length === 0 ? (
        <p className="sale-hint" aria-live="polite">Ningún paciente coincide. Si no es paciente, elige «Otro nombre».</p>
      ) : (
        <ul className="sale-results" aria-label="Pacientes encontrados">
          {results.map(p => (
            <li key={p.id}>
              <button type="button" onClick={() => { onChange(p); setQuery(''); }} disabled={disabled}>
                <span className="sale-results__name">{p.firstName} {p.lastName}</span>
                <span className="sale-results__meta">DNI {p.dni}</span>
              </button>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
