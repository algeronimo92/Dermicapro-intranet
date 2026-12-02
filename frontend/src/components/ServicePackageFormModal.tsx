import React, { useState, useEffect } from 'react';
import { Service, ServicePackage } from '../types';
import { servicesService } from '../services/services.service';
import { Modal } from './Modal';
import { formatSoles, packagePriceError, savingsSummary } from '../utils/packagePricing';

interface ServicePackageFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (servicePackage: ServicePackage) => void;
  service: Service | null;
  editingPackage?: ServicePackage | null;
}

const EMPTY_FORM = {
  sessions: '1',
  price: '',
  label: '',
  commissionType: 'percentage' as 'percentage' | 'fixed',
  commissionRate: '',
  commissionFixedAmount: '',
  isActive: true,
};

/** Un campo de número escrito y válido (0 cuenta; vacío no). */
const typedAmount = (value: string): number | null => {
  if (value.trim() === '') return null;
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

export const ServicePackageFormModal: React.FC<ServicePackageFormModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  service,
  editingPackage,
}) => {
  const isEdit = !!editingPackage;
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen && editingPackage) {
      setForm({
        sessions: editingPackage.sessions.toString(),
        price: editingPackage.price.toString(),
        label: editingPackage.label || '',
        commissionType: (editingPackage.commissionType || 'percentage') as 'percentage' | 'fixed',
        // 0 es un valor válido («no paga comisión»): sólo queda vacío si no hay dato.
        commissionRate: editingPackage.commissionRate !== null && editingPackage.commissionRate !== undefined
          ? Number((parseFloat(editingPackage.commissionRate.toString()) * 100).toFixed(2)).toString()
          : '',
        commissionFixedAmount: editingPackage.commissionFixedAmount !== null && editingPackage.commissionFixedAmount !== undefined
          ? editingPackage.commissionFixedAmount.toString()
          : '',
        isActive: editingPackage.isActive,
      });
    }
    if (!isOpen) {
      setForm(EMPTY_FORM);
      setError('');
    }
  }, [isOpen, editingPackage]);

  // El precio de una sesión suelta es del servicio: aquí sólo se muestra.
  const serviceUnitPrice = service?.unitPrice !== null && service?.unitPrice !== undefined
    ? Number(service.unitPrice)
    : null;
  const sessionsNumber = parseInt(form.sessions);
  const priceNumber = parseFloat(form.price);
  const summary = serviceUnitPrice === null
    ? null
    : savingsSummary(sessionsNumber, priceNumber, serviceUnitPrice);

  const commissionRate = typedAmount(form.commissionRate);
  const commissionFixedAmount = typedAmount(form.commissionFixedAmount);
  // Referencia sobre el precio de lista; la comisión real sale del precio final de cada venta.
  const commissionPreview = form.commissionType === 'percentage' && commissionRate !== null
    && commissionRate <= 100 && Number.isFinite(priceNumber) && priceNumber >= 0
    ? `${formatSoles((priceNumber * commissionRate) / 100)} si se vende a ${formatSoles(priceNumber)}. Se calcula sobre el precio final de cada venta.`
    : null;

  const validate = (): boolean => {
    if (isNaN(sessionsNumber) || sessionsNumber < 1) { setError('El número de sesiones debe ser al menos 1'); return false; }
    if (isNaN(priceNumber) || priceNumber < 0) { setError('El precio debe ser un número válido mayor o igual a 0'); return false; }
    const priceError = packagePriceError(sessionsNumber, priceNumber, serviceUnitPrice);
    if (priceError) { setError(priceError); return false; }
    if (form.commissionType === 'percentage') {
      if (commissionRate === null) { setError('Indique el porcentaje de comisión del paquete (0 si no paga comisión)'); return false; }
      if (commissionRate > 100) { setError('El porcentaje de comisión no puede pasar de 100'); return false; }
    } else if (commissionFixedAmount === null) {
      setError('Indique el monto de comisión del paquete (0 si no paga comisión)');
      return false;
    }
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!service) return;
    if (!validate()) return;

    try {
      setLoading(true);
      const data = {
        sessions: sessionsNumber,
        price: priceNumber,
        label: form.label.trim() || undefined,
        isActive: form.isActive,
        commissionType: form.commissionType,
        commissionRate: form.commissionType === 'percentage' ? (commissionRate ?? 0) / 100 : null,
        commissionFixedAmount: form.commissionType === 'fixed' ? commissionFixedAmount : null,
      };

      const saved = isEdit && editingPackage
        ? await servicesService.updatePackage(editingPackage.id, data)
        : await servicesService.createPackage(service.id, data);

      onClose();
      onSaved(saved);
    } catch (err: any) {
      setError(err.response?.data?.message || `Error al ${isEdit ? 'actualizar' : 'crear'} paquete`);
    } finally {
      setLoading(false);
    }
  };

  const set = (field: keyof typeof EMPTY_FORM) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const value = e.target.type === 'checkbox'
        ? (e.target as HTMLInputElement).checked
        : e.target.value;
      setForm(prev => ({ ...prev, [field]: value }));
      if (error) setError('');
    };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEdit ? 'Editar Paquete' : 'Nuevo Paquete'}
      size="medium"
    >
      <form onSubmit={handleSubmit}>
        {service && (
          <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-tertiary)', marginBottom: 'var(--spacing-md)' }}>
            Paquete de <strong>{service.name}</strong>
          </p>
        )}

        {error && (
          <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'grid', gap: 'var(--spacing-md)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--spacing-md)' }}>
            <div>
              <label className="field-label">Número de Sesiones *</label>
              <input
                type="number"
                min="1"
                value={form.sessions}
                onChange={set('sessions')}
                placeholder="1"
                className="filter-select-modern"
                style={{ width: '100%' }}
              />
            </div>
            <div>
              <label className="field-label">Precio (S/) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.price}
                onChange={set('price')}
                placeholder="0.00"
                className="filter-select-modern"
                style={{ width: '100%' }}
              />
            </div>
          </div>

          {serviceUnitPrice === null ? (
            <div className="alert alert-error" role="alert" data-testid="package-missing-unit-price">
              Este servicio todavía no tiene precio por sesión sin descuento. Edite el servicio y complételo antes de guardar sus paquetes.
            </div>
          ) : (
            <div data-testid="package-unit-price">
              <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', margin: 0 }}>
                Sesión suelta sin descuento: <strong>{formatSoles(serviceUnitPrice)}</strong>
                <span style={{ color: 'var(--color-text-tertiary)' }}> · es del servicio y se cambia al editarlo</span>
              </p>
              {summary && (
                <p
                  data-testid="package-savings"
                  style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', marginTop: 'var(--spacing-xs)', marginBottom: 0 }}
                >
                  {summary}
                </p>
              )}
            </div>
          )}

          <div>
            <label className="field-label">Etiqueta</label>
            <input
              type="text"
              value={form.label}
              onChange={set('label')}
              placeholder="Ej: Individual, x6, Paquete Premium"
              className="filter-select-modern"
              style={{ width: '100%' }}
            />
          </div>

          <div style={{
            padding: 'var(--spacing-md)',
            background: 'var(--color-bg-secondary)',
            borderRadius: 'var(--radius-xl)',
            border: '1px solid var(--color-border-secondary)',
          }}>
            <div style={{ fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-primary)', marginBottom: 'var(--spacing-xs)' }}>
              Comisión de este paquete *
            </div>
            <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginTop: 0, marginBottom: 'var(--spacing-md)' }}>
              Lo que gana quien vende este paquete. Cada paquete tiene la suya; escriba 0 si no paga comisión.
            </p>

            <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-md)' }}>
                  {(['percentage', 'fixed'] as const).map((type) => (
                    <label
                      key={type}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)',
                        padding: 'var(--spacing-sm) var(--spacing-md)',
                        border: `2px solid ${form.commissionType === type ? 'var(--color-primary)' : 'var(--color-border-secondary)'}`,
                        borderRadius: 'var(--radius-lg)',
                        background: form.commissionType === type ? 'var(--color-primary-alpha-10)' : 'var(--color-bg-primary)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="radio"
                        name="packageCommissionType"
                        value={type}
                        checked={form.commissionType === type}
                        onChange={set('commissionType')}
                        style={{ accentColor: 'var(--color-primary)' }}
                      />
                      <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: form.commissionType === type ? 'var(--font-weight-semibold)' : 'normal', color: form.commissionType === type ? 'var(--color-primary)' : 'var(--color-text-secondary)' }}>
                        {type === 'percentage' ? 'Porcentaje (%)' : 'Monto Fijo (S/)'}
                      </span>
                    </label>
                  ))}
                </div>

                {form.commissionType === 'percentage' ? (
                  <div>
                    <label className="field-label">Porcentaje de Comisión (%)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="100"
                      value={form.commissionRate}
                      onChange={set('commissionRate')}
                      placeholder="10.00"
                      className="filter-select-modern"
                      style={{ width: '100%' }}
                    />
                    {commissionPreview && (
                      <p
                        data-testid="package-commission-preview"
                        style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginTop: 4, marginBottom: 0 }}
                      >
                        {commissionPreview}
                      </p>
                    )}
                  </div>
                ) : (
                  <div>
                    <label className="field-label">Monto Fijo de Comisión (S/)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.commissionFixedAmount}
                      onChange={set('commissionFixedAmount')}
                      placeholder="50.00"
                      className="filter-select-modern"
                      style={{ width: '100%' }}
                    />
                  </div>
                )}
            </>
          </div>

          <label className="checkbox-modern" style={{ alignSelf: 'start' }}>
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={set('isActive')}
            />
            <span className="checkbox-custom" />
            <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)', fontWeight: 'var(--font-weight-medium)' }}>
              Paquete activo
            </span>
          </label>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="action-btn secondary"
            onClick={onClose}
            disabled={loading}
          >
            Cancelar
          </button>
          <button
            type="submit"
            className="action-btn primary"
            disabled={loading || serviceUnitPrice === null}
          >
            {loading ? 'Guardando...' : isEdit ? 'Actualizar Paquete' : 'Crear Paquete'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
