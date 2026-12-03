import React from 'react';
import { PackageGroup } from '../utils/packageSimulation';
import { ServiceIcon } from '../utils/serviceIcons';

interface PackageGroupViewProps {
  packageGroups: PackageGroup[];
  services: Array<{ id: string; price: number }>;
  onRemoveSession: (originalIndex: number) => void;
  onUpdatePackagePrice?: (tempPackageId: string, newPrice: number) => void;
  readOnly?: boolean;
  /** Acción opcional al pie de cada tratamiento (p. ej. «Cambiar paquete» en el detalle de la cita). */
  renderGroupAction?: (packageGroup: PackageGroup) => React.ReactNode;
  /** Nota opcional bajo el encabezado de cada tratamiento (p. ej. «Venta en cabina»). */
  renderGroupNote?: (packageGroup: PackageGroup) => React.ReactNode;
}

export const PackageGroupView: React.FC<PackageGroupViewProps> = ({
  packageGroups,
  services,
  onRemoveSession,
  onUpdatePackagePrice,
  readOnly = false,
  renderGroupAction,
  renderGroupNote,
}) => {
  if (packageGroups.length === 0) return null;

  return (
    <div className="services-list">
      {packageGroups.map((packageGroup) => (
        <PackageGroupCard
          key={packageGroup.id}
          packageGroup={packageGroup}
          services={services}
          onRemoveSession={onRemoveSession}
          onUpdatePackagePrice={onUpdatePackagePrice}
          readOnly={readOnly}
          action={renderGroupAction?.(packageGroup)}
          note={renderGroupNote?.(packageGroup)}
        />
      ))}
    </div>
  );
};

const PackageGroupCard: React.FC<{
  packageGroup: PackageGroup;
  services: Array<{ id: string; price: number }>;
  onRemoveSession: (originalIndex: number) => void;
  onUpdatePackagePrice?: (tempPackageId: string, newPrice: number) => void;
  readOnly?: boolean;
  action?: React.ReactNode;
  note?: React.ReactNode;
}> = ({ packageGroup, services, onRemoveSession, onUpdatePackagePrice, readOnly = false, action, note }) => {
  const isNewPackage = packageGroup.type === 'new';
  const service = services.find((s) => s.id === packageGroup.servicePackageId);

  return (
    <div className="pkg-group">
      <PackageHeader
        serviceName={packageGroup.serviceName}
        isNewPackage={isNewPackage}
        sessionCount={packageGroup.sessions.length}
        totalSessions={packageGroup.totalSessions}
        completedSessions={packageGroup.completedSessions}
        scheduledElsewhere={packageGroup.scheduledElsewhere}
        hasPendingReservations={packageGroup.hasPendingReservations}
        orderCreatedAt={packageGroup.orderCreatedAt}
        finalPrice={packageGroup.finalPrice}
        basePrice={service?.price}
        tempPackageId={packageGroup.id}
        onUpdatePrice={onUpdatePackagePrice}
        readOnly={readOnly || !!packageGroup.hasPaymentOrder}
        isPaymentOrderPaid={packageGroup.isPaymentOrderPaid}
      />
      {note && <div className="pkg-group__note">{note}</div>}
      <div className="pkg-sessions">
        {packageGroup.sessions.map((session, idx) => (
          <SessionItem
            key={session.originalIndex}
            session={session}
            service={service}
            serviceName={packageGroup.serviceName}
            isLastInGroup={idx === packageGroup.sessions.length - 1}
            totalSessions={packageGroup.totalSessions}
            onRemove={() => onRemoveSession(session.originalIndex)}
            readOnly={readOnly}
          />
        ))}
      </div>
      {action && <div className="pkg-group__action" style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 10px 10px' }}>{action}</div>}
    </div>
  );
};

const PackageHeader: React.FC<{
  serviceName: string;
  isNewPackage: boolean;
  sessionCount: number;
  totalSessions: number;
  completedSessions?: number;
  scheduledElsewhere?: number;
  hasPendingReservations?: boolean;
  orderCreatedAt?: string;
  finalPrice?: number;
  basePrice?: number;
  tempPackageId?: string;
  onUpdatePrice?: (tempPackageId: string, newPrice: number) => void;
  readOnly?: boolean;
  isPaymentOrderPaid?: boolean;
}> = ({
  serviceName, isNewPackage, sessionCount, totalSessions,
  completedSessions = 0, scheduledElsewhere,
  hasPendingReservations = false,
  orderCreatedAt, finalPrice, basePrice, tempPackageId, onUpdatePrice,
  readOnly = false, isPaymentOrderPaid = false,
}) => {
  const [isEditingPrice, setIsEditingPrice] = React.useState(false);
  const [priceError, setPriceError] = React.useState<string | null>(null);
  const [editedPrice, setEditedPrice] = React.useState(
    finalPrice?.toString() || basePrice?.toString() || '0'
  );

  React.useEffect(() => {
    setEditedPrice(finalPrice?.toString() || basePrice?.toString() || '0');
  }, [finalPrice, basePrice]);

  const handleSave = () => {
    const val = parseFloat(editedPrice);
    if (isNaN(val) || val < 0) {
      setPriceError('Ingrese un precio de 0 o más');
      return;
    }
    // El precio pactado es un descuento: nunca más que el de lista (el API lo rechaza).
    if (basePrice !== undefined && val > basePrice) {
      setPriceError(`No puede ser mayor que el de lista (S/. ${basePrice.toFixed(2)})`);
      return;
    }
    if (tempPackageId && onUpdatePrice) {
      onUpdatePrice(tempPackageId, val);
      setPriceError(null);
      setIsEditingPrice(false);
    }
  };

  const handleCancel = () => {
    setEditedPrice(finalPrice?.toString() || basePrice?.toString() || '0');
    setPriceError(null);
    setIsEditingPrice(false);
  };

  const discount = basePrice && finalPrice ? ((basePrice - finalPrice) / basePrice) * 100 : 0;
  const hasDiscount = Math.abs(discount) > 0.01;

  return (
    <div className={`pkg-header ${isNewPackage && !readOnly ? 'pkg-header--new' : ''}`}>
      <div className="pkg-header__left">
        <span className="pkg-header__name">{serviceName}</span>

        {/* Precio */}
        {!readOnly && isEditingPrice ? (
          <div className="pkg-price-edit">
            <input
              className="pkg-price-edit__input"
              type="number"
              value={editedPrice}
              onChange={(e) => { setEditedPrice(e.target.value); setPriceError(null); }}
              step="0.01"
              min="0"
              max={basePrice}
              aria-invalid={priceError ? true : undefined}
              title={priceError ?? undefined}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSave();
                if (e.key === 'Escape') handleCancel();
              }}
            />
            <button className="pkg-price-btn pkg-price-btn--save" onClick={handleSave} title="Guardar">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5"/>
              </svg>
            </button>
            <button className="pkg-price-btn pkg-price-btn--cancel" onClick={handleCancel} title="Cancelar">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <path d="M18 6L6 18M6 6l12 12"/>
              </svg>
            </button>
            {priceError && (
              <span className="input-error-message" role="alert">{priceError}</span>
            )}
          </div>
        ) : (finalPrice !== undefined || basePrice !== undefined) ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-xs)', flexWrap: 'wrap' }}>
            <span className="pkg-header__price">
              S/. {Number(finalPrice ?? basePrice).toFixed(2)}
            </span>
            {!readOnly && onUpdatePrice && (
              <>
                <button className="pkg-price-btn pkg-price-btn--edit" onClick={() => setIsEditingPrice(true)} title="Editar precio">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>
                  </svg>
                </button>
                {hasDiscount && tempPackageId && (
                  <button
                    className="pkg-price-btn pkg-price-btn--restore"
                    title="Restaurar precio de lista"
                    onClick={() => {
                      if (basePrice && tempPackageId && onUpdatePrice) {
                        onUpdatePrice(tempPackageId, basePrice);
                        setEditedPrice(basePrice.toString());
                      }
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8"/>
                      <path d="M3 3v5h5"/>
                    </svg>
                  </button>
                )}
              </>
            )}
            {hasDiscount && (
              <span className={`pkg-header__badge ${discount > 0 ? 'pkg-header__badge--discount' : 'pkg-header__badge--increase'}`}>
                {discount > 0 ? `${discount.toFixed(0)}% OFF` : `+${Math.abs(discount).toFixed(0)}%`}
              </span>
            )}
            {isPaymentOrderPaid && (
              <span className="pkg-header__badge" style={{ background: 'var(--color-success-alpha-10)', color: 'var(--color-success-dark)', border: '1px solid var(--color-success)', fontSize: 10 }}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline', marginRight: 3, verticalAlign: 'middle' }}>
                  <path d="M20 6L9 17l-5-5"/>
                </svg>
                Con Orden de Pago
              </span>
            )}
            {readOnly && !isPaymentOrderPaid && !isNewPackage && (
              <span className="pkg-header__badge" style={{ background: 'var(--color-warning-alpha-10)', color: 'var(--color-warning-dark)', border: '1px solid var(--color-warning)', fontSize: 10 }}>
                Orden de Pago pendiente
              </span>
            )}
          </div>
        ) : null}

        {/* Badges de tipo */}
        {!readOnly && isNewPackage && (
          <span className="pkg-header__badge pkg-header__badge--new">Paquete Nuevo</span>
        )}
        {!readOnly && !isNewPackage && (
          <>
            <span className="pkg-header__badge pkg-header__badge--existing">Paquete Existente</span>
            {orderCreatedAt && (
              <span className="pkg-header__meta">
                Creado {new Date(orderCreatedAt).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' })}
              </span>
            )}
          </>
        )}
        {hasPendingReservations && (
          <span className="pkg-header__badge pkg-header__badge--warning">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline', marginRight: 3, verticalAlign: 'middle' }}>
              <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
            Reservas pendientes
          </span>
        )}
      </div>

      <div className="pkg-header__right">
        {!isNewPackage && completedSessions > 0 && (
          <span className="pkg-header__attended">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline', marginRight: 3, verticalAlign: 'middle' }}>
              <path d="M20 6L9 17l-5-5"/>
            </svg>
            {completedSessions} atendida{completedSessions > 1 ? 's' : ''}
          </span>
        )}
        <span className="pkg-header__counter">
          {(scheduledElsewhere ?? completedSessions) + sessionCount} de {totalSessions}
        </span>
      </div>
    </div>
  );
};

const SessionItem: React.FC<{
  session: any;
  service: any;
  serviceName: string;
  isLastInGroup: boolean;
  totalSessions: number;
  onRemove: () => void;
  readOnly?: boolean;
}> = ({ session, serviceName, totalSessions, onRemove, readOnly = false }) => {
  const isNew = session.isNew && !readOnly;
  const isDel = session.markedForDeletion && !readOnly;

  const cls = isDel ? 'pkg-session pkg-session--deleting' : isNew ? 'pkg-session pkg-session--new' : 'pkg-session';

  return (
    <div className={cls}>
      {isNew && (
        <div className="pkg-session__abs-badge pkg-session__abs-badge--add">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
          </svg>
          Por Agregar
        </div>
      )}
      {isDel && (
        <div className="pkg-session__abs-badge pkg-session__abs-badge--del">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
          </svg>
          Por Eliminar
        </div>
      )}

      <div className="pkg-session__inner">
        <div className="pkg-session__icon">
          <ServiceIcon serviceName={serviceName} size={18} color="currentColor" />
        </div>
        <div>
          <p className="pkg-session__name">Sesión {session.calculatedSessionNumber}</p>
          <span className="pkg-session__chip">{session.calculatedSessionNumber} de {totalSessions}</span>
        </div>
      </div>

      {!readOnly && (
        <button
          type="button"
          onClick={onRemove}
          className={isDel ? 'pkg-session__restore-btn' : 'pkg-session__remove-btn'}
        >
          {isDel ? (
            <>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8"/><path d="M3 3v5h5"/>
              </svg>
              Restaurar
            </>
          ) : (
            <>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 6L6 18M6 6l12 12"/>
              </svg>
              Quitar
            </>
          )}
        </button>
      )}
    </div>
  );
};
