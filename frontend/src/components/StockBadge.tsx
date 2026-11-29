import { isLowStock, Product } from '../services/inventory.service';

export function StockBadge({ product }: { product: Pick<Product, 'stock' | 'minStock'> }) {
  const cls = product.stock === 0 ? ' is-out' : isLowStock(product) ? ' is-low' : '';
  const label = product.stock === 0 ? 'Agotado' : `${product.stock} und.`;
  // El número es el del sistema (último conteo más compras y devoluciones),
  // no uno al minuto: entre conteos no se registran ventas ni consumos.
  return <span className={`product-card__stock${cls}`} title="Stock según el sistema">{label}</span>;
}
