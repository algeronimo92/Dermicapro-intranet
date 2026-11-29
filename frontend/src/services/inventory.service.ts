import api from './api';

export type ProductCategory =
  | 'sunscreen' | 'serum' | 'cleanser' | 'moisturizer' | 'accessory' | 'other'
  | 'disposable' | 'injectable' | 'disinfection';
/** De venta al paciente o insumo que la clínica consume. */
export type ProductKind = 'retail' | 'supply';
export type MovementType = 'in' | 'out';
// sale / internal_use / loss quedan sólo en el historial anterior: el inventario
// ya no registra ventas ni salidas manuales.
export type MovementReason = 'initial' | 'purchase' | 'sale' | 'internal_use' | 'loss' | 'adjustment' | 'supplier_return';
export type SupplierReturnReason = 'expired' | 'damaged' | 'wrong_item' | 'defective' | 'other';

export const CATEGORY_LABELS: Record<ProductCategory, string> = {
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

export const KIND_LABELS: Record<ProductKind, string> = {
  retail: 'Producto de venta',
  supply: 'Insumo de clínica',
};

export const KIND_FILTER_OPTIONS = [
  { value: '', label: 'Venta e insumos' },
  { value: 'retail', label: 'Productos de venta' },
  { value: 'supply', label: 'Insumos de clínica' },
];

// Cada tipo tiene sus categorías; «Otros» sirve para los dos.
const KIND_CATEGORIES: Record<ProductKind, ProductCategory[]> = {
  retail: ['sunscreen', 'serum', 'cleanser', 'moisturizer', 'accessory', 'other'],
  supply: ['disposable', 'injectable', 'disinfection', 'other'],
};

/** Opciones de categoría de un tipo (o de todos, si no se filtra por tipo). */
export const categoryOptions = (kind?: ProductKind | '') =>
  (kind ? KIND_CATEGORIES[kind] : (Object.keys(CATEGORY_LABELS) as ProductCategory[]))
    .map(value => ({ value, label: CATEGORY_LABELS[value] }));

export const REASON_LABELS: Record<MovementReason, string> = {
  initial: 'Inventario inicial',
  purchase: 'Compra',
  sale: 'Venta (anterior)',
  internal_use: 'Uso interno (anterior)',
  loss: 'Merma (anterior)',
  adjustment: 'Ajuste por conteo',
  supplier_return: 'Devolución al proveedor',
};

export const RETURN_REASON_LABELS: Record<SupplierReturnReason, string> = {
  expired: 'Vencido o por vencer',
  damaged: 'Dañado o en mal estado',
  wrong_item: 'Error en el pedido',
  defective: 'Defecto de calidad',
  other: 'Otro',
};

interface UserSummary {
  id: string;
  firstName: string;
  lastName: string;
}

export interface Product {
  id: string;
  name: string;
  brand: string | null;
  kind: ProductKind;
  category: ProductCategory;
  presentation: string | null;
  /** Opcional: el inventario sólo controla stock. */
  salePrice: string | number | null;
  stock: number;
  minStock: number;
  targetStock: number | null;
  photoUrl: string | null;
  barcode: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy?: UserSummary;
}

export interface InventoryMovement {
  id: string;
  productId: string;
  type: MovementType;
  reason: MovementReason;
  quantity: number;
  stockAfter: number;
  note: string | null;
  createdAt: string;
  createdBy: UserSummary;
  /** Sólo llega si la persona puede ver compras. */
  purchaseItem?: { purchaseId: string } | null;
  /** Sólo llega si la persona puede ver devoluciones. */
  supplierReturnItem?: { returnId: string; reason: SupplierReturnReason | null; supplierReturn: { reason: SupplierReturnReason } } | null;
  /** Sólo llega si la persona puede ver conteos. */
  stockCountItem?: { countId: string } | null;
}

export interface StockCountSummary {
  id: string;
  note: string | null;
  createdAt: string;
  createdBy: UserSummary;
  productCount: number;
  differenceCount: number;
  surplus: number;
  shortage: number;
}

export interface StockCountDetail extends StockCountSummary {
  items: {
    id: string;
    expectedStock: number;
    countedStock: number;
    product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation'>;
  }[];
}

export interface StockCountFormData {
  note?: string;
  items: { productId: string; expectedStock: number; countedStock: number }[];
}

/** Avance de un conteo en curso: lo contado y el stock del sistema visto al contarlo. */
export type StockCountDraftItems = Record<string, { counted: number; expected: number }>;

export interface StockCountDraft {
  items: StockCountDraftItems;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Lo que se contó de cada producto la última vez: { [productId]: unidades }. */
export interface PreviousCount {
  id: string;
  createdAt: string;
  createdBy: UserSummary;
  items: Record<string, number>;
}

export interface StockCountStatus {
  /** ¿Ya hay un conteo registrado hoy (día de la clínica)? */
  doneToday: boolean;
  last: { id: string; createdAt: string; createdBy: UserSummary } | null;
  /** El conteo en curso de la persona, si tiene uno. */
  draft: { updatedAt: string; countedCount: number } | null;
}

/** Producto en alerta con su ritmo de consumo (Lista de compras). */
export interface ShoppingListRow extends Pick<Product, 'id' | 'name' | 'brand' | 'presentation' | 'kind' | 'category' | 'stock' | 'minStock' | 'targetStock'> {
  /** Unidades gastadas en los últimos 7 días (según los conteos). */
  usageLast7Days: number;
  /** Promedio semanal de las últimas 4 semanas. */
  usageWeeklyAverage: number;
  /** Días que alcanza el stock a ese ritmo; null si no hay consumo registrado. */
  daysLeft: number | null;
}

export interface ShoppingList {
  data: ShoppingListRow[];
  /** Conteos de los últimos 7 días: sin conteos no hay dato de consumo. */
  countsLast7Days: number;
}

/** Stock de un producto al cierre de cada día (pestaña Resumen). */
export interface DailyStock {
  productId: string;
  from: string;
  to: string;
  days: { date: string; stock: number }[];
}

/** El stock cambió mientras se contaba (409 al guardar el conteo). */
export interface StockCountConflict {
  productId: string;
  name: string;
  stock: number;
}

export interface SupplierReturn {
  id: string;
  returnDate: string;
  reason: SupplierReturnReason;
  supplierName: string | null;
  note: string | null;
  createdAt: string;
  createdBy: UserSummary;
  items: {
    id: string;
    quantity: number;
    /** Motivo de este producto; null en devoluciones antiguas (vale el general). */
    reason: SupplierReturnReason | null;
    product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation'>;
  }[];
}

export interface SupplierReturnDetail extends Omit<SupplierReturn, 'items'> {
  items: {
    id: string;
    quantity: number;
    reason: SupplierReturnReason | null;
    product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation' | 'photoUrl' | 'stock'>;
  }[];
}

export interface SupplierReturnFormData {
  returnDate: string;
  /** Motivo general; cada producto puede indicar el suyo. */
  reason: SupplierReturnReason;
  supplierName?: string;
  note?: string;
  items: { productId: string; quantity: number; reason?: SupplierReturnReason }[];
}

export interface ProductFormData {
  name: string;
  brand?: string | null;
  kind: ProductKind;
  category: ProductCategory;
  presentation?: string | null;
  salePrice: number | null;
  minStock: number;
  targetStock?: number | null;
  barcode?: string | null;
  isActive?: boolean;
}

export interface StockAlertRow {
  productId: string;
  minStock: number;
  targetStock: number | null;
}

export interface InvoiceSummary {
  id: string;
  documentType: string;
  issuerRuc: string;
  issuerName: string;
  issueDate: string;
  currency: string;
  total: string;
}

export interface PurchaseSummary {
  id: string;
  purchaseDate: string;
  note: string | null;
  createdAt: string;
  createdBy: UserSummary;
  hasInvoice: boolean;
  /** Sólo llega si la persona puede ver Facturas. */
  invoice?: InvoiceSummary | null;
  productCount: number;
  unitCount: number;
  productNames: string[];
}

export interface PurchaseDetail extends Omit<PurchaseSummary, 'productCount' | 'unitCount' | 'productNames'> {
  items: {
    id: string;
    quantity: number;
    product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation' | 'photoUrl' | 'stock'>;
  }[];
}

export interface PurchaseFormData {
  purchaseDate: string;
  invoiceId: string | null;
  note?: string;
  items: { productId: string; quantity: number }[];
}

export interface ProductFilters {
  page?: number;
  limit?: number;
  search?: string;
  kind?: string;
  category?: string;
  brand?: string;
  lowStock?: boolean;
  includeInactive?: boolean;
}

export interface Paginated<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export { apiErrorMessage } from '../utils/apiError';

export const isLowStock = (p: Pick<Product, 'stock' | 'minStock'>) => p.stock <= p.minStock;

export const formatPrice = (value: string | number) =>
  `S/ ${Number(value).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const formatInvoiceAmount = (invoice: Pick<InvoiceSummary, 'total' | 'currency'>) =>
  new Intl.NumberFormat('es-PE', { style: 'currency', currency: invoice.currency }).format(Number(invoice.total));

/** Fecha de hoy en la zona del navegador, como 'YYYY-MM-DD'. */
export const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Fechas sin hora (compras, facturas): se muestran tal cual, sin correr por zona horaria. */
const dateOnlyFormatter = new Intl.DateTimeFormat('es-PE', { timeZone: 'UTC', dateStyle: 'medium' });
export const formatDateOnly = (value: string) => dateOnlyFormatter.format(new Date(value));

export const inventoryService = {
  async getProducts(filters: ProductFilters = {}): Promise<Paginated<Product> & { lowStockCount: number }> {
    const params = Object.fromEntries(
      Object.entries(filters).filter(([, v]) => v !== undefined && v !== '' && v !== false)
    );
    const response = await api.get('/inventory/products', { params });
    return response.data;
  },

  async getBrands(): Promise<string[]> {
    const response = await api.get<{ data: string[] }>('/inventory/products/brands');
    return response.data.data;
  },

  async getProduct(id: string): Promise<Product> {
    const response = await api.get<{ data: Product }>(`/inventory/products/${id}`);
    return response.data.data;
  },

  async createProduct(data: ProductFormData): Promise<Product> {
    const response = await api.post<{ data: Product }>('/inventory/products', data);
    return response.data.data;
  },

  async updateProduct(id: string, data: Partial<ProductFormData>): Promise<Product> {
    const response = await api.put<{ data: Product }>(`/inventory/products/${id}`, data);
    return response.data.data;
  },

  async uploadPhoto(id: string, file: File): Promise<Product> {
    const form = new FormData();
    form.append('photo', file);
    const response = await api.post<{ data: Product }>(`/inventory/products/${id}/photo`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data.data;
  },

  async getMovements(id: string, page = 1, limit = 20): Promise<Paginated<InventoryMovement>> {
    const response = await api.get(`/inventory/products/${id}/movements`, { params: { page, limit } });
    return response.data;
  },

  /** Todos los productos activos (la API pagina de 100 en 100). */
  async getAllActiveProducts(): Promise<Product[]> {
    const all: Product[] = [];
    for (let page = 1; ; page++) {
      const res = await inventoryService.getProducts({ page, limit: 100 });
      all.push(...res.data);
      if (page >= res.totalPages) return all;
    }
  },

  /** Productos activos en alerta (stock <= mínimo): la lista de compras. */
  async getLowStockProducts(): Promise<Product[]> {
    const all: Product[] = [];
    for (let page = 1; ; page++) {
      const res = await inventoryService.getProducts({ page, limit: 100, lowStock: true });
      all.push(...res.data);
      if (page >= res.totalPages) return all;
    }
  },

  async updateStockAlerts(rows: StockAlertRow[]): Promise<number> {
    const response = await api.put<{ data: { updated: number } }>('/inventory/products/alerts', { rows });
    return response.data.data.updated;
  },

  async getSupplierReturns(page = 1, search = '', limit = 20): Promise<Paginated<SupplierReturn>> {
    const response = await api.get('/inventory/returns', { params: { page, limit, ...(search && { search }) } });
    return response.data;
  },

  async getSupplierReturn(id: string): Promise<SupplierReturnDetail> {
    const response = await api.get<{ data: SupplierReturnDetail }>(`/inventory/returns/${id}`);
    return response.data.data;
  },

  async createSupplierReturn(data: SupplierReturnFormData): Promise<{ id: string }> {
    const response = await api.post<{ data: { id: string } }>('/inventory/returns', data);
    return response.data.data;
  },

  async getDailyStock(params: { productId: string; from: string; to: string }): Promise<DailyStock> {
    const response = await api.get<{ data: DailyStock }>('/inventory/daily-stock', { params });
    return response.data.data;
  },

  async getStockCounts(page = 1, limit = 20): Promise<Paginated<StockCountSummary>> {
    const response = await api.get('/inventory/counts', { params: { page, limit } });
    return response.data;
  },

  async getStockCount(id: string): Promise<StockCountDetail> {
    const response = await api.get<{ data: StockCountDetail }>(`/inventory/counts/${id}`);
    return response.data.data;
  },

  async createStockCount(data: StockCountFormData): Promise<{ id: string }> {
    const response = await api.post<{ data: { id: string } }>('/inventory/counts', data);
    return response.data.data;
  },

  /** El conteo en curso de la persona (su avance guardado), o null. */
  async getStockCountDraft(): Promise<StockCountDraft | null> {
    const response = await api.get<{ data: StockCountDraft | null }>('/inventory/counts/draft');
    return response.data.data;
  },

  async saveStockCountDraft(items: StockCountDraftItems, note?: string): Promise<{ updatedAt: string }> {
    const response = await api.put<{ data: { updatedAt: string } }>('/inventory/counts/draft', { items, note });
    return response.data.data;
  },

  async discardStockCountDraft(): Promise<void> {
    await api.delete('/inventory/counts/draft');
  },

  async getPreviousCount(): Promise<PreviousCount | null> {
    const response = await api.get<{ data: PreviousCount | null }>('/inventory/counts/previous');
    return response.data.data;
  },

  async getStockCountStatus(): Promise<StockCountStatus> {
    const response = await api.get<{ data: StockCountStatus }>('/inventory/counts/status');
    return response.data.data;
  },

  /** Productos en alerta con su ritmo de consumo. */
  async getShoppingList(): Promise<ShoppingList> {
    const response = await api.get<ShoppingList>('/inventory/shopping-list');
    return response.data;
  },

  async getPurchases(page = 1, search = '', limit = 20): Promise<Paginated<PurchaseSummary>> {
    const response = await api.get('/inventory/purchases', { params: { page, limit, ...(search && { search }) } });
    return response.data;
  },

  async getPurchase(id: string): Promise<PurchaseDetail> {
    const response = await api.get<{ data: PurchaseDetail }>(`/inventory/purchases/${id}`);
    return response.data.data;
  },

  async createPurchase(data: PurchaseFormData): Promise<{ id: string }> {
    const response = await api.post<{ data: { id: string } }>('/inventory/purchases', data);
    return response.data.data;
  },

  /** Facturas de Productos registradas que todavía no tienen compra. */
  async getAvailableInvoices(): Promise<InvoiceSummary[]> {
    const response = await api.get<{ data: InvoiceSummary[] }>('/inventory/purchases/available-invoices');
    return response.data.data;
  },
};
