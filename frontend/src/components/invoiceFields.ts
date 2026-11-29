import type { InvoiceDetail } from '../services/invoices.service';

// Campos del comprobante: los usa el formulario (InvoiceEntryForm) y el detalle de Facturas.

export type InvoiceField = {
  name: Exclude<keyof InvoiceDetail, 'id' | 'revision' | 'attachments' | 'createdBy' | '_count' | 'category'>;
  label: string;
  required?: boolean;
  type?: 'date' | 'time' | 'amount';
  pattern?: string;
  maxLength?: number;
  inputMode?: 'numeric';
  options?: string[];
  defaultValue?: string;
  placeholder?: string;
  /** Se guarda en mayúsculas (la serie): el teclado del celular las propone. */
  uppercase?: boolean;
  /** Ocupa toda la fila del grupo. */
  wide?: boolean;
};

export const entryGroups: { title: string; fields: InvoiceField[] }[] = [
  {
    title: 'Comprobante y emisor',
    fields: [
      { name: 'documentType', label: 'Tipo de documento', required: true, options: ['Factura', 'Boleta', 'Nota de crédito', 'Nota de débito'] },
      // Opcionales (las facturas antiguas no los tienen), pero con ellos el
      // sistema reconoce un comprobante que ya se registró.
      { name: 'series', label: 'Serie', pattern: '[A-Za-z0-9]{1,4}', maxLength: 4, placeholder: 'F001', uppercase: true },
      { name: 'number', label: 'Número', pattern: '[0-9]{1,10}', maxLength: 10, inputMode: 'numeric', placeholder: '45871' },
      { name: 'issuerRuc', label: 'RUC emisor', required: true, pattern: '[0-9]{11}', maxLength: 11, inputMode: 'numeric' },
      { name: 'issuerName', label: 'Razón social emisor', required: true, maxLength: 200, wide: true },
      { name: 'issueDate', label: 'Fecha de emisión', required: true, type: 'date' },
      { name: 'issueTime', label: 'Hora de emisión', type: 'time' },
    ],
  },
  {
    title: 'Importes',
    fields: [
      { name: 'taxableSubtotal', label: 'Subtotal gravado', required: true, type: 'amount' },
      { name: 'discount', label: 'Descuento total', type: 'amount' },
      { name: 'tax', label: 'IGV', required: true, type: 'amount' },
      { name: 'total', label: 'Total', required: true, type: 'amount' },
    ],
  },
];

export const customerFields = [
  { name: 'customerDocument', label: 'Documento del cliente' },
  { name: 'customerName', label: 'Razón social del cliente' },
  { name: 'customerAddress', label: 'Dirección del cliente' },
] as const satisfies readonly InvoiceField[];

export const defaultFields: InvoiceField[] = [
  { name: 'currency', label: 'Moneda', required: true, options: ['PEN', 'USD'], defaultValue: 'PEN' },
  { name: 'paymentCondition', label: 'Condición de pago', required: true, options: ['Contado', 'Crédito'], defaultValue: 'Contado' },
];

/** Todos los campos que se escriben en el formulario (sin el cliente, que es fijo). */
export const entryFields: InvoiceField[] = [...entryGroups.flatMap(group => group.fields), ...defaultFields];

/** Opciones válidas de los campos de lista: lo leído fuera de ellas se ignora. */
export const entryFieldOptions: Record<string, readonly string[]> = Object.fromEntries(
  entryFields.filter(field => field.options).map(field => [field.name, field.options ?? []]),
);
