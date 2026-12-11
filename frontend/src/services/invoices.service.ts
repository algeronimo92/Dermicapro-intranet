import api from './api';

/** Tratamientos (insumos de la clínica) o Productos (compras de inventario). */
export type InvoiceCategory = 'treatments' | 'products';

export const INVOICE_CATEGORY_LABELS: Record<InvoiceCategory, string> = {
  treatments: 'Tratamientos',
  products: 'Productos',
};

export interface InvoiceDefaults {
  customerDocument: string;
  customerName: string;
  customerAddress: string;
  /** Tipos que la persona puede ver y registrar (inventario: sólo Productos). */
  categories: InvoiceCategory[];
  /** El admin configuró la lectura con IA (Configuración → Integraciones). */
  aiAvailable?: boolean;
  /** Hay dónde guardar los adjuntos (MinIO). Si no, la factura se guarda sin la foto. */
  storageAvailable?: boolean;
}

/** Datos del comprobante leídos con IA: sólo los que se pudieron leer bien. */
export interface ExtractedInvoiceFields {
  documentType?: string;
  series?: string;
  number?: string;
  issuerRuc?: string;
  issuerName?: string;
  issueDate?: string;
  issueTime?: string;
  currency?: string;
  taxableSubtotal?: string;
  discount?: string;
  tax?: string;
  total?: string;
  paymentCondition?: string;
}

/** Una línea del comprobante: sirve para proponer los productos de la compra. */
export interface ExtractedInvoiceItem {
  description: string;
  /** Cantidad facturada tal como aparece (ej. 2 si dice «2 CJA»). */
  quantity: number;
  unit: string | null;
  code: string | null;
  /** Unidades que trae cada empaque si la línea lo dice («CJA X 100» → 100); null si no. */
  unitsPerPackage: number | null;
}

export interface ExtractedInvoice {
  fields: ExtractedInvoiceFields;
  /** Serie y número leídos, para confirmar que es el comprobante correcto. */
  documentNumber: string | null;
  items: ExtractedInvoiceItem[];
  /** Lo que hay que revisar a mano. */
  warnings: string[];
  /** Cuántos archivos se leyeron (fotos de varias páginas). */
  readFiles: number;
  /** Líneas que se descartaron por ilegibles (hay que agregarlas a mano). */
  itemsDiscarded: number;
}

export interface InvoiceSummary {
  id: string;
  documentType: string;
  issuerRuc: string;
  issuerName: string;
  issueDate: string;
  currency: string;
  total: string;
  category: InvoiceCategory;
  /** Serie y número del comprobante (ej. F001 y 45871). Opcionales en facturas antiguas. */
  series?: string | null;
  number?: string | null;
  _count: { attachments: number };
}

export interface InvoiceFilters {
  search?: string;
  currency?: 'PEN' | 'USD';
  documentType?: string;
  category?: InvoiceCategory;
  dateFrom?: string;
  dateTo?: string;
}

export interface InvoiceReport {
  currency: string;
  count: number;
  withoutAttachments: number;
  documentsAmount: string;
  documentsTax: string;
  creditNotes: { count: number; amount: string };
  debitNotes: { count: number; amount: string };
  monthly: { month: string; documentsAmount: string; creditNotes: string; debitNotes: string }[];
  providers: { ruc: string; name: string; total: string }[];
}

export interface InvoiceDetail extends InvoiceSummary {
  revision: number;
  customerDocument: string | null;
  customerName: string | null;
  customerAddress: string | null;
  issueTime: string | null;
  taxableSubtotal: string;
  discount: string | null;
  tax: string;
  paymentCondition: string;
  createdBy: { firstName: string; lastName: string };
  attachments: { id: string; fileName: string }[];
}

export const invoicesService = {
  /** Lee con IA las fotos o el PDF del comprobante (hasta 5 archivos, en orden). No guarda nada. */
  async extract(files: File[]) {
    const form = new FormData();
    files.forEach(file => form.append('files', file, file.name));
    const response = await api.post<ExtractedInvoice>('/invoices/extract', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      // El servidor espera a Gemini 50 s: el navegador espera un poco más para
      // que el mensaje de «tardó demasiado» venga siempre del servidor.
      timeout: 70_000,
    });
    return response.data;
  },

  async defaults(signal: AbortSignal) {
    const response = await api.get<InvoiceDefaults>('/invoices/defaults', { signal });
    return response.data;
  },

  async list(page: number, signal: AbortSignal, filters: InvoiceFilters = {}) {
    const response = await api.get<{ data: InvoiceSummary[]; total: number; totalPages: number }>('/invoices', {
      params: { ...filters, page },
      signal,
    });
    return response.data;
  },

  async report(filters: InvoiceFilters, signal: AbortSignal) {
    const response = await api.get<InvoiceReport>('/invoices/report', { params: filters, signal });
    return response.data;
  },

  async export(filters: InvoiceFilters) {
    const response = await api.get<Blob>('/invoices/export', { params: filters, responseType: 'blob' });
    return response.data;
  },

  async create(form: FormData) {
    const response = await api.post<{ id: string }>('/invoices', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },

  async update(id: string, form: FormData) {
    const response = await api.put<{ id: string; revision: number }>(`/invoices/${id}`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },

  async remove(id: string, revision: number) {
    await api.delete(`/invoices/${id}`, { data: { revision } });
  },

  async detail(id: string, signal: AbortSignal) {
    const response = await api.get<InvoiceDetail>(`/invoices/${id}`, { signal });
    return response.data;
  },

  async download(id: string, attachmentId: string) {
    const response = await api.get<Blob>(`/invoices/${id}/attachments/${attachmentId}`, {
      responseType: 'blob',
    });
    return response.data;
  },
};
