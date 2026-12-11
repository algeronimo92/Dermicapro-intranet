import { useEffect, useId, useMemo, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import { Button } from '../Button';
import { leadsService, type SpendTierThresholds, type SpendTiersOverview } from '../../services/leads.service';
import { apiErrorMessage } from '../../utils/apiError';
import { formatSoles } from '../../utils/money';
import { sanitizeAmountText } from '../../utils/productSaleMath';
import { countByTier, TIER_LABELS, TIER_ORDER, tierRangeText } from '../../utils/leadTexts';
import '../../styles/lead-tier-setting.css';

type Key = keyof SpendTierThresholds;
type Draft = Record<Key, string>;

const FIELDS: { key: Key; label: string }[] = [
  { key: 'vip', label: 'VIP desde' },
  { key: 'high', label: 'Alto desde' },
  { key: 'medium', label: 'Medio desde' },
];

const toDraft = (t: SpendTierThresholds): Draft => ({ vip: String(t.vip), high: String(t.high), medium: String(t.medium) });

/** Lee lo escrito: null si algún monto no es válido o no van de menor a mayor. */
function readDraft(draft: Draft): { tiers: SpendTierThresholds | null; error: string | null } {
  const nums = {} as SpendTierThresholds;
  for (const { key, label } of FIELDS) {
    const text = draft[key].trim();
    if (!/^\d+(\.\d{1,2})?$/.test(text) || Number(text) <= 0) {
      return { tiers: null, error: `${label}: escribe un monto mayor que 0, con hasta 2 decimales.` };
    }
    nums[key] = Number(text);
  }
  if (!(nums.medium < nums.high && nums.high < nums.vip)) {
    return { tiers: null, error: 'Los montos deben ir de menor a mayor: Medio < Alto < VIP.' };
  }
  return { tiers: nums, error: null };
}

/**
 * Montos de las categorías de Leads (cuánto gastó cada paciente). Mientras se
 * escriben, muestra cuántos pacientes caerían en cada una, antes de guardar.
 */
export function LeadTierSetting() {
  const id = useId();
  const [overview, setOverview] = useState<SpendTiersOverview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    leadsService.getTiers()
      .then((data) => { if (!cancelled) { setOverview(data); setLoadFailed(false); } })
      .catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, [reload]);

  const value: Draft | null = draft ?? (overview ? toDraft(overview.tiers) : null);
  const parsed = useMemo(() => (value ? readDraft(value) : { tiers: null, error: null }), [value]);
  const preview = parsed.tiers ?? overview?.tiers ?? null;
  const counts = useMemo(
    () => (overview && preview ? countByTier(overview.spends, overview.patients, preview) : null),
    [overview, preview],
  );
  const changed = Boolean(overview && parsed.tiers && FIELDS.some(({ key }) => parsed.tiers![key] !== overview.tiers[key]));
  const isDefault = Boolean(overview && FIELDS.every(({ key }) => value?.[key].trim() === String(overview.defaults[key])));

  const save = async () => {
    if (!value) return;
    if (!parsed.tiers) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const tiers = await leadsService.saveTiers(value);
      setOverview((prev) => (prev ? { ...prev, tiers } : prev));
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudieron guardar las categorías. Intenta de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const edit = (key: Key, text: string) => {
    if (!value) return;
    setDraft({ ...value, [key]: sanitizeAmountText(text) });
    setError(null);
    setSaved(false);
  };

  return (
    <div className="settings-group">
      <span className="settings-label" id={`${id}-title`}>Categorías de gasto de los pacientes (Leads)</span>
      <p className="settings-hint">
        Cada paciente cae en una categoría según cuánto gastó en total: lo pagado de sus tratamientos (sin pagos
        anulados y descontando lo devuelto a saldo) más sus compras de productos. Se usa en Leads para filtrar, ordenar
        y descargar. Cambiarlo no modifica ningún dato: sólo cómo se agrupa.
      </p>

      {loadFailed && !overview && (
        <p className="sale-field-error" role="alert">
          No se pudieron cargar las categorías.{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReload((k) => k + 1)}>Intentar de nuevo</button>
        </p>
      )}
      {!overview && !loadFailed && <p className="settings-hint">Cargando…</p>}

      {overview && value && (
        <>
          <div className="settings-tier-fields" role="group" aria-labelledby={`${id}-title`}>
            {FIELDS.map(({ key, label }) => (
              <label key={key} className="settings-tier-field">
                <span>{label}</span>
                <span className="settings-inline-field">
                  <span aria-hidden>S/</span>
                  <input
                    className="form-input" inputMode="decimal" value={value[key]}
                    onChange={(e) => edit(key, e.target.value)}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error` : undefined}
                    disabled={saving}
                  />
                </span>
              </label>
            ))}
          </div>

          {preview && counts && (
            <ul className="settings-tier-preview" aria-live="polite" aria-label="Cuántos pacientes caen en cada categoría">
              {TIER_ORDER.map((tier) => (
                <li key={tier}>
                  <span className="settings-tier-preview__name">{TIER_LABELS[tier]}</span>
                  <span className="settings-tier-preview__range">{tierRangeText(tier, preview)}</span>
                  <strong className="settings-tier-preview__count">
                    {counts[tier]} {counts[tier] === 1 ? 'paciente' : 'pacientes'}
                  </strong>
                </li>
              ))}
            </ul>
          )}
          {draft && parsed.error && <p className="sale-hint">{parsed.error} La vista previa usa los montos guardados.</p>}

          <div className="settings-inline-field">
            <Button
              variant={saved ? 'success' : 'primary'}
              onClick={() => { void save(); }}
              disabled={saving || !draft || !changed}
            >
              <Save size={14} aria-hidden /> {saving ? 'Guardando...' : saved ? 'Guardado' : 'Guardar'}
            </Button>
            {!isDefault && (
              <Button
                variant="secondary"
                onClick={() => { setDraft(toDraft(overview.defaults)); setError(null); setSaved(false); }}
                disabled={saving}
              >
                <RotateCcw size={14} aria-hidden /> Volver a {formatSoles(overview.defaults.vip)} / {formatSoles(overview.defaults.high)} / {formatSoles(overview.defaults.medium)}
              </Button>
            )}
          </div>
          {error && <p id={`${id}-error`} className="sale-field-error" role="alert">{error}</p>}
          {saved && <p className="sale-hint" role="status">Listo: Leads ya agrupa con los montos nuevos.</p>}
        </>
      )}
    </div>
  );
}
