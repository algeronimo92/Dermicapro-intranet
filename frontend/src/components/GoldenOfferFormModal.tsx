import React, { useEffect, useMemo, useState } from 'react';
import { Gift, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import { Service } from '../types';
import { GoldenOffer, goldenOffersService } from '../services/goldenOffers.service';
import { apiErrorMessage } from '../utils/apiError';
import { formatSoles } from '../utils/money';
import { packageName } from '../utils/packagePricing';
import {
  draftFromOffer,
  draftTotal,
  emptyOfferDraft,
  newItemDraft,
  OfferDraft,
  OfferItemDraft,
  offerDraftError,
  offerDraftToData,
} from '../utils/goldenOfferForm';
import '../styles/golden-offer.css';

interface Props {
  isOpen: boolean;
  /** Oferta que se edita; sin ella se crea una nueva. */
  offer?: GoldenOffer | null;
  /** Catálogo: de aquí salen los paquetes que la oferta puede incluir. */
  services: Service[];
  onClose: () => void;
  onSaved: (offer: GoldenOffer, created: boolean) => void;
}

/**
 * Crear o editar una golden offer: qué servicios incluye, cuál se cobra y a
 * cuánto, cuál va de regalo, la separación mínima y la comisión que reparte.
 */
export const GoldenOfferFormModal: React.FC<Props> = ({ isOpen, offer, services, onClose, onSaved }) => {
  const [draft, setDraft] = useState<OfferDraft>(emptyOfferDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(offer ? draftFromOffer(offer) : emptyOfferDraft());
    setError(null);
    setShowErrors(false);
  }, [isOpen, offer]);

  // Sólo lo que hoy se puede vender, con su precio de lista como referencia.
  const options = useMemo(() => services
    .filter((service) => service.isActive && !service.deletedAt)
    .map((service) => ({
      service,
      packages: (service.packages ?? []).filter((pkg) => pkg.isActive && !pkg.deletedAt),
    }))
    .filter((group) => group.packages.length > 0), [services]);
  const listPrice = (servicePackageId: string): number | null => {
    for (const group of options) {
      const found = group.packages.find((pkg) => pkg.id === servicePackageId);
      if (found) return Number(found.price);
    }
    return null;
  };

  const validation = offerDraftError(draft);
  const total = draftTotal(draft);

  const patch = (changes: Partial<OfferDraft>) => { setDraft((prev) => ({ ...prev, ...changes })); setError(null); };
  const patchItem = (key: string, changes: Partial<OfferItemDraft>) =>
    patch({ items: draft.items.map((item) => (item.key === key ? { ...item, ...changes } : item)) });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (validation) { setShowErrors(true); return; }
    setSaving(true);
    setError(null);
    try {
      const data = offerDraftToData(draft);
      const saved = offer ? await goldenOffersService.update(offer.id, data) : await goldenOffersService.create(data);
      onSaved(saved, !offer);
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo guardar la golden offer'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={saving ? () => {} : onClose} title={offer ? 'Editar golden offer' : 'Nueva golden offer'} size="large">
      <form onSubmit={submit} className="gof" data-testid="golden-offer-form" noValidate>
        <div>
          <label htmlFor="gof-name" className="field-label">Nombre de la oferta *</label>
          <input
            id="gof-name" type="text" className="filter-select-modern" style={{ width: '100%' }} maxLength={120}
            value={draft.name} disabled={saving} placeholder="Ej: Bioestimulador + HIFU de regalo"
            onChange={(e) => patch({ name: e.target.value })}
          />
          <p className="gof__hint">Es como la verá el personal de cabina al venderla.</p>
        </div>

        <fieldset className="gof__field">
          <legend>¿Qué incluye?</legend>
          <p className="gof__hint">Escriba el precio que cada servicio tiene dentro de la oferta. El regalo va gratis y se muestra como «Regalo».</p>
          {draft.items.map((item, index) => {
            const reference = item.servicePackageId ? listPrice(item.servicePackageId) : null;
            return (
              <div key={item.key} className="gof-form__row" data-testid="golden-offer-form-item">
                <div className="gof-form__service">
                  <label htmlFor={`gof-item-${item.key}`} className="field-label">Servicio {index + 1}</label>
                  <select
                    id={`gof-item-${item.key}`} className="filter-select-modern" value={item.servicePackageId} disabled={saving}
                    onChange={(e) => patchItem(item.key, { servicePackageId: e.target.value })}
                  >
                    <option value="">Elija un servicio</option>
                    {options.map((group) => (
                      <optgroup key={group.service.id} label={group.service.name}>
                        {group.packages.map((pkg) => (
                          <option key={pkg.id} value={pkg.id}>
                            {group.service.name} · {packageName(pkg)} ({formatSoles(Number(pkg.price))})
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <label className={`gof-form__gift${item.isGift ? ' gof-form__gift--on' : ''}`}>
                  <input
                    type="checkbox" checked={item.isGift} disabled={saving}
                    onChange={(e) => patchItem(item.key, { isGift: e.target.checked, price: e.target.checked ? '' : item.price })}
                  />
                  <Gift size={14} aria-hidden="true" /> Es regalo
                </label>
                <div className="gof-form__price">
                  {!item.isGift && <label htmlFor={`gof-price-${item.key}`} className="field-label">Precio (S/)</label>}
                  {item.isGift ? (
                    <p className="gof-form__free">
                      Gratis{reference !== null ? ` · vale ${formatSoles(reference)}` : ''}
                    </p>
                  ) : (
                    <input
                      id={`gof-price-${item.key}`} type="number" inputMode="decimal" min="0" step="0.01" className="filter-select-modern"
                      value={item.price} disabled={saving} placeholder={reference !== null ? String(reference) : '0.00'}
                      onChange={(e) => patchItem(item.key, { price: e.target.value })}
                    />
                  )}
                </div>
                <button
                  type="button" className="gof-form__remove" aria-label={`Quitar el servicio ${index + 1}`}
                  disabled={saving || draft.items.length <= 1}
                  onClick={() => patch({ items: draft.items.filter((other) => other.key !== item.key) })}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          <div>
            <button type="button" className="pkg-action-btn" disabled={saving} onClick={() => patch({ items: [...draft.items, newItemDraft(false)] })}>
              <Plus size={14} aria-hidden="true" /> Agregar otro servicio
            </button>
          </div>
          <p className="gof-form__total" data-testid="golden-offer-form-total">
            Precio de la oferta: <strong>{formatSoles(total)}</strong>
          </p>
        </fieldset>

        <div className="gof-form__money">
          <div>
            <label htmlFor="gof-min" className="field-label">Separación mínima (S/) *</label>
            <input
              id="gof-min" type="number" inputMode="decimal" min="0" step="0.01" className="filter-select-modern" style={{ width: '100%' }}
              value={draft.minReservation} disabled={saving} placeholder="500"
              onChange={(e) => patch({ minReservation: e.target.value })}
            />
            <p className="gof__hint">Lo mínimo que el paciente paga al tomar la oferta. Queda como su saldo a favor.</p>
          </div>
          <div>
            <label htmlFor="gof-commission" className="field-label">Comisión de la oferta (S/) *</label>
            <input
              id="gof-commission" type="number" inputMode="decimal" min="0" step="0.01" className="filter-select-modern" style={{ width: '100%' }}
              value={draft.commissionTotal} disabled={saving} placeholder="50"
              onChange={(e) => patch({ commissionTotal: e.target.value })}
            />
            <p className="gof__hint">
              Es el total que se reparte: quien separó la cita cobra lo de su servicio de interés y quien vende la oferta en cabina, el resto.
            </p>
          </div>
        </div>

        <label className="checkbox-modern" style={{ alignSelf: 'start' }}>
          <input type="checkbox" checked={draft.isActive} disabled={saving} onChange={(e) => patch({ isActive: e.target.checked })} />
          <span className="checkbox-custom" />
          <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)', fontWeight: 'var(--font-weight-medium)' }}>
            Oferta activa (el personal de cabina puede venderla)
          </span>
        </label>

        {offer && (
          <p className="gof__hint">Las ventas ya hechas no cambian: conservan el precio, la separación y la comisión con que se vendieron.</p>
        )}
        {showErrors && validation && <div className="alert alert-error" role="alert">{validation}</div>}
        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <div className="gof__actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Guardando…' : offer ? 'Guardar cambios' : 'Crear golden offer'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
