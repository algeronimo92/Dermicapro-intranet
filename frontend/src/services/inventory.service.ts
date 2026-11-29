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
/** Por qué una parte del faltante de un conteo fue una baja y no uso normal. */
export type StockLossReason = 'damaged' | 'expired' | 'gift' | 'purchase_error' | 'other';
/** Qué respondió el proveedor a una devolución. */
export type SupplierReturnOutcome = 'replaced' | 'credit_note' | 'rejected';
export type SupplierReturnStatus = 'pending' | SupplierReturnOutcome;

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

export const LOSS_REASON_LABELS: Record<StockLossReason, string> = {
  damaged: 'Roto o dañado',
  expired: 'Vencido',
  gift: 'Regalo o muestra',
  purchase_error: 'Error al registrar una compra',
  other: 'Otro',
};

export const RETURN_STATUS_LABELS: Record<SupplierReturnStatus, string> = {
  pending: 'Pendiente',
  replaced: 'Repuso la mercadería',
  credit_note: 'Dio nota de crédito',
  rejected: 'No la reconoció',
};

/**
 * Identificador de un registro (compra, devolución, conteo) que se genera al
 * abrir el formulario y viaja en cada intento: si la respuesta no llegó y la
 * persona vuelve a pulsar, el servidor devuelve el mismo registro.
 */
export const newClientRequestId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * El servidor ya tenía registrado este formulario (mismo clientRequestId) pero
 * con otros productos o cantidades: lo cambiado después no se guardó. Devuelve
 * el id del registro que sí quedó, o null si el error es otro.
 */
export function replayMismatchId(err: unknown): string | null {
  const response = (err as { response?: { status?: number; data?: { replayMismatch?: boolean; existingId?: string } } } | null)?.response;
  return response?.status === 409 && response.data?.replayMismatch && response.data.existingId ? response.data.existingId : null;
}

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
  stockCountItem?: { countId: string; lossQuantity: number | null; lossReason: StockLossReason | null } | null;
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
  /** Unidades del faltante marcadas como baja con motivo (no uso normal). */
  lossUnits: number;
  /** Líneas con una baja inusual (ver isUnusualDrop en el servidor). */
  unusualCount: number;
}

export interface StockCountDetail extends StockCountSummary {
  items: {
    id: string;
    expectedStock: number;
    countedStock: number;
    lossQuantity: number | null;
    lossReason: StockLossReason | null;
    lossNote: string | null;
    /** Bajó mucho más de lo habitual: conviene revisarlo. */
    unusual: boolean;
    product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation'>;
  }[];
}

export interface StockCountFormItem {
  productId: string;
  expectedStock: number;
  countedStock: number;
  /** Opcional: parte del faltante (1..expected-counted) que fue una baja con motivo. */
  lossQuantity?: number;
  lossReason?: StockLossReason;
  /** Obligatoria si lossReason es 'other'. */
  lossNote?: string;
}

export interface StockCountFormData {
  clientRequestId: string;
  note?: string;
  items: StockCountFormItem[];
}

export interface StockCountListFilters {
  page?: number;
  limit?: number;
  from?: string; // YYYY-MM-DD (día de la clínica)
  to?: string;
  createdById?: string;
}

/** Avance de un conteo en curso: lo contado y el stock del sistema visto al contarlo. */
export type StockCountDraftItems = Record<string, {
  counted: number;
  expected: number;
  /** Baja anotada a medias en «Revisar y guardar» (se valida al registrar). */
  loss?: { quantity: string; reason: string; note: string };
}>;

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
  /** Otras personas con un conteo en curso con avance de hoy (sólo un resumen). */
  othersInProgress: { name: string; countedCount: number; updatedAt: string }[];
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

export interface SupplierReturnFollowup {
  id: string;
  outcome: SupplierReturnOutcome;
  followupDate: string;
  note: string | null;
  createdAt: string;
  createdBy: UserSummary;
}

export interface SupplierReturn {
  id: string;
  returnDate: string;
  reason: SupplierReturnReason;
  supplierName: string | null;
  note: string | null;
  createdAt: string;
  createdBy: UserSummary;
  /** Lo último que respondió el proveedor; 'pending' si nada. */
  status: SupplierReturnStatus;
  /** Respuestas del proveedor, la más reciente primero. */
  followups: SupplierReturnFollowup[];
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

export interface SupplierReturnListFilters {
  page?: number;
  limit?: number;
  search?: string;
  from?: string;
  to?: string;
  createdById?: string;
  /** Motivo del producto (o el general si el producto no tiene uno propio). */
  reason?: SupplierReturnReason;
  status?: 'pending' | 'closed';
}

export interface SupplierReturnFollowupFormData {
  outcome: SupplierReturnOutcome;
  followupDate: string; // YYYY-MM-DD, no futura
  note?: string;
}

export interface SupplierReturnFormData {
  clientRequestId: string;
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

/** Un cambio en la ficha de un producto (mínimo, objetivo, precio, activo...). */
export interface ProductChange {
  id: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  changedAt: string;
  changedBy: UserSummary;
}

export const PRODUCT_FIELD_LABELS: Record<string, string> = {
  name: 'Nombre',
  brand: 'Marca',
  kind: 'Tipo',
  category: 'Categoría',
  presentation: 'Presentación',
  salePrice: 'Precio de venta',
  minStock: 'Stock mínimo',
  targetStock: 'Stock objetivo',
  barcode: 'Código de barras',
  isActive: 'Activo',
  photoUrl: 'Foto',
};

/** El último conteo registrado (es de todo el inventario): de cuándo es el stock que se ve. */
export interface LastCount {
  id: string;
  createdAt: string;
  createdBy: UserSummary;
}

/** Ficha de un producto: incluye el último conteo en que entró. */
export interface ProductDetail extends Product {
  lastCount?: LastCount | null;
}

export interface StockAlertRow {
  productId: string;
  minStock: number;
  targetStock: number | null;
}

export interface InvoiceSummary {
  id: string;
  documentType: string;
  series?: string | null;
  number?: string | null;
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
  clientRequestId: string;
  purchaseDate: string;
  invoiceId: string | null;
  note?: string;
  items: { productId: string; quantity: number }[];
  /**
   * Líneas leídas de la factura y el producto que la persona eligió para cada
   * una: el servidor recuerda la correspondencia por proveedor (RUC de la
   * factura) para proponerla sola la próxima vez. Sólo con factura.
   */
  aliases?: { description: string; productId: string }[];
}

export interface PurchaseListFilters {
  page?: number;
  limit?: number;
  search?: string;
  from?: string; // fecha de compra, YYYY-MM-DD
  to?: string;
  createdById?: string;
  invoice?: 'with' | 'without';
}

/** Totales del periodo filtrado en la lista de Compras. */
export interface PurchaseTotals {
  purchases: number;
  units: number;
  withoutInvoice: number;
}

/** Cómo escribe un proveedor un producto en su factura → producto del catálogo. */
export interface InvoiceAlias {
  descriptionKey: string;
  productId: string;
}

// ---------- Reportes (pestaña Resumen) ----------

/** Rotación de cada producto activo en un periodo. */
export interface RotationRow {
  productId: string;
  name: string;
  brand: string | null;
  presentation: string | null;
  kind: ProductKind;
  stock: number;
  minStock: number;
  /** Lo que los conteos encontraron de menos (uso), sin las bajas con motivo. */
  usedUnits: number;
  /** Bajas con motivo (roto, vencido, regalo...). */
  lossUnits: number;
  /** Unidades que entraron por compras. */
  purchasedUnits: number;
  /** Unidades devueltas al proveedor. */
  returnedUnits: number;
  /** Veces que el stock llegó a 0 en el periodo. */
  stockoutEvents: number;
  /** Días del periodo que cerraron con stock 0. */
  stockoutDays: number;
  /** Último movimiento de cualquier tipo (null: nunca se movió). */
  lastMovementAt: string | null;
  /** Stock al empezar el periodo. */
  stockAtStart?: number;
  firstMovementAt?: string | null;
  /** Bajas con motivo por motivo (sólo si se pueden ver los conteos). */
  lossByReason?: Partial<Record<StockLossReason, number>>;
  /** Sin salida en el periodo y con stock. */
  idle?: boolean;
  /** Se agotó varias veces o varios días. */
  frequentStockout?: boolean;
}

export interface RotationReport {
  from: string;
  to: string;
  rows: RotationRow[];
  /** Conteos registrados en el periodo: sin conteos no se sabe qué salió. */
  countsInPeriod?: number;
  lastCountAt?: string | null;
}

/** Un día del calendario de conteos. */
export interface CountDay {
  date: string; // YYYY-MM-DD
  counts: { id: string; createdAt: string; createdBy: UserSummary }[];
}

export interface MovementFilters {
  page?: number;
  limit?: number;
  from?: string;
  to?: string;
  productId?: string;
  reason?: MovementReason;
  createdById?: string;
  type?: MovementType;
}

/** Un movimiento de cualquier producto (lista global de movimientos). */
export interface GlobalMovement extends InventoryMovement {
  product: Pick<Product, 'id' | 'name' | 'brand' | 'presentation'>;
}

/** Persona que registró algo en inventario (para filtrar listas por persona). */
export interface InventoryPerson {
  id: string;
  firstName: string;
  lastName: string;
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

/** Descarga un archivo de la API (Excel) con el nombre que manda el servidor. */
async function downloadFile(url: string, params: Record<string, unknown>, fallbackName: string): Promise<void> {
  const response = await api.get(url, { params, responseType: 'blob' });
  const disposition = String(response.headers['content-disposition'] ?? '');
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const name = match ? decodeURIComponent(match[1]) : fallbackName;
  const href = URL.createObjectURL(response.data as Blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

const cleanParams = (params: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== false && v !== null));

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
  async getProducts(filters: ProductFilters = {}): Promise<Paginated<Product> & { lowStockCount: number; lastCount: LastCount | null }> {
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

  async getProduct(id: string): Promise<ProductDetail> {
    const response = await api.get<{ data: ProductDetail }>(`/inventory/products/${id}`);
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

  /**
   * Todos los productos activos (la API pagina de 100 en 100). Sin repetidos:
   * si un producto cambia entre una página y otra podría venir dos veces.
   */
  async getAllActiveProducts(): Promise<Product[]> {
    const byId = new Map<string, Product>();
    for (let page = 1; ; page++) {
      const res = await inventoryService.getProducts({ page, limit: 100 });
      for (const product of res.data) byId.set(product.id, product);
      if (page >= res.totalPages) return [...byId.values()];
    }
  },

  async getProductChanges(id: string, page = 1, limit = 20): Promise<Paginated<ProductChange>> {
    const response = await api.get(`/inventory/products/${id}/changes`, { params: { page, limit } });
    return response.data;
  },

  /** Personas que registraron algo en inventario (filtros por persona). */
  async getInventoryPeople(): Promise<InventoryPerson[]> {
    const response = await api.get<{ data: InventoryPerson[] }>('/inventory/reports/people');
    return response.data.data;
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

  async getSupplierReturns(filters: SupplierReturnListFilters = {}): Promise<Paginated<SupplierReturn>> {
    const response = await api.get('/inventory/returns', { params: cleanParams({ page: 1, limit: 20, ...filters }) });
    return response.data;
  },

  async addSupplierReturnFollowup(id: string, data: SupplierReturnFollowupFormData): Promise<SupplierReturnFollowup> {
    const response = await api.post<{ data: SupplierReturnFollowup }>(`/inventory/returns/${id}/followups`, data);
    return response.data.data;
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

  async getStockCounts(filters: StockCountListFilters = {}): Promise<Paginated<StockCountSummary>> {
    const response = await api.get('/inventory/counts', { params: cleanParams({ page: 1, limit: 20, ...filters }) });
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

  async getPurchases(filters: PurchaseListFilters = {}): Promise<Paginated<PurchaseSummary> & { totals: PurchaseTotals }> {
    const response = await api.get('/inventory/purchases', { params: cleanParams({ page: 1, limit: 20, ...filters }) });
    return response.data;
  },

  /** Liga a una compra registrada sin factura la factura que llegó después. */
  async attachPurchaseInvoice(purchaseId: string, invoiceId: string): Promise<PurchaseDetail> {
    const response = await api.put<{ data: PurchaseDetail }>(`/inventory/purchases/${purchaseId}/invoice`, { invoiceId });
    return response.data.data;
  },

  /** Correspondencias aprendidas para un proveedor (RUC). */
  async getInvoiceAliases(issuerRuc: string): Promise<InvoiceAlias[]> {
    const response = await api.get<{ data: InvoiceAlias[] }>('/inventory/purchases/aliases', { params: { issuerRuc } });
    return response.data.data;
  },

  // ---------- Reportes (Resumen) ----------

  async getRotation(params: { from: string; to: string; kind?: ProductKind | '' }): Promise<RotationReport> {
    const response = await api.get<{ data: RotationReport }>('/inventory/reports/rotation', { params: cleanParams(params) });
    return response.data.data;
  },

  async getCountDays(params: { from: string; to: string }): Promise<CountDay[]> {
    const response = await api.get<{ data: CountDay[] }>('/inventory/reports/count-days', { params });
    return response.data.data;
  },

  /** Movimientos de todos los productos (Resumen → Movimientos). */
  async getAllMovements(filters: MovementFilters = {}): Promise<Paginated<GlobalMovement>> {
    const response = await api.get('/inventory/reports/movements', { params: cleanParams({ page: 1, limit: 20, ...filters }) });
    return response.data;
  },

  // ---------- Descargas a Excel ----------

  downloadProductsExcel: (filters: Pick<ProductFilters, 'kind' | 'category' | 'search' | 'includeInactive'> = {}) =>
    downloadFile('/inventory/reports/products.xlsx', cleanParams(filters), 'inventario.xlsx'),

  downloadMovementsExcel: (filters: Omit<MovementFilters, 'page' | 'limit'> = {}) =>
    downloadFile('/inventory/reports/movements.xlsx', cleanParams(filters), 'movimientos.xlsx'),

  downloadCountExcel: (countId: string) =>
    downloadFile(`/inventory/reports/counts/${countId}.xlsx`, {}, 'conteo.xlsx'),

  downloadRotationExcel: (params: { from: string; to: string; kind?: ProductKind | '' }) =>
    downloadFile('/inventory/reports/rotation.xlsx', cleanParams(params), 'rotacion.xlsx'),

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
