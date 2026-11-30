import type { InvoiceSummary } from '../../services/inventory.service';
import type { ExtractedInvoice } from '../../services/invoices.service';

/**
 * Factura preparada en Registrar compra y todavía no guardada: se registra en
 * Facturas recién al registrar la compra (ver PurchaseFormPage.register).
 */
export interface PendingInvoice extends Omit<InvoiceSummary, 'id'> {
  pending: true;
  form: FormData;
  /** Lo leído con IA al prepararla: se conserva para volver a abrirla y corregirla. */
  extracted?: ExtractedInvoice;
}

/** Por qué no se pudo guardar la factura preparada al registrar la compra. */
export interface PendingInvoiceError {
  message: string;
  /** Falló guardar las fotos: se puede usar sin ellas. */
  storage: boolean;
  /** Ya estaba registrada (409): se puede usar esa. */
  existingId?: string;
}

/** La misma factura sin sus fotos (cuando el almacenamiento de adjuntos falla). */
export function withoutAttachments(pending: PendingInvoice): PendingInvoice {
  const form = new FormData();
  for (const [key, value] of pending.form.entries()) if (key !== 'attachments') form.append(key, value);
  return { ...pending, form };
}

export type PurchaseInvoiceValue = InvoiceSummary | PendingInvoice;

export const isPendingInvoice = (value: PurchaseInvoiceValue | null): value is PendingInvoice =>
  !!value && 'pending' in value && value.pending;

/** Lo que se muestra de una factura preparada sale de los campos del formulario. */
export function pendingFromForm(form: FormData, extracted?: ExtractedInvoice): PendingInvoice {
  const get = (name: string) => String(form.get(name) ?? '').trim();
  return {
    pending: true,
    form,
    extracted,
    documentType: get('documentType'),
    series: get('series') || null,
    number: get('number') || null,
    issuerRuc: get('issuerRuc'),
    issuerName: get('issuerName') || 'Comprobante',
    issueDate: get('issueDate'),
    currency: get('currency') || 'PEN',
    total: get('total') || '0',
  };
}
