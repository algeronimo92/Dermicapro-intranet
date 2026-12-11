import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { LowStockIcon } from './LowStockIcon';
import { matchesProductQuery } from '../../utils/productSearch';
import type { Product } from '../../services/inventory.service';
import { productLabel } from './ReportRules';

const MAX_RESULTS = 50;

interface Props {
  products: Product[];
  /** Id elegido; '' = ninguno (o «todos», si allowAll). */
  value: string;
  onChange: (productId: string) => void;
  label: string;
  /** Muestra la opción «Todos los productos» (filtros). */
  allowAll?: boolean;
  className?: string;
  /** Estilo de la etiqueta, para que combine con los demás campos del bloque. */
  labelClassName?: string;
}

/**
 * Buscador de producto: se escribe para filtrar (sin tildes, cada palabra en
 * cualquier campo, código exacto) en vez de recorrer una lista larga.
 */
export function ReportProductSearch({
  products, value, onChange, label, allowAll = false, className = '', labelClassName = 'field-label',
}: Props) {
  const inputId = useId();
  const listId = `${inputId}-list`;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const selected = products.find(p => p.id === value);
  const results = useMemo(
    () => products.filter(p => matchesProductQuery(p, query)).slice(0, MAX_RESULTS),
    [products, query],
  );

  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  // Enter elige la primera coincidencia; Escape cierra sin cambiar.
  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && results[0]) { e.preventDefault(); choose(results[0].id); }
    if (e.key === 'Escape') e.currentTarget.blur();
  };

  const shown = open ? query : selected ? productLabel(selected) : '';

  return (
    <div className={`report-product-search purchase-search ${className}`}>
      <label htmlFor={inputId} className={labelClassName}>{label}</label>
      <input
        id={inputId}
        type="text"
        className="filter-select-modern"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        autoComplete="off"
        placeholder={allowAll ? 'Todos los productos' : 'Buscar por nombre, marca o código…'}
        value={shown}
        onFocus={() => { setQuery(''); setOpen(true); }}
        onBlur={() => setOpen(false)}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleKey}
      />
      {open && (
        <ul id={listId} className="purchase-search__results" role="listbox">
          {allowAll && !query && (
            <li>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); choose(''); }}>
                <span className="purchase-search__name">Todos los productos</span>
              </button>
            </li>
          )}
          {results.length === 0 ? (
            <li className="flow-search__empty">Ningún producto coincide.</li>
          ) : results.map(p => (
            <li key={p.id}>
              {/* onMouseDown: elige antes de que el input pierda el foco y cierre la lista. */}
              <button type="button" onMouseDown={(e) => { e.preventDefault(); choose(p.id); }}>
                <span className="purchase-search__name">{p.name} <LowStockIcon product={p} /></span>
                <span className="purchase-search__meta">
                  {[p.brand, p.presentation].filter(Boolean).join(' · ')} · Stock {p.stock}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
