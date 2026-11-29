/** Cómo se lee cada valor del historial de cambios de la ficha (se guardan como texto). */
import type { ProductCategory, ProductKind } from '../../services/inventory.service';

// Copias de las etiquetas del servicio: este archivo no importa el servicio en
// tiempo de ejecución (usa import.meta, que las pruebas no cargan).
const KIND: Record<ProductKind, string> = { retail: 'Producto de venta', supply: 'Insumo de clínica' };
const CATEGORY: Record<ProductCategory, string> = {
  sunscreen: 'Protector solar',
  serum: 'Sérum',
  cleanser: 'Limpieza',
  moisturizer: 'Hidratación / reparación',
  accessory: 'Accesorios',
  other: 'Otros',
  disposable: 'Descartables',
  injectable: 'Inyectables',
  disinfection: 'Limpieza y desinfección',
};

export function formatChangeValue(field: string, value: string | null): string {
  if (value === null || value === '') return '—';
  switch (field) {
    case 'isActive': return value === 'true' ? 'Activo' : 'Inactivo';
    case 'kind': return KIND[value as ProductKind] ?? value;
    case 'category': return CATEGORY[value as ProductCategory] ?? value;
    case 'salePrice': {
      const n = Number(value);
      return Number.isFinite(n) ? `S/ ${n.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : value;
    }
    case 'minStock':
    case 'targetStock': return `${value} und.`;
    case 'photoUrl': return 'Foto';
    default: return value;
  }
}

/**
 * Cambios que conviene resaltar: apagan una alerta o sacan el producto del
 * conteo y de la lista de compras.
 */
export function isSensitiveChange(field: string, oldValue: string | null, newValue: string | null): boolean {
  if (field === 'isActive') return newValue === 'false';
  if (field === 'minStock') return Number(newValue ?? 0) < Number(oldValue ?? 0);
  return false;
}
