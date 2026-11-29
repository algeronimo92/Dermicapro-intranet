import { useId } from 'react';
import { Select } from '../Select';
import { LOSS_REASON_LABELS, type StockLossReason } from '../../services/inventory.service';
import { emptyLoss, MAX_LOSS_NOTE, sanitizeCount, validateLoss, type LossDraft } from './CountRules';

const REASON_OPTIONS = [
  { value: '', label: 'Elige el motivo' },
  ...(Object.keys(LOSS_REASON_LABELS) as StockLossReason[]).map(value => ({ value, label: LOSS_REASON_LABELS[value] })),
];

interface CountLossEditorProps {
  productName: string;
  /** Faltante de la fila: la baja va de 1 a este número. */
  shortage: number;
  value: LossDraft | undefined;
  onChange: (value: LossDraft | undefined) => void;
  disabled?: boolean;
}

/**
 * «Anotar una baja» de un producto con faltante, dentro de «Revisar y guardar».
 *
 * Es opcional y por defecto no hay nada: todo faltante es uso normal. Sólo
 * quien sabe que algo se rompió, venció o se regaló anota cuántas de esas
 * unidades fueron baja y por qué. Pedirlo en cada faltante haría lento un
 * conteo que se hace a diario desde el celular.
 */
export function CountLossEditor({ productName, shortage, value, onChange, disabled }: CountLossEditorProps) {
  const id = useId();
  if (!value) {
    return (
      <button type="button" className="link-btn count-loss__open" onClick={() => onChange(emptyLoss(shortage))} disabled={disabled}>
        Anotar una baja
      </button>
    );
  }

  const error = validateLoss(value, shortage);
  const touched = value.quantity !== '' || value.reason !== '';
  return (
    <fieldset className="count-loss" disabled={disabled}>
      <legend className="count-loss__legend">
        Baja de {productName}: de las {shortage} que faltan, ¿cuántas fueron baja?
      </legend>
      <div className="count-loss__fields">
        <label htmlFor={`${id}-qty`} className="count-loss__field count-loss__field--qty">
          <span className="field-label">Unidades</span>
          <input
            id={`${id}-qty`} inputMode="numeric" value={value.quantity} placeholder={`1 a ${shortage}`}
            onChange={(e) => onChange({ ...value, quantity: sanitizeCount(e.target.value) })}
            className="filter-select-modern"
          />
        </label>
        <div className="count-loss__field">
          <Select
            label="Motivo"
            value={value.reason}
            onChange={(e) => onChange({ ...value, reason: e.target.value as StockLossReason | '' })}
            options={REASON_OPTIONS}
            disabled={disabled}
          />
        </div>
        <label htmlFor={`${id}-note`} className="count-loss__field count-loss__field--note">
          <span className="field-label">{value.reason === 'other' ? 'Qué pasó' : 'Nota (opcional)'}</span>
          <input
            id={`${id}-note`} type="text" value={value.note} maxLength={MAX_LOSS_NOTE}
            onChange={(e) => onChange({ ...value, note: e.target.value })}
            placeholder={value.reason === 'other' ? 'Obligatorio con «Otro»' : 'Ej: se cayó al ordenar'}
            className="filter-select-modern"
          />
        </label>
      </div>
      <div className="count-loss__footer">
        {error && touched ? <span className="count-loss__error" role="alert">{error}</span> : <span />}
        <button type="button" className="link-btn" onClick={() => onChange(undefined)}>Quitar la baja</button>
      </div>
    </fieldset>
  );
}
