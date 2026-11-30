import type { InvoiceSummary } from '../../services/inventory.service';

/**
 * Factura preparada en Registrar compra y todavía no guardada: se registra en
 * Facturas recién al registrar la compra (ver PurchaseFormPage.register).
 */
export interface PendingInvoice extends Omit<InvoiceSummary, 'id'> {
  pending: true;
  form: FormData;
}

export type PurchaseInvoiceValue = InvoiceSummary | PendingInvoice;

export const isPendingInvoice = (value: PurchaseInvoiceValue | null): value is PendingInvoice =>
  !!value && 'pending' in value && value.pending;

/** Lo que se muestra de una factura preparada sale de los campos del formulario. */
export function pendingFromForm(form: FormData): PendingInvoice {
  const get = (name: string) => String(form.get(name) ?? '').trim();
  return {
    pending: true,
    form,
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
