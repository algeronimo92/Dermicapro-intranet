import { useId, useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '../Button';
import { useSystemSettings } from '../../contexts/SystemSettingsContext';
import { apiErrorMessage } from '../../utils/apiError';
import { formatSoles } from '../../utils/money';
import { sanitizeAmountText } from '../../utils/productSaleMath';

const MAX = 1000;

/**
 * Cuánto gana quien vende un producto, por unidad. Cada comisión guarda el
 * monto con que nació: cambiarlo aquí sólo afecta a las ventas siguientes.
 */
export function ProductCommissionSetting() {
  const inputId = useId();
  const { settings, updateSetting } = useSystemSettings();
  const current = settings.product_sale_commission_per_unit;
  // Lo que la persona escribe; sin cambios se muestra el valor guardado (que puede llegar después).
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? current;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    const text = value.trim();
    const num = Number(text);
    if (!text || !/^\d+(\.\d{1,2})?$/.test(text) || num > MAX) {
      setError(`Escribe un monto entre 0 y ${MAX} soles, con hasta 2 decimales.`);
      document.getElementById(inputId)?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateSetting('product_sale_commission_per_unit', text);
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo guardar la comisión. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-group">
      <label className="settings-label" htmlFor={inputId}>Comisión por producto vendido (S/ por unidad)</label>
      <p className="settings-hint">
        Lo que gana quien vende, por cada unidad. Hoy: <strong>{formatSoles(current)}</strong>. Cambiarlo no toca las
        comisiones ya registradas; con 0 las ventas nuevas no generan comisión.
      </p>
      <div className="settings-inline-field">
        <span aria-hidden>S/</span>
        <input
          id={inputId} className="form-input" inputMode="decimal" value={value}
          onChange={(e) => { setDraft(sanitizeAmountText(e.target.value)); setError(null); setSaved(false); }}
          aria-invalid={error ? true : undefined} aria-describedby={error ? `${inputId}-error` : undefined} disabled={saving}
        />
        <Button variant={saved ? 'success' : 'primary'} onClick={() => { void save(); }} disabled={saving || draft === null || draft === current}>
          <Save size={14} aria-hidden /> {saving ? 'Guardando...' : saved ? 'Guardado' : 'Guardar'}
        </Button>
      </div>
      {error && <p id={`${inputId}-error`} className="sale-field-error" role="alert">{error}</p>}
      {saved && <p className="sale-hint" role="status">Las ventas que se registren desde ahora pagan {formatSoles(current)} por unidad.</p>}
    </div>
  );
}
