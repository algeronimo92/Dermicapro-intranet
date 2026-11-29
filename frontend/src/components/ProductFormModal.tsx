import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Camera, ImageUp, X } from 'lucide-react';
import { Modal } from './Modal';
import { CameraCaptureModal } from './CameraCaptureModal';
import { isTouchDevice } from '../utils/device';
import { Select } from './Select';
import {
  KIND_LABELS,
  apiErrorMessage,
  categoryOptions,
  inventoryService,
  Product,
  ProductCategory,
  ProductKind,
} from '../services/inventory.service';
import { notifyInventoryChanged } from '../services/notifications.service';
import { findSimilarProducts } from './inventory/ProductSimilarity';
import '../styles/inventory-returns.css';

interface ProductFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (product: Product) => void;
  product?: Product | null;
  brands?: string[];
  /** Al crear desde una compra: el nombre que se buscó y no se encontró. */
  initialName?: string;
  /**
   * Catálogo con el que comparar para avisar de un posible duplicado. Si no
   * viene, el modal carga todos los productos (también los inactivos) al crear.
   */
  similarProducts?: Product[];
}

/** Todo el catálogo, activos e inactivos (un inactivo se reactiva en vez de crear otro). */
async function loadCatalog(): Promise<Product[]> {
  const byId = new Map<string, Product>();
  for (let page = 1; ; page++) {
    const res = await inventoryService.getProducts({ page, limit: 100, includeInactive: true });
    for (const product of res.data) byId.set(product.id, product);
    if (page >= res.totalPages) return [...byId.values()];
  }
}

const KIND_OPTIONS = Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }));

const EMPTY_FORM = {
  name: '',
  brand: '',
  kind: 'retail' as ProductKind,
  category: 'other' as ProductCategory,
  presentation: '',
  salePrice: '',
  minStock: '2',
  targetStock: '',
  barcode: '',
  isActive: true,
};

const PHOTO_TYPES = 'image/jpeg,image/png,image/webp';


export const ProductFormModal: React.FC<ProductFormModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  product,
  brands = [],
  initialName = '',
  similarProducts,
}) => {
  const isEdit = !!product;
  const fid = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Producto ya creado en este modal cuando la foto falló después: los
  // reintentos lo actualizan en vez de crear un duplicado.
  const [created, setCreated] = useState<Product | null>(null);

  // Al abrir (o si cambia el producto abierto) el formulario vuelve a empezar.
  // Se hace durante el render, no en un efecto, para no pintar un instante el
  // formulario anterior.
  const openFor = isOpen ? (product ?? 'new') : null;
  const [openedFor, setOpenedFor] = useState<Product | 'new' | null>(null);
  if (openFor !== openedFor) {
    setOpenedFor(openFor);
    if (openFor !== null) resetForm();
  }

  function resetForm() {
    setError(null);
    setCreated(null);
    setPhoto(null);
    setPreview(product?.photoUrl ?? null);
    setForm(product ? {
      name: product.name,
      brand: product.brand ?? '',
      kind: product.kind,
      category: product.category,
      presentation: product.presentation ?? '',
      salePrice: product.salePrice === null ? '' : String(Number(product.salePrice)),
      minStock: String(product.minStock),
      targetStock: product.targetStock === null ? '' : String(product.targetStock),
      barcode: product.barcode ?? '',
      isActive: product.isActive,
    } : { ...EMPTY_FORM, name: initialName });
  }

  // Sólo al crear y si la página no pasó su lista: así se avisa de un posible
  // duplicado. Si falla, el formulario sigue igual (es sólo un aviso).
  useEffect(() => {
    if (!isOpen || product || similarProducts) return;
    let cancelled = false;
    loadCatalog().then(list => { if (!cancelled) setCatalog(list); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [isOpen, product, similarProducts]);

  const similar = useMemo(() => {
    // Al editar, sólo si cambió el nombre (si no, avisaría de lo que ya existía).
    if (product && form.name.trim() === product.name) return [];
    return findSimilarProducts(
      { name: form.name, brand: form.brand, presentation: form.presentation, barcode: form.barcode },
      similarProducts ?? catalog,
      product?.id ?? created?.id,
    );
  }, [form.name, form.brand, form.presentation, form.barcode, similarProducts, catalog, product, created]);

  // El error se ve junto al botón: en celular el formulario es más alto que la pantalla.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [error]);

  // Libera la URL temporal de la vista previa cuando cambia la foto.
  useEffect(() => () => {
    if (preview?.startsWith('blob:')) URL.revokeObjectURL(preview);
  }, [preview]);

  const set = (field: keyof typeof EMPTY_FORM) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm(f => ({ ...f, [field]: e.target.value }));

  // Al cambiar el tipo, la categoría anterior deja de valer: vuelve a «Otros».
  const setKind = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const kind = e.target.value as ProductKind;
    setForm(f => ({
      ...f,
      kind,
      category: categoryOptions(kind).some(o => o.value === f.category) ? f.category : 'other',
    }));
  };

  const applyPhoto = (file: File) => {
    setPhoto(file);
    setPreview(URL.createObjectURL(file));
  };

  const handlePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite volver a elegir el mismo archivo
    if (file) applyPhoto(file);
  };

  const removePhoto = () => {
    setPhoto(null);
    setPreview(product?.photoUrl ?? null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const salePrice = form.salePrice.trim() === '' ? null : Number(form.salePrice);
    const minStock = Number(form.minStock);
    const targetStock = form.targetStock.trim() === '' ? null : Number(form.targetStock);
    if (!form.name.trim()) return setError('El nombre es requerido');
    if (salePrice !== null && (!Number.isFinite(salePrice) || salePrice < 0)) {
      return setError('Ingresa un precio de venta válido o déjalo vacío');
    }
    if (!Number.isInteger(minStock) || minStock < 0) return setError('El stock mínimo debe ser un entero ≥ 0');
    if (targetStock !== null && (!Number.isInteger(targetStock) || targetStock < minStock)) {
      return setError('El stock objetivo debe ser un entero mayor o igual al mínimo');
    }

    const payload = {
      name: form.name.trim(),
      brand: form.brand.trim() || null,
      kind: form.kind,
      category: form.category,
      presentation: form.presentation.trim() || null,
      salePrice,
      minStock,
      targetStock,
      barcode: form.barcode.trim() || null,
      isActive: form.isActive,
    };

    setSaving(true);
    let saved: Product | null = null;
    try {
      const existing = product ?? created;
      saved = existing
        ? await inventoryService.updateProduct(existing.id, payload)
        : await inventoryService.createProduct(payload);
      notifyInventoryChanged();
      if (photo) saved = await inventoryService.uploadPhoto(saved.id, photo);
      onSaved(saved);
      onClose();
    } catch (err) {
      const message = apiErrorMessage(err, 'No se pudo guardar el producto');
      if (!isEdit && saved) {
        // El producto se guardó pero la foto no.
        setCreated(saved);
        setError(`El producto se creó, pero la foto no se pudo subir: ${message}. Puedes reintentar o cerrar y agregarla después.`);
      } else {
        setError(message);
      }
    } finally {
      setSaving(false);
    }
  };

  // Si el producto quedó creado sin foto, cerrar igual lo entrega a la página.
  const handleClose = () => {
    if (created) onSaved(created);
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title={isEdit ? 'Editar producto' : 'Nuevo producto'} size="medium">
      <form onSubmit={handleSubmit}>

        <div className="product-form">
          <div className="product-form__photo-block">
            <div className="product-form__photo">
              {preview ? <img src={preview} alt="Foto del producto" /> : <span>Sin foto</span>}
              {photo && (
                <button type="button" className="product-form__photo-clear" onClick={removePhoto} aria-label="Quitar la foto nueva">
                  <X size={14} />
                </button>
              )}
            </div>
            <div className="product-form__photo-actions">
              <label className="product-form__photo-btn">
                <ImageUp size={16} aria-hidden /> Subir foto
                <input type="file" accept={PHOTO_TYPES} onChange={handlePhoto} hidden />
              </label>
              {isTouchDevice() ? (
                <label className="product-form__photo-btn">
                  <Camera size={16} aria-hidden /> Tomar foto
                  <input type="file" accept={PHOTO_TYPES} capture="environment" onChange={handlePhoto} hidden />
                </label>
              ) : (
                <button type="button" className="product-form__photo-btn" onClick={() => setCameraOpen(true)}>
                  <Camera size={16} aria-hidden /> Tomar foto
                </button>
              )}
            </div>
          </div>

          <div className="product-form__fields">
            <div>
              <label className="field-label" htmlFor={`${fid}-name`}>Nombre *</label>
              <input
                id={`${fid}-name`} type="text" value={form.name} onChange={set('name')}
                placeholder="Ej: Cicalfate+ Crema reparadora"
                className="filter-select-modern" style={{ width: '100%' }} maxLength={150}
                aria-describedby={similar.length ? `${fid}-similar` : undefined}
              />
              {similar.length > 0 && (
                <div id={`${fid}-similar`} className="product-similar" role="status">
                  <strong>Ya hay productos parecidos:</strong>
                  <ul>
                    {similar.map(p => (
                      <li key={p.id}>
                        {p.name}
                        {[p.brand, p.presentation].filter(Boolean).length > 0 && (
                          <span className="text-secondary"> · {[p.brand, p.presentation].filter(Boolean).join(' · ')}</span>
                        )}
                        {!p.isActive && <span className="product-similar__inactive"> (inactivo: puedes reactivarlo desde su ficha)</span>}
                      </li>
                    ))}
                  </ul>
                  <span className="product-similar__hint">
                    {isEdit ? 'Revisa que no sea el mismo producto.' : 'Si es el mismo, cierra y elígelo de la lista en vez de crear otro.'}
                  </span>
                </div>
              )}
            </div>
            <div className="product-form__row">
              <div>
                <label className="field-label" htmlFor={`${fid}-brand`}>Marca</label>
                <input
                  id={`${fid}-brand`} type="text" value={form.brand} onChange={set('brand')}
                  placeholder="Ej: Avène" list={`${fid}-brands`}
                  className="filter-select-modern" style={{ width: '100%' }} maxLength={80}
                />
                <datalist id={`${fid}-brands`}>
                  {brands.map(b => <option key={b} value={b} />)}
                </datalist>
              </div>
              <div>
                <label className="field-label" htmlFor={`${fid}-presentation`}>Presentación</label>
                <input
                  id={`${fid}-presentation`} type="text" value={form.presentation} onChange={set('presentation')}
                  placeholder="Ej: 50 ml, 40 g, Talla M"
                  className="filter-select-modern" style={{ width: '100%' }} maxLength={60}
                />
              </div>
            </div>
            <div className="product-form__row">
              <Select
                label="Tipo"
                options={KIND_OPTIONS}
                value={form.kind}
                onChange={setKind}
              />
              <Select
                label="Categoría"
                options={categoryOptions(form.kind)}
                value={form.category}
                onChange={set('category')}
              />
            </div>
          </div>
        </div>

        <div className="product-form__row product-form__row--3" style={{ marginTop: 'var(--spacing-md)' }}>
          <div>
            <label className="field-label" htmlFor={`${fid}-price`}>Precio de venta (S/)</label>
            <input
              id={`${fid}-price`} type="number" min="0" step="0.01" value={form.salePrice} onChange={set('salePrice')}
              className="filter-select-modern" style={{ width: '100%' }} placeholder="Opcional"
            />
          </div>
          <div>
            <label className="field-label" htmlFor={`${fid}-min`}>Stock mínimo (alerta)</label>
            <input
              id={`${fid}-min`} type="number" min="0" step="1" value={form.minStock} onChange={set('minStock')}
              className="filter-select-modern" style={{ width: '100%' }}
            />
          </div>
          <div>
            <label className="field-label" htmlFor={`${fid}-target`}>Stock objetivo</label>
            <input
              id={`${fid}-target`} type="number" min="0" step="1" value={form.targetStock} onChange={set('targetStock')}
              className="filter-select-modern" style={{ width: '100%' }} placeholder="Opcional"
            />
          </div>
        </div>
        <p className="product-form__hint">
          Con stock igual o menor al mínimo aparece en la lista de compras. El objetivo es hasta cuánto conviene reponer (referencia).
        </p>

        {isEdit ? (
          <div style={{ marginTop: 'var(--spacing-md)' }}>
            <span className="field-label">Stock en el sistema</span>
            <div className="product-form__readonly">{product!.stock} und.</div>
          </div>
        ) : (
          <p className="product-form__hint">
            El producto se crea con stock 0: las unidades las suma la compra donde lo registras.
          </p>
        )}

        <div style={{ marginTop: 'var(--spacing-md)' }}>
          <label className="field-label" htmlFor={`${fid}-barcode`}>Código de barras (opcional)</label>
          <input
            id={`${fid}-barcode`} type="text" value={form.barcode} onChange={set('barcode')}
            className="filter-select-modern" style={{ width: '100%' }} maxLength={64}
          />
        </div>

        {isEdit && (
          <>
            <p className="product-form__hint">
              El stock no se edita aquí: cambia con las compras, las devoluciones al proveedor y los conteos de inventario.
            </p>
            <label className="checkbox-modern" style={{ cursor: 'pointer', marginTop: 'var(--spacing-sm)' }}>
              <input
                type="checkbox" checked={form.isActive}
                onChange={(e) => setForm(f => ({ ...f, isActive: e.target.checked }))}
              />
              <span className="checkbox-custom" />
              <span style={{ fontSize: 'var(--font-size-sm)' }}>Producto activo</span>
            </label>
          </>
        )}

        {error && (
          <div ref={errorRef} className="alert alert-error product-form__error" role="alert">{error}</div>
        )}

        <div className="modal-actions product-form__actions">
          <button type="button" className="action-btn secondary" onClick={handleClose} disabled={saving}>
            Cancelar
          </button>
          <button type="submit" className="action-btn primary" disabled={saving}>
            {saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear producto'}
          </button>
        </div>
      </form>

      <CameraCaptureModal
        isOpen={cameraOpen}
        title="Tomar foto del producto"
        filePrefix="producto"
        onClose={() => setCameraOpen(false)}
        onCapture={(file) => { applyPhoto(file); setCameraOpen(false); }}
      />
    </Modal>
  );
};
