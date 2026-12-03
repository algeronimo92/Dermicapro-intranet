import React, { useEffect, useMemo, useState } from 'react';
import { Gift } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import {
  GoldenOffer,
  GoldenOfferPaymentMethod,
  goldenOffersService,
} from '../services/goldenOffers.service';
import { apiErrorMessage } from '../utils/apiError';
import { formatSoles } from '../utils/money';
import { goldenOfferPlan, reservationError, SaleMode } from '../utils/goldenOffer';
import '../styles/golden-offer.css';

/** Un tratamiento de la cita que la oferta puede reemplazar. */
export interface ReplaceableTreatment {
  sessionId: string;
  name: string;
}

interface Props {
  appointmentId: string;
  /** Lo que el paciente vino a hacerse hoy. */
  treatments: ReplaceableTreatment[];
  onClose: () => void;
  /** Vendida: el mensaje dice qué quedó hecho y qué falta agendar. */
  onSold: (notice: string) => void;
}

const METHODS: { value: GoldenOfferPaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'yape', label: 'Yape' },
  { value: 'plin', label: 'Plin' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'transfer', label: 'Transferencia' },
];

/**
 * Vender una golden offer con el paciente en cabina. Tres decisiones y nada
 * más: qué oferta, si reemplaza lo que vino a hacerse o se suma, y con qué
 * paga la separación. Los precios y el regalo los pone la oferta.
 */
export const GoldenOfferModal: React.FC<Props> = ({ appointmentId, treatments, onClose, onSold }) => {
  const [offers, setOffers] = useState<GoldenOffer[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offerId, setOfferId] = useState<string | null>(null);
  const [mode, setMode] = useState<SaleMode | null>(null);
  const [replacedSessionId, setReplacedSessionId] = useState<string | null>(
    treatments.length === 1 ? treatments[0].sessionId : null,
  );
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<GoldenOfferPaymentMethod | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    goldenOffersService.getGoldenOffers()
      .then((list) => {
        if (cancelled) return;
        setOffers(list);
        // Con una sola oferta no hay nada que elegir.
        if (list.length === 1) {
          setOfferId(list[0].id);
          setAmount(String(list[0].minReservation));
        }
      })
      .catch((err) => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudieron cargar las golden offers')); });
    return () => { cancelled = true; };
  }, []);

  const offer = useMemo(() => offers?.find((item) => item.id === offerId) ?? null, [offers, offerId]);
  const replaced = treatments.find((treatment) => treatment.sessionId === replacedSessionId) ?? null;
  const amountError = offer ? reservationError(amount, offer) : null;
  const plan = offer && mode ? goldenOfferPlan(offer, mode, replaced?.name ?? null) : null;
  const ready = !!offer && !!mode && (mode === 'add' || !!replaced) && !amountError && !!method;

  const chooseOffer = (next: GoldenOffer) => {
    setOfferId(next.id);
    setAmount(String(next.minReservation));
    setError(null);
  };

  const submit = async () => {
    if (!offer || !mode || !method || amountError) return;
    setSaving(true);
    setError(null);
    try {
      await goldenOffersService.sell(appointmentId, {
        goldenOfferId: offer.id,
        reservationAmount: Number(amount),
        reservationPaymentMethod: method,
        ...(mode === 'replace' && replaced ? { replacedSessionId: replaced.sessionId } : {}),
      });
      onSold(goldenOfferPlan(offer, mode, replaced?.name ?? null).soldNotice(Number(amount)));
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo vender la golden offer'));
      setSaving(false);
    }
  };

  return (
    <Modal isOpen onClose={saving ? () => {} : onClose} title="Golden offer" size="medium">
      <div className="gof" data-testid="golden-offer-modal">
        {loadError && <div className="alert alert-error">{loadError}</div>}
        {!offers && !loadError && <p className="gof__muted">Cargando…</p>}
        {offers && offers.length === 0 && (
          <p className="gof__muted" data-testid="golden-offer-empty">
            No hay ninguna golden offer activa. Administración las crea en el catálogo.
          </p>
        )}

        {offers && offers.length > 0 && (
          <>
            <div role="radiogroup" aria-label="Golden offer" className="gof__offers">
              {offers.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={offerId === item.id}
                  className={`gof__offer${offerId === item.id ? ' gof__offer--on' : ''}`}
                  data-testid="golden-offer-option"
                  onClick={() => chooseOffer(item)}
                  disabled={saving}
                >
                  <span className="gof__offer-head">
                    <span className="gof__offer-name">{item.name}</span>
                    <span className="gof__offer-price">{formatSoles(item.price)}</span>
                  </span>
                  <span className="gof__items">
                    {item.items.map((line) => (
                      <span key={line.id} className="gof__item">
                        <span>
                          {line.serviceName}
                          {line.sessions > 1 ? ` · ${line.sessions} sesiones` : ''}
                        </span>
                        {line.isGift ? (
                          <span className="gift-badge" data-testid="golden-offer-gift">
                            <Gift size={12} aria-hidden="true" />
                            Regalo · vale {formatSoles(line.listPrice)}
                          </span>
                        ) : (
                          <span className="gof__item-price">{formatSoles(line.price)}</span>
                        )}
                      </span>
                    ))}
                  </span>
                </button>
              ))}
            </div>

            {offer && (
              <>
                <fieldset className="gof__field">
                  <legend>¿Qué pasa con lo que vino a hacerse hoy?</legend>
                  <label className={`gof__choice${mode === 'replace' ? ' gof__choice--on' : ''}`}>
                    <input
                      type="radio" name="gof-mode" checked={mode === 'replace'} disabled={saving || treatments.length === 0}
                      onChange={() => setMode('replace')} data-testid="golden-offer-mode-replace"
                    />
                    <span>
                      <strong>Lo cambia por la golden offer</strong>
                      <span className="gof__hint">Ya no se hace lo que vino a hacerse. Lo que se cobra de la oferta se hace hoy.</span>
                    </span>
                  </label>
                  {mode === 'replace' && treatments.length > 1 && (
                    <div className="gof__sub">
                      <label htmlFor="gof-replaced" className="field-label">¿Qué servicio se cambia?</label>
                      <select
                        id="gof-replaced" className="filter-select-modern" value={replacedSessionId ?? ''} disabled={saving}
                        onChange={(e) => setReplacedSessionId(e.target.value || null)}
                      >
                        <option value="">Elija el servicio</option>
                        {treatments.map((treatment) => (
                          <option key={treatment.sessionId} value={treatment.sessionId}>{treatment.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <label className={`gof__choice${mode === 'add' ? ' gof__choice--on' : ''}`}>
                    <input
                      type="radio" name="gof-mode" checked={mode === 'add'} disabled={saving}
                      onChange={() => setMode('add')} data-testid="golden-offer-mode-add"
                    />
                    <span>
                      <strong>Se hace lo suyo y además lleva la golden offer</strong>
                      <span className="gof__hint">La oferta queda pendiente para agendarla en su próxima cita.</span>
                    </span>
                  </label>
                </fieldset>

                <fieldset className="gof__field">
                  <legend>Separación que paga ahora</legend>
                  <div className="gof__pay">
                    <div className="gof__amount">
                      <label htmlFor="gof-amount" className="field-label">Monto (S/)</label>
                      <input
                        id="gof-amount" type="number" inputMode="decimal" min={offer.minReservation} max={offer.price} step="0.01"
                        className="filter-select-modern" value={amount} disabled={saving}
                        aria-invalid={!!amountError} aria-describedby="gof-amount-help"
                        onChange={(e) => { setAmount(e.target.value); setError(null); }}
                        data-testid="golden-offer-amount"
                      />
                    </div>
                    <div>
                      <span className="field-label" id="gof-method-label">¿Con qué paga?</span>
                      <div role="radiogroup" aria-labelledby="gof-method-label" className="gof__methods">
                        {METHODS.map((option) => (
                          <button
                            key={option.value} type="button" role="radio" aria-checked={method === option.value}
                            className={`gof__method${method === option.value ? ' gof__method--on' : ''}`}
                            onClick={() => { setMethod(option.value); setError(null); }} disabled={saving}
                            data-testid={`golden-offer-method-${option.value}`}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <p id="gof-amount-help" className={`gof__hint${amountError ? ' gof__hint--error' : ''}`}>
                    {amountError ?? `Mínimo ${formatSoles(offer.minReservation)}. Queda como saldo a favor del paciente para pagar la oferta.`}
                  </p>
                </fieldset>

                {plan && (
                  <div className="gof__summary" data-testid="golden-offer-summary">
                    <p className="gof__summary-title">Al vender:</p>
                    <ul>
                      {plan.lines.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                    <p className="gof__hint">{plan.commissionNote}</p>
                  </div>
                )}
              </>
            )}

            {error && <div className="alert alert-error" role="alert">{error}</div>}

            <div className="gof__actions">
              <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
              <Button variant="primary" onClick={submit} disabled={!ready || saving} data-testid="golden-offer-submit">
                {saving ? 'Vendiendo…'
                  : ready ? `Vender y cobrar ${formatSoles(Number(amount))} de separación`
                  : 'Vender golden offer'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};
