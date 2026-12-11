import { isLowStock, Product } from '../services/inventory.service';

type StockProduct = Pick<Product, 'stock' | 'minStock'>;

const stockState = (product: StockProduct) =>
  product.stock === 0 ? ' is-out' : isLowStock(product) ? ' is-low' : '';

/** Etiqueta sobre la foto (ficha del producto): fondo sólido para leerse sobre cualquier foto. */
export function StockBadge({ product }: { product: StockProduct }) {
  const label = product.stock === 0 ? 'Agotado' : `${product.stock} und.`;
  // El número es el del sistema (último conteo más compras y devoluciones),
  // no uno al minuto: entre conteos no se registran ventas ni consumos.
  return <span className={`product-card__stock${stockState(product)}`} title="Stock según el sistema">{label}</span>;
}

/**
 * Existencia en la tarjeta del catálogo: el dato que más se busca, así que va
 * grande y en el cuerpo de la tarjeta, no como etiqueta chica sobre la foto
 * (con fotos de fondo blanco no se distinguía).
 */
export function StockQuantity({ product }: { product: StockProduct }) {
  const state = stockState(product);
  return (
    <span className={`product-card__qty${state}`} title="Stock según el sistema: último conteo más compras y devoluciones">
      <span className="product-card__qty-label">Existencia</span>
      <span className="product-card__qty-value">
        {product.stock === 0 ? 'Agotado' : <><strong>{product.stock}</strong> und.</>}
      </span>
      {state === ' is-low' && <span className="product-card__qty-state">Stock bajo</span>}
    </span>
  );
}
