/**
 * Reglas fijas de la venta de productos que la pantalla necesita conocer
 * (sin depender de la API, para poder probarlas solas). Son los mismos
 * límites del servidor (backend services/productSales).
 */

/** Métodos con que se cobra un producto: nunca con saldo a favor. */
export type SalePaymentMethod = 'cash' | 'card' | 'transfer' | 'yape' | 'plin';
export const SALE_PAYMENT_METHODS: SalePaymentMethod[] = ['cash', 'card', 'transfer', 'yape', 'plin'];

export type ProductCommissionStatus = 'pending' | 'approved' | 'paid' | 'cancelled' | 'rejected';

export const PRODUCT_COMMISSION_STATUS_LABELS: Record<ProductCommissionStatus, string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  paid: 'Pagada',
  cancelled: 'Cancelada',
  rejected: 'Rechazada',
};

/** Límites del servidor (services/productSales): la pantalla no deja pasarlos. */
export const MAX_SALE_ITEMS = 50;
export const MAX_SALE_QUANTITY = 999;
export const MAX_SALE_PAYMENTS = 5;
export const MAX_SALE_NOTE = 300;
export const MAX_CUSTOMER_NAME = 100;
export const MAX_VOID_REASON = 500;
