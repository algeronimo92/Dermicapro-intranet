import React, { useState, useEffect } from 'react';
import { Service, ServicePackage } from '../types';
import { servicesService, ServicePackageFormData } from '../services/services.service';
import { Modal } from './Modal';
import { formatSoles, packagePriceError, savingsSummary } from '../utils/packagePricing';

interface ServicePackageFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (servicePackage: ServicePackage) => void;
  service: Service | null;
  editingPackage?: ServicePackage | null;
}

type CommissionType = 'percentage' | 'fixed';

/** Un cuadro de comisión tal como se escribe en el formulario (porcentaje en %, no en fracción). */
interface CommissionForm {
  type: CommissionType;
  rate: string;
  fixed: string;
}

/**
 * Los tres cuadros de comisión de un paquete. Qué cuadro se aplica lo decide
 * el rol de quien vende: vendedores, o personal de cabina (médico, asistentes
 * y administración), que cobra distinto si cambió el servicio de interés de la
 * cita por este paquete o si lo vendió.
 */
const COMMISSION_TABLES = [
  {
    key: 'sales',
    title: 'Vendedores',
    help: 'Lo que gana la vendedora que separó la cita por este paquete (su servicio de interés).',
    fields: { type: 'commissionType', rate: 'commissionRate', fixed: 'commissionFixedAmount' },
  },
  {
    key: 'cabinChange',
    title: 'Cabina: cambio de servicio',
    help: 'Personal médico, asistentes o administración cambian en cabina el servicio de interés por este paquete. La vendedora también cobra el suyo.',
    fields: { type: 'cabinChangeCommissionType', rate: 'cabinChangeCommissionRate', fixed: 'cabinChangeCommissionFixedAmount' },
  },
  {
    key: 'cabinSale',
    title: 'Cabina: venta',
    help: 'Personal médico, asistentes o administración venden este paquete. Si lo agendan ellos, la cita debe separarse con al menos S/ 30 por paquete; lo que venden el mismo día de la atención no lo necesita.',
    fields: { type: 'cabinSaleCommissionType', rate: 'cabinSaleCommissionRate', fixed: 'cabinSaleCommissionFixedAmount' },
  },
] as const;

type CommissionTableKey = typeof COMMISSION_TABLES[number]['key'];

// Vendedores empieza vacío (hay que decidirlo); cabina, en monto fijo 0 (no paga hasta que se llene).
const EMPTY_COMMISSIONS: Record<CommissionTableKey, CommissionForm> = {
  sales: { type: 'percentage', rate: '', fixed: '' },
  cabinChange: { type: 'fixed', rate: '', fixed: '0' },
  cabinSale: { type: 'fixed', rate: '', fixed: '0' },
};

const EMPTY_FORM = {
  sessions: '1',
  price: '',
  label: '',
  isActive: true,
};

/** El cuadro guardado en el paquete, listo para editar. Sin dato en cabina = monto fijo 0. */
function commissionFormOf(pkg: ServicePackage, table: typeof COMMISSION_TABLES[number]): CommissionForm {
  const type = pkg[table.fields.type];
  const rate = pkg[table.fields.rate];
  const fixed = pkg[table.fields.fixed];
  if (!type && table.key !== 'sales') return EMPTY_COMMISSIONS[table.key];
  return {
    type: (type || 'percentage') as CommissionType,
    // 0 es un valor válido («no paga comisión»): sólo queda vacío si no hay dato.
    rate: rate !== null && rate !== undefined ? Number((parseFloat(rate.toString()) * 100).toFixed(2)).toString() : '',
    fixed: fixed !== null && fixed !== undefined ? fixed.toString() : '',
  };
}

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
  const [commissions, setCommissions] = useState(EMPTY_COMMISSIONS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen && editingPackage) {
      setForm({
        sessions: editingPackage.sessions.toString(),
        price: editingPackage.price.toString(),
        label: editingPackage.label || '',
        isActive: editingPackage.isActive,
      });
      setCommissions({
        sales: commissionFormOf(editingPackage, COMMISSION_TABLES[0]),
        cabinChange: commissionFormOf(editingPackage, COMMISSION_TABLES[1]),
        cabinSale: commissionFormOf(editingPackage, COMMISSION_TABLES[2]),
      });
    }
    if (!isOpen) {
      setForm(EMPTY_FORM);
      setCommissions(EMPTY_COMMISSIONS);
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

  // Referencia sobre el precio de lista; la comisión real sale del precio final de cada venta.
  const commissionPreview = (commission: CommissionForm): string | null => {
    const rate = typedAmount(commission.rate);
    return commission.type === 'percentage' && rate !== null
      && rate <= 100 && Number.isFinite(priceNumber) && priceNumber >= 0
      ? `${formatSoles((priceNumber * rate) / 100)} si se vende a ${formatSoles(priceNumber)}. Se calcula sobre el precio final de cada venta.`
      : null;
  };

  const validate = (): boolean => {
    if (isNaN(sessionsNumber) || sessionsNumber < 1) { setError('El número de sesiones debe ser al menos 1'); return false; }
    if (isNaN(priceNumber) || priceNumber < 0) { setError('El precio debe ser un número válido mayor o igual a 0'); return false; }
    const priceError = packagePriceError(sessionsNumber, priceNumber, serviceUnitPrice);
    if (priceError) { setError(priceError); return false; }
    for (const table of COMMISSION_TABLES) {
      const commission = commissions[table.key];
      const which = `«${table.title}»`;
      if (commission.type === 'percentage') {
        const rate = typedAmount(commission.rate);
        if (rate === null) { setError(`Indique el porcentaje de comisión de ${which} (0 si no paga comisión)`); return false; }
        if (rate > 100) { setError(`El porcentaje de comisión de ${which} no puede pasar de 100`); return false; }
      } else if (typedAmount(commission.fixed) === null) {
        setError(`Indique el monto de comisión de ${which} (0 si no paga comisión)`);
        return false;
      }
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
      // Cada cuadro va completo: tipo y su valor (el otro, vacío).
      const commissionData = Object.fromEntries(COMMISSION_TABLES.flatMap((table) => {
        const commission = commissions[table.key];
        return [
          [table.fields.type, commission.type],
          [table.fields.rate, commission.type === 'percentage' ? (typedAmount(commission.rate) ?? 0) / 100 : null],
          [table.fields.fixed, commission.type === 'fixed' ? typedAmount(commission.fixed) : null],
        ];
      })) as Pick<ServicePackageFormData, typeof COMMISSION_TABLES[number]['fields'][keyof typeof COMMISSION_TABLES[number]['fields']]>;
      const data: ServicePackageFormData = {
        sessions: sessionsNumber,
        price: priceNumber,
        label: form.label.trim() || undefined,
        isActive: form.isActive,
        ...commissionData,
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

  const setCommission = (key: CommissionTableKey, field: keyof CommissionForm) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = e.target;
      setCommissions(prev => ({ ...prev, [key]: { ...prev[key], [field]: value } }));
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

          <div data-testid="package-commissions">
            <div style={{ fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-primary)', marginBottom: 'var(--spacing-xs)' }}>
              Comisiones de este paquete *
            </div>
            <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginTop: 0, marginBottom: 'var(--spacing-md)' }}>
              Cada paquete tiene las suyas, según quién lo vende. Escriba 0 donde no paga comisión.
            </p>

            <div style={{ display: 'grid', gap: 'var(--spacing-md)' }}>
              {COMMISSION_TABLES.map((table) => {
                const commission = commissions[table.key];
                const preview = commissionPreview(commission);
                return (
                  <fieldset
                    key={table.key}
                    data-testid={`package-commission-${table.key}`}
                    style={{
                      margin: 0,
                      padding: 'var(--spacing-md)',
                      background: 'var(--color-bg-secondary)',
                      borderRadius: 'var(--radius-xl)',
                      border: '1px solid var(--color-border-secondary)',
                    }}
                  >
                    <legend style={{ fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', color: 'var(--color-text-primary)', padding: '0 var(--spacing-xs)' }}>
                      {table.title}
                    </legend>
                    <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginTop: 0, marginBottom: 'var(--spacing-sm)' }}>
                      {table.help}
                    </p>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--spacing-sm)', marginBottom: 'var(--spacing-sm)' }}>
                      {(['percentage', 'fixed'] as const).map((type) => (
                        <label
                          key={type}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)',
                            padding: 'var(--spacing-sm) var(--spacing-md)',
                            border: `2px solid ${commission.type === type ? 'var(--color-primary)' : 'var(--color-border-secondary)'}`,
                            borderRadius: 'var(--radius-lg)',
                            background: commission.type === type ? 'var(--color-primary-alpha-10)' : 'var(--color-bg-primary)',
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="radio"
                            name={`packageCommissionType-${table.key}`}
                            value={type}
                            checked={commission.type === type}
                            onChange={setCommission(table.key, 'type')}
                            style={{ accentColor: 'var(--color-primary)' }}
                          />
                          <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: commission.type === type ? 'var(--font-weight-semibold)' : 'normal', color: commission.type === type ? 'var(--color-primary)' : 'var(--color-text-secondary)' }}>
                            {type === 'percentage' ? 'Porcentaje (%)' : 'Monto Fijo (S/)'}
                          </span>
                        </label>
                      ))}
                    </div>

                    {commission.type === 'percentage' ? (
                      <div>
                        <label className="field-label" htmlFor={`package-commission-rate-${table.key}`}>Porcentaje de Comisión (%)</label>
                        <input
                          id={`package-commission-rate-${table.key}`}
                          type="number"
                          step="0.01"
                          min="0"
                          max="100"
                          value={commission.rate}
                          onChange={setCommission(table.key, 'rate')}
                          placeholder="10.00"
                          className="filter-select-modern"
                          style={{ width: '100%' }}
                        />
                        {preview && (
                          <p
                            data-testid={`package-commission-preview-${table.key}`}
                            style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginTop: 4, marginBottom: 0 }}
                          >
                            {preview}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div>
                        <label className="field-label" htmlFor={`package-commission-fixed-${table.key}`}>Monto Fijo de Comisión (S/)</label>
                        <input
                          id={`package-commission-fixed-${table.key}`}
                          type="number"
                          step="0.01"
                          min="0"
                          value={commission.fixed}
                          onChange={setCommission(table.key, 'fixed')}
                          placeholder="50.00"
                          className="filter-select-modern"
                          style={{ width: '100%' }}
                        />
                      </div>
                    )}
                  </fieldset>
                );
              })}
            </div>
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
