import api from './api';
import type { ProductCommissionStatus, SalePaymentMethod } from '../utils/productSaleRules';

/**
 * Venta de productos (módulo aparte de los servicios): se cobra completa en el
 * momento, al precio del catálogo, con uno o varios métodos de pago. Quién ve,
 * vende y anula lo deciden los privilegios (`AuthContext.modules.productSales`).
 */

export {
  MAX_CUSTOMER_NAME,
  MAX_SALE_ITEMS,
  MAX_SALE_NOTE,
  MAX_SALE_PAYMENTS,
  MAX_SALE_QUANTITY,
  MAX_VOID_REASON,
  PRODUCT_COMMISSION_STATUS_LABELS,
  SALE_PAYMENT_METHODS,
} from '../utils/productSaleRules';
export type { ProductCommissionStatus, SalePaymentMethod } from '../utils/productSaleRules';

export interface PersonSummary {
  id: string;
  firstName: string;
  lastName: string;
}

export interface SalePatient extends PersonSummary {
  dni: string;
}

export interface SellableProduct {
  id: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  category: string;
  salePrice: number;
  stock: number;
  photoUrl: string | null;
  barcode: string | null;
}

export interface ProductSeller extends PersonSummary {
  role: { name: string; displayName: string };
}

export interface ProductSaleSummary {
  id: string;
  number: string;
  saleNumber: number;
  createdAt: string;
  total: number;
  voided: boolean;
  voidedAt: string | null;
  patient: SalePatient | null;
  customerName: string | null;
  seller: PersonSummary;
  unitCount: number;
  productNames: string[];
  methods: string[];
}

/** Totales de todo lo filtrado (no sólo de la página), sin las ventas anuladas. */
export interface ProductSaleTotals {
  sales: number;
  amount: number;
  units: number;
  byMethod: { method: string; amount: number }[];
}

export interface ProductSaleList {
  data: ProductSaleSummary[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  totals: ProductSaleTotals;
}

export interface ProductSaleFilters {
  page?: number;
  limit?: number;
  /** Día de la clínica, YYYY-MM-DD. */
  from?: string;
  to?: string;
  search?: string;
  sellerId?: string;
  patientId?: string;
  productId?: string;
  method?: SalePaymentMethod;
  status?: 'active' | 'voided';
}

export interface ProductSaleItemCommission {
  id: string;
  amount: number;
  amountPerUnit: number;
  status: ProductCommissionStatus;
}

export interface ProductSaleItem {
  id: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  product: { id: string; name: string; brand: string | null; presentation: string | null; photoUrl: string | null };
  /** Sólo llega para administración o para quien vendió (la clave falta para el resto). */
  commission?: ProductSaleItemCommission | null;
}

export interface ProductSaleDetail {
  id: string;
  number: string;
  createdAt: string;
  total: number;
  voided: boolean;
  voidedAt: string | null;
  voidReason: string | null;
  voidedBy: PersonSummary | null;
  note: string | null;
  customerName: string | null;
  patient: SalePatient | null;
  seller: PersonSummary;
  createdBy: PersonSummary;
  items: ProductSaleItem[];
  payments: { id: string; method: string; amount: number }[];
}

export interface CreateProductSaleInput {
  items: { productId: string; quantity: number }[];
  payments: { method: SalePaymentMethod; amount: number }[];
  patientId?: string;
  customerName?: string;
  note?: string;
  sellerId?: string;
  clientRequestId: string;
}

export interface ProductCommission {
  id: string;
  status: ProductCommissionStatus;
  quantity: number;
  amountPerUnit: number;
  amount: number;
  createdAt: string;
  approvedAt: string | null;
  paidAt: string | null;
  rejectionReason: string | null;
  systemCancelReason: string | null;
  seller: PersonSummary;
  approvedBy: PersonSummary | null;
  paidBy: PersonSummary | null;
  product: { id: string; name: string };
  sale: { id: string; number: string; createdAt: string; voidedAt: string | null };
}

export interface ProductCommissionList {
  data: ProductCommission[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  totals: Partial<Record<ProductCommissionStatus, { count: number; amount: number }>>;
}

export interface ProductCommissionFilters {
  page?: number;
  limit?: number;
  status?: ProductCommissionStatus;
  sellerId?: string;
  from?: string;
  to?: string;
}

/** Producto que no alcanzó al registrar la venta (409). */
export interface StockShortage {
  productId: string;
  name: string;
  requested: number;
  stock: number;
}

/** Faltantes de stock de un 409 al vender, o null si el error es otro. */
export function stockShortages(err: unknown): StockShortage[] | null {
  const response = (err as { response?: { status?: number; data?: { shortages?: unknown } } } | null)?.response;
  if (response?.status !== 409 || !Array.isArray(response.data?.shortages)) return null;
  return (response.data.shortages as StockShortage[]).filter(s => s && typeof s.productId === 'string');
}

/** Cliente de una venta para mostrar: el paciente o el nombre libre (null si no hay). */
export const customerLabel = (sale: { patient: SalePatient | null; customerName: string | null }): string | null =>
  sale.patient ? `${sale.patient.firstName} ${sale.patient.lastName}` : sale.customerName || null;

const withoutEmpty = <T extends object>(params: T) =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')) as Partial<T>;

export const productSalesService = {
  /** Productos de venta activos y con precio (también los agotados). */
  async getSellableProducts(search?: string): Promise<{ data: SellableProduct[]; commissionPerUnit: number }> {
    const res = await api.get<{ data: SellableProduct[]; commissionPerUnit: number }>('/product-sales/products', {
      params: withoutEmpty({ search }),
    });
    return res.data;
  },

  /** Personal de cabina al que administración puede atribuir una venta. */
  async getSellers(): Promise<ProductSeller[]> {
    const res = await api.get<{ data: ProductSeller[] }>('/product-sales/sellers');
    return res.data.data;
  },

  async list(filters: ProductSaleFilters = {}): Promise<ProductSaleList> {
    const res = await api.get<ProductSaleList>('/product-sales', { params: withoutEmpty(filters) });
    return res.data;
  },

  async get(id: string): Promise<ProductSaleDetail> {
    const res = await api.get<{ data: ProductSaleDetail }>(`/product-sales/${id}`);
    return res.data.data;
  },

  /** `replayed`: la venta ya estaba registrada con ese mismo identificador (reintento). */
  async create(input: CreateProductSaleInput): Promise<{ sale: ProductSaleDetail; replayed: boolean }> {
    const res = await api.post<{ data: ProductSaleDetail; replayed?: boolean }>('/product-sales', input);
    return { sale: res.data.data, replayed: res.data.replayed === true };
  },

  async voidSale(id: string, reason: string): Promise<ProductSaleDetail> {
    const res = await api.post<{ data: ProductSaleDetail }>(`/product-sales/${id}/void`, { reason });
    return res.data.data;
  },

  async listCommissions(filters: ProductCommissionFilters = {}): Promise<ProductCommissionList> {
    const res = await api.get<ProductCommissionList>('/product-sales/commissions', { params: withoutEmpty(filters) });
    return res.data;
  },

  async approveCommissions(ids: string[]): Promise<number> {
    const res = await api.post<{ data: { count: number } }>('/product-sales/commissions/approve', { ids });
    return res.data.data.count;
  },

  async payCommissions(ids: string[]): Promise<number> {
    const res = await api.post<{ data: { count: number } }>('/product-sales/commissions/pay', { ids });
    return res.data.data.count;
  },

  async rejectCommission(id: string, reason: string): Promise<void> {
    await api.post(`/product-sales/commissions/${id}/reject`, { reason });
  },
};
