import { Package } from 'lucide-react';
import { Modal } from '../Modal';
import type { Product } from '../../services/inventory.service';

interface SimilarProductsModalProps {
  isOpen: boolean;
  /** Lo que se iba a crear (lo escrito en el buscador o la línea de la factura). */
  name: string;
  similar: Product[];
  onPick: (product: Product) => void;
  onCreateNew: () => void;
  onClose: () => void;
}

/**
 * Antes de crear un producto: «¿Es alguno de estos?». Un duplicado no se puede
 * arreglar después (no hay fusionar ni borrar, y el stock no se mueve a mano),
 * así que vale la pena una pregunta más.
 */
export function SimilarProductsModal({ isOpen, name, similar, onPick, onCreateNew, onClose }: SimilarProductsModalProps) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="¿Es alguno de estos?" size="medium">
      <p>
        Antes de crear «{name}» como producto nuevo, revisa si ya existe. Un producto repetido aparece dos veces en el
        conteo y no se puede juntar después.
      </p>
      <ul className="similar-products">
        {similar.map(p => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)}>
              {p.photoUrl ? <img src={p.photoUrl} alt="" /> : <Package size={20} strokeWidth={1.4} aria-hidden />}
              <span>
                <span className="purchase-search__name">{p.name}</span>
                <span className="purchase-search__meta">{[p.brand, p.presentation, `Stock ${p.stock}`].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="similar-products__use">Es este</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="modal-actions">
        <button type="button" className="action-btn secondary" onClick={onClose}>Volver</button>
        <button type="button" className="action-btn primary" onClick={onCreateNew}>No, es un producto nuevo</button>
      </div>
    </Modal>
  );
}
