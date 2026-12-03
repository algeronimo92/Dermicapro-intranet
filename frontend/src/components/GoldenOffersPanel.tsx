import React, { useCallback, useEffect, useState } from 'react';
import { Gift, Plus } from 'lucide-react';
import { Service } from '../types';
import { GoldenOffer, goldenOffersService } from '../services/goldenOffers.service';
import { GoldenOfferFormModal } from './GoldenOfferFormModal';
import { ConfirmModal } from './ConfirmModal';
import { useToast } from '../contexts/ToastContext';
import { apiErrorMessage } from '../utils/apiError';
import { formatSoles } from '../utils/money';
import '../styles/golden-offer.css';

interface Props {
  /** Catálogo de servicios, para elegir qué incluye cada oferta. */
  services: Service[];
  /** Sólo administración crea, edita y elimina; el resto las ve. */
  canManage: boolean;
}

/**
 * Golden offers del catálogo: conjuntos de servicios que el personal de cabina
 * vende juntos, con uno de regalo. Vive en Servicios porque es parte de lo que
 * la clínica vende.
 */
export const GoldenOffersPanel: React.FC<Props> = ({ services, canManage }) => {
  const toast = useToast();
  const [offers, setOffers] = useState<GoldenOffer[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<{ offer: GoldenOffer | null } | null>(null);
  const [deleting, setDeleting] = useState<GoldenOffer | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setOffers(await goldenOffersService.getGoldenOffers(canManage));
    } catch (err) {
      setLoadError(apiErrorMessage(err, 'No se pudieron cargar las golden offers'));
    }
  }, [canManage]);

  useEffect(() => { load(); }, [load]);

  const remove = async () => {
    if (!deleting) return;
    setRemoving(true);
    try {
      await goldenOffersService.remove(deleting.id);
      setOffers((prev) => (prev ?? []).filter((offer) => offer.id !== deleting.id));
      toast.success(`Golden offer «${deleting.name}» eliminada`);
      setDeleting(null);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'No se pudo eliminar la golden offer'));
    } finally {
      setRemoving(false);
    }
  };

  // Quien no administra y no tiene ofertas que ver no necesita la sección.
  if (!canManage && offers !== null && offers.length === 0) return null;

  return (
    <section className="gof-panel" aria-labelledby="gof-panel-title" data-testid="golden-offers-panel">
      <div className="gof-panel__head">
        <div>
          <h2 id="gof-panel-title" className="gof-panel__title">
            <Gift size={18} aria-hidden="true" /> Golden offers
          </h2>
          <p className="gof__hint">
            Servicios que se venden juntos, con uno de regalo. Las vende el personal de cabina desde la cita, con el paciente en atención.
          </p>
        </div>
        {canManage && (
          <button type="button" className="pkg-action-btn" data-testid="golden-offer-new" onClick={() => setForm({ offer: null })}>
            <Plus size={14} aria-hidden="true" /> Nueva golden offer
          </button>
        )}
      </div>

      {loadError && (
        <div className="alert alert-error" role="alert">
          {loadError} <button type="button" className="pkg-action-btn" onClick={load}>Reintentar</button>
        </div>
      )}
      {!offers && !loadError && <p className="gof__muted">Cargando golden offers…</p>}
      {offers && offers.length === 0 && (
        <p className="gof__muted" data-testid="golden-offers-empty">
          Todavía no hay ninguna. Cree la primera con «Nueva golden offer».
        </p>
      )}

      {offers && offers.length > 0 && (
        <ul className="gof-panel__list">
          {offers.map((offer) => (
            <li key={offer.id} className={`gof-card${offer.isActive ? '' : ' gof-card--off'}`} data-testid="golden-offer-card">
              <div className="gof-card__head">
                <span className="gof-card__name">{offer.name}</span>
                <span className={offer.isActive ? 'badge badge-success' : 'badge badge-error'}>
                  {offer.isActive ? 'Activa' : 'Pausada'}
                </span>
              </div>
              <ul className="gof-card__items">
                {offer.items.map((item) => (
                  <li key={item.id}>
                    <span>{item.serviceName} · {item.packageLabel}</span>
                    {item.isGift ? (
                      <span className="gift-badge"><Gift size={12} aria-hidden="true" /> Regalo · vale {formatSoles(item.listPrice)}</span>
                    ) : (
                      <span className="gof__item-price">{formatSoles(item.price)}</span>
                    )}
                  </li>
                ))}
              </ul>
              <dl className="gof-card__facts">
                <div><dt>Precio</dt><dd>{formatSoles(offer.price)}</dd></div>
                <div><dt>Separación mínima</dt><dd>{formatSoles(offer.minReservation)}</dd></div>
                <div><dt>Comisión a repartir</dt><dd>{formatSoles(offer.commissionTotal)}</dd></div>
              </dl>
              {canManage && (
                <div className="gof-card__actions">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ offer })}>Editar</button>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => setDeleting(offer)}>Eliminar</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <GoldenOfferFormModal
        isOpen={!!form}
        offer={form?.offer ?? null}
        services={services}
        onClose={() => setForm(null)}
        onSaved={(saved, created) => {
          setOffers((prev) => (created ? [...(prev ?? []), saved] : (prev ?? []).map((offer) => (offer.id === saved.id ? saved : offer))));
          toast.success(created ? `Golden offer «${saved.name}» creada` : `Golden offer «${saved.name}» actualizada`);
          setForm(null);
        }}
      />

      <ConfirmModal
        isOpen={!!deleting}
        title="Eliminar golden offer"
        message={<>¿Eliminar <strong>{deleting?.name}</strong>? El personal de cabina ya no podrá venderla.</>}
        details="Las ventas ya hechas no cambian: sus tratamientos, pagos y comisiones siguen como están."
        confirmLabel="Eliminar"
        variant="danger"
        loading={removing}
        loadingLabel="Eliminando…"
        onConfirm={remove}
        onCancel={() => setDeleting(null)}
      />
    </section>
  );
};
