import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Product } from '../../services/inventory.service';
import { matchesProductQuery } from '../../utils/productSearch';

const MAX_RESULTS = 8;

const productLabel = (p: Pick<Product, 'name' | 'brand' | 'presentation'>) =>
  [p.name, p.brand, p.presentation].filter(Boolean).join(' · ');

interface ProductPickerProps {
  products: Product[];
  value: string; // '' = sin elegir
  onChange: (productId: string) => void;
  /** Los más parecidos, en orden: se muestran primero al abrir sin escribir. */
  candidateIds?: string[];
  /** Ids que conviene marcar (ya están en la compra). */
  markedIds?: Set<string>;
  label: string;
  disabled?: boolean;
}

/**
 * Elegir un producto escribiendo, con sugerencias (marca y presentación a la
 * vista). Reemplaza al desplegable con cientos de productos sin buscador, que
 * en el celular había que deslizar entero.
 */
export function ProductPicker({ products, value, onChange, candidateIds = [], markedIds, label, disabled }: ProductPickerProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = useMemo(() => products.find(p => p.id === value), [products, value]);

  const results = useMemo(() => {
    if (query.trim()) return products.filter(p => matchesProductQuery(p, query)).slice(0, MAX_RESULTS);
    const byId = new Map(products.map(p => [p.id, p]));
    return candidateIds.map(id => byId.get(id)).filter((p): p is Product => Boolean(p)).slice(0, MAX_RESULTS);
  }, [products, query, candidateIds]);

  const pick = (product: Product) => {
    onChange(product.id);
    setOpen(false);
    setQuery('');
  };

  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      setQuery('');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (results.length === 1) pick(results[0]);
    }
  };

  return (
    <div
      className="product-picker purchase-search"
      // Se cierra sólo si el foco sale del buscador y de su lista (con Tab se
      // puede pasar del campo a una sugerencia sin perderla).
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setOpen(false); setQuery(''); } }}
    >
      <div className="product-picker__field">
        <input
          type="text"
          value={open ? query : selected ? productLabel(selected) : ''}
          placeholder={open && selected ? productLabel(selected) : 'Busca el producto…'}
          onFocus={() => { setOpen(true); setQuery(''); }}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onKeyDown={handleKey}
          className="filter-select-modern"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          autoComplete="off"
          disabled={disabled}
        />
        <ChevronDown size={16} aria-hidden className="product-picker__chevron" />
      </div>
      {open && (
        <ul className="purchase-search__results product-picker__results" id={listId}>
          {results.length === 0 && (
            <li className="flow-search__empty">{query.trim() ? 'Ningún producto coincide.' : 'Escribe para buscar.'}</li>
          )}
          {results.map(p => (
            <li key={p.id}>
              {/* onMouseDown sin foco: el campo no lo pierde mientras se toca la sugerencia. */}
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
                <span className="purchase-search__name">{p.name}</span>
                <span className="purchase-search__meta">
                  {[p.brand, p.presentation, `Stock ${p.stock}`].filter(Boolean).join(' · ')}
                  {markedIds?.has(p.id) && ' · ya está en esta compra'}
                  {p.id === value && ' · elegido'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
