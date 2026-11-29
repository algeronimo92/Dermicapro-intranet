import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Product } from '../../services/inventory.service';
import { presentationMismatch, rankProductMatches } from '../../utils/productMatch';
import { ProductPicker } from './ProductPicker';
import {
  asksPackChoice,
  isLooseUnit,
  isProposed,
  quantityForPackChoice,
  readItemProblem,
  type ReadItem,
} from './purchaseLines';

interface ReadInvoiceLinesProps {
  items: ReadItem[];
  /** Cuántas líneas trajo la factura y cuántas ya pasaron a la compra. */
  readTotal: number;
  addedCount: number;
  products: Product[];
  inPurchase: Set<string>;
  maxQuantity: number;
  canCreateProduct: boolean;
  disabled: boolean;
  /** La última línea descartada, para poder deshacerlo. */
  lastDismissed: ReadItem | null;
  onUpdate: (key: string, patch: Partial<ReadItem>) => void;
  onAccept: (item: ReadItem) => void;
  onDismiss: (key: string) => void;
  onUndoDismiss: () => void;
  onDiscardAll: () => void;
  onNewProduct: (item: ReadItem) => void;
}

const unitName = (unit: string | null) => (unit && !isLooseUnit(unit) ? unit.toLowerCase() : 'empaque');

/**
 * «Leído de la factura»: cada línea se revisa y se agrega a mano. Lo que el
 * sistema propone se marca como propuesta hasta que la persona lo confirma;
 * nada suma stock hasta registrar la compra.
 */
export function ReadInvoiceLines({
  items, readTotal, addedCount, products, inPurchase, maxQuantity, canCreateProduct, disabled,
  lastDismissed, onUpdate, onAccept, onDismiss, onUndoDismiss, onDiscardAll, onNewProduct,
}: ReadInvoiceLinesProps) {
  // Líneas en las que se tocó «Agregar» sin estar listas: ahí se muestra qué falta.
  const [tried, setTried] = useState<Set<string>>(new Set());

  const candidates = useMemo(() => new Map(items.map(item => [
    item.key,
    rankProductMatches(item, products, 3).map(match => match.product.id),
  ])), [items, products]);

  const productsById = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);

  const choose = (item: ReadItem, productId: string) => {
    const product = productsById.get(productId);
    onUpdate(item.key, {
      productId,
      source: 'chosen',
      presentationWarning: product ? presentationMismatch(item.description, product) : false,
    });
  };

  const accept = (item: ReadItem) => {
    if (readItemProblem(item, maxQuantity)) {
      setTried(prev => new Set(prev).add(item.key));
      return;
    }
    onAccept(item);
  };

  if (items.length === 0 && !lastDismissed) return null;

  return (
    <section className="purchase-card read-items" aria-label="Productos leídos de la factura">
      <div className="purchase-card__header">
        <h2>Leído de la factura</h2>
        {items.length > 0 && (
          <button type="button" className="link-btn" onClick={onDiscardAll} disabled={disabled}>Descartar todo</button>
        )}
      </div>
      <p className="purchase-invoice__hint">
        Revisa cada línea: confirma o elige a qué producto corresponde, cuántas unidades entran y agrégala.
        Nada suma stock hasta que registres la compra.
      </p>
      <p className="read-lines__progress" role="status">
        {addedCount} de {readTotal} línea(s) de la factura agregadas
        {items.length > 0 && ` · faltan ${items.length}`}
      </p>

      {lastDismissed && (
        <div className="read-lines__undo" role="status">
          <span>Descartaste «{lastDismissed.description}».</span>
          <button type="button" className="link-btn" onClick={onUndoDismiss} disabled={disabled}>Deshacer</button>
        </div>
      )}

      <ul className="read-lines">
        {items.map(item => {
          const proposed = isProposed(item);
          const alreadyAdded = item.productId !== '' && inPurchase.has(item.productId);
          const problem = tried.has(item.key) ? readItemProblem(item, maxQuantity) : null;
          const qtyId = `read-qty-${item.key}`;
          const notWhole = !Number.isInteger(item.quantity);
          return (
            <li key={item.key} className={proposed ? 'read-line is-proposed' : 'read-line'}>
              <div className="read-line__text">
                <strong>{item.description}</strong>
                <span className="bulk-table__meta">
                  {[`Factura: ${item.quantity}${item.unit ? ` ${item.unit}` : ''}`, item.code && `Cód. ${item.code}`].filter(Boolean).join(' · ')}
                </span>
              </div>

              <div className="read-line__product">
                {proposed && (
                  <span className="read-line__badge">
                    {item.source === 'alias' ? 'Lo elegiste la vez anterior con este proveedor: confírmalo' : 'Propuesto por el sistema: confírmalo'}
                  </span>
                )}
                {item.source === 'chosen' && item.productId && <span className="read-line__badge is-chosen">Elegido</span>}
                <ProductPicker
                  products={products}
                  value={item.productId}
                  onChange={(id) => choose(item, id)}
                  candidateIds={candidates.get(item.key)}
                  markedIds={inPurchase}
                  label={`Producto para ${item.description}`}
                  disabled={disabled}
                />
                {item.presentationWarning && item.productId && (
                  <span className="read-items__warn read-line__warn">
                    Revisa la presentación: la factura trae números (tamaño, FPS…) que este producto no tiene.
                    {canCreateProduct && ' Si es otra presentación, créala con «Es nuevo».'}
                  </span>
                )}
              </div>

              <div className="read-line__qty">
                {asksPackChoice(item) && (
                  <fieldset className="pack-choice">
                    <legend>¿El stock se lleva por unidad o por {unitName(item.unit)}?</legend>
                    <label>
                      <input
                        type="radio" name={`pack-${item.key}`} checked={item.packChoice === 'package'} disabled={disabled}
                        onChange={() => onUpdate(item.key, { packChoice: 'package', quantityText: quantityForPackChoice(item, 'package') })}
                      />
                      Por {unitName(item.unit)}: <strong>{quantityForPackChoice(item, 'package')}</strong>
                    </label>
                    <label>
                      <input
                        type="radio" name={`pack-${item.key}`} checked={item.packChoice === 'unit'} disabled={disabled}
                        onChange={() => onUpdate(item.key, { packChoice: 'unit', quantityText: quantityForPackChoice(item, 'unit') })}
                      />
                      Por unidad: {quantityForPackChoice(item, 'package')} × {item.unitsPerPackage} = <strong>{quantityForPackChoice(item, 'unit')}</strong>
                    </label>
                  </fieldset>
                )}
                {!asksPackChoice(item) && !isLooseUnit(item.unit) && (
                  <span className="read-items__warn">
                    La factura dice «{item.unit}». Si el stock se lleva por unidad, escribe el total de unidades.
                  </span>
                )}
                {notWhole && <span className="read-items__warn">La cantidad leída no es entera: revísala.</span>}
                <label htmlFor={qtyId} className="read-line__qty-field">
                  <span className="field-label">Entran al stock</span>
                  <input
                    id={qtyId} inputMode="numeric" value={item.quantityText} disabled={disabled}
                    onChange={(e) => onUpdate(item.key, { quantityText: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                    onFocus={(e) => e.target.select()}
                    className="bulk-cell bulk-cell--qty"
                  />
                </label>
              </div>

              <div className="read-line__actions">
                <button type="button" className="action-btn primary" onClick={() => accept(item)} disabled={disabled}>
                  {proposed ? 'Confirmar y agregar' : alreadyAdded ? 'Sumar' : 'Agregar'}
                </button>
                {canCreateProduct && (
                  <button type="button" className="action-btn secondary" onClick={() => onNewProduct(item)} disabled={disabled}>
                    Es nuevo
                  </button>
                )}
                <button
                  type="button" className="icon-btn-plain read-line__discard" onClick={() => onDismiss(item.key)}
                  aria-label={`Descartar ${item.description}`} title="Descartar esta línea" disabled={disabled}
                >
                  <Trash2 size={16} />
                </button>
              </div>
              {problem && <p className="read-line__problem" role="alert">{problem}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
