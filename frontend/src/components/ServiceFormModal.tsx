import React, { useState, useEffect } from 'react';
import { Service } from '../types';
import { servicesService } from '../services/services.service';
import { Modal } from './Modal';

interface ServiceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (service: Service) => void;
  serviceId?: string;
}

const EMPTY_FORM = {
  name: '',
  description: '',
  unitPrice: '',
  isActive: true,
};

export const ServiceFormModal: React.FC<ServiceFormModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  serviceId,
}) => {
  const isEdit = !!serviceId;
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen && isEdit && serviceId) {
      loadService(serviceId);
    }
    if (!isOpen) {
      setForm(EMPTY_FORM);
      setError('');
    }
  }, [isOpen, serviceId]);

  const loadService = async (id: string) => {
    try {
      setLoadingData(true);
      const service = await servicesService.getService(id);
      setForm({
        name: service.name,
        description: service.description || '',
        unitPrice: service.unitPrice !== null && service.unitPrice !== undefined
          ? service.unitPrice.toString()
          : '',
        isActive: service.isActive,
      });
    } catch {
      setError('Error al cargar el servicio');
    } finally {
      setLoadingData(false);
    }
  };

  const validate = (): boolean => {
    if (!form.name.trim()) { setError('El nombre es requerido'); return false; }
    const unitPrice = parseFloat(form.unitPrice);
    if (form.unitPrice.trim() === '' || isNaN(unitPrice) || unitPrice < 0) {
      setError('Indique el precio por sesión sin descuento');
      return false;
    }
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!validate()) return;

    try {
      setLoading(true);
      const data = {
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        unitPrice: parseFloat(form.unitPrice),
        isActive: form.isActive,
      };

      const saved = isEdit && serviceId
        ? await servicesService.updateService(serviceId, data)
        : await servicesService.createService(data);

      onClose();
      onSaved(saved);
    } catch (err: any) {
      setError(err.response?.data?.message || `Error al ${isEdit ? 'actualizar' : 'crear'} servicio`);
    } finally {
      setLoading(false);
    }
  };

  const set = (field: keyof typeof EMPTY_FORM) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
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
      title={isEdit ? 'Editar Servicio' : 'Nuevo Servicio'}
      size="medium"
    >
      {loadingData ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--spacing-xl)' }}>
          <div className="spinner" />
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          {error && (
            <div className="alert alert-error" style={{ marginBottom: 'var(--spacing-md)' }}>
              {error}
            </div>
          )}

          <div style={{ display: 'grid', gap: 'var(--spacing-md)' }}>
            {/* Nombre */}
            <div>
              <label className="field-label">Nombre del Servicio *</label>
              <input
                type="text"
                value={form.name}
                onChange={set('name')}
                placeholder="Ej: HIFU, Láser, Depilación"
                className="filter-select-modern"
                style={{ width: '100%' }}
              />
            </div>

            {/* Descripción */}
            <div>
              <label className="field-label">Descripción</label>
              <textarea
                value={form.description}
                onChange={set('description')}
                placeholder="Descripción del servicio (opcional)"
                rows={2}
                className="notes-textarea"
              />
            </div>

            {/* Precio de una sesión suelta: es del servicio, no de cada paquete */}
            <div>
              <label className="field-label" htmlFor="service-unit-price">Precio por sesión sin descuento (S/) *</label>
              <input
                id="service-unit-price"
                type="number"
                step="0.01"
                min="0"
                value={form.unitPrice}
                onChange={set('unitPrice')}
                placeholder="0.00"
                className="filter-select-modern"
                style={{ width: '100%' }}
              />
              <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)', marginTop: 4, marginBottom: 0 }}>
                Lo que cuesta una sesión comprada sola. Ningún paquete de este servicio puede costar más que
                sus sesiones a este precio, y si un paciente deja el tratamiento a medias, las sesiones que
                se hizo se cobran a este precio.
                {isEdit && ' Cambiarlo no afecta a los paquetes ya vendidos.'}
              </p>
            </div>

            <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', margin: 0 }}>
              El precio de venta y la comisión se definen en cada paquete del servicio.
            </p>

            {/* Activo */}
            <label className="checkbox-modern" style={{ alignSelf: 'start' }}>
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={set('isActive')}
              />
              <span className="checkbox-custom" />
              <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)', fontWeight: 'var(--font-weight-medium)' }}>
                Servicio activo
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
              disabled={loading}
            >
              {loading ? 'Guardando...' : isEdit ? 'Actualizar Servicio' : 'Crear Servicio'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};
