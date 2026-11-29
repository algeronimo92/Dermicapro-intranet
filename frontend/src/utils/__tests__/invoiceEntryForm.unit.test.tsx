/**
 * El formulario de comprobante con la lectura con IA: combinar en vez de
 * borrar, preguntar antes de reemplazar lo escrito, y guardar sin la foto.
 * Vive aquí (y no junto al componente) porque Jest solo busca en __tests__.
 */
import { beforeEach, expect, it, jest } from '@jest/globals';
import { TextDecoder, TextEncoder } from 'node:util';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ExtractedInvoice, InvoiceDefaults } from '../../services/invoices.service';

const extract = jest.fn<(files: File[]) => Promise<ExtractedInvoice>>();
const create = jest.fn<(form: FormData) => Promise<{ id: string }>>();
const defaults = jest.fn<() => Promise<InvoiceDefaults>>();

jest.unstable_mockModule('../../services/invoices.service', () => ({
  INVOICE_CATEGORY_LABELS: { treatments: 'Tratamientos', products: 'Productos' },
  invoicesService: { extract, create, defaults, update: jest.fn() },
}));
jest.unstable_mockModule('../../contexts/AuthContext', () => ({
  useAuth: () => ({ modules: { invoices: { view: true, create: true, edit: true, delete: false } } }),
}));

// jsdom no trae TextEncoder y react-router lo usa al cargarse: por eso se importa después.
Object.assign(globalThis, { TextEncoder, TextDecoder });
const { MemoryRouter } = await import('react-router-dom');
const { InvoiceEntryForm } = await import('../../components/InvoiceEntryForm');

const baseDefaults: InvoiceDefaults = {
  customerDocument: '20000000001',
  customerName: 'Clínica',
  customerAddress: 'Trujillo',
  categories: ['products'],
  aiAvailable: true,
  storageAvailable: true,
};

const reading = (fields: ExtractedInvoice['fields']): ExtractedInvoice => ({
  fields,
  documentNumber: fields.series && fields.number ? `${fields.series}-${fields.number}` : null,
  items: [{ description: 'Guantes', quantity: 2, unit: 'CJA', code: null, unitsPerPackage: 100 }],
  warnings: [],
  readFiles: 1,
  itemsDiscarded: 0,
});

function renderForm(onSaved = jest.fn()) {
  render(
    <MemoryRouter>
      <InvoiceEntryForm fixedCategory="products" onSaved={onSaved} cancel={<button type="button">Cancelar</button>} />
    </MemoryRouter>,
  );
  return onSaved;
}

async function attachPdf() {
  const input = document.querySelector('input[type=file][multiple]') as HTMLInputElement;
  const file = new File(['%PDF'], 'factura.pdf', { type: 'application/pdf' });
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByText('factura.pdf');
}

beforeEach(() => {
  extract.mockReset();
  create.mockReset();
  defaults.mockReset();
  defaults.mockResolvedValue(baseDefaults);
});

it('lee, llena los campos y los marca; lo que no trajo se conserva', async () => {
  renderForm();
  await screen.findByRole('button', { name: /Leer datos de la factura/ });
  await attachPdf();
  extract.mockResolvedValue(reading({ documentType: 'Factura', series: 'F001', number: '45871', total: '118.00' }));
  fireEvent.click(screen.getByRole('button', { name: /Leer datos de la factura/ }));

  await waitFor(() => expect(screen.getByLabelText(/^Total/)).toHaveValue(118));
  expect(screen.getByLabelText(/^Serie/)).toHaveValue('F001');
  expect(screen.getByLabelText(/^Número/)).toHaveValue('45871');
  expect(screen.getByText(/Se leyó 1 archivo · 1 línea · F001-45871/)).toBeInTheDocument();
  // Moneda no vino en la lectura: queda la de siempre, y el RUC se marca como faltante.
  expect(document.querySelector('input[name=currency]')).toHaveValue('PEN');
  expect(screen.getByLabelText(/^RUC emisor/).closest('.invoice-field')).toHaveClass('invoice-field--missing');
  expect(screen.getByLabelText(/^Total/).closest('.invoice-field')).toHaveClass('invoice-field--read');
});

it('«Volver a leer» pregunta antes de reemplazar lo corregido a mano y permite conservarlo', async () => {
  renderForm();
  await screen.findByRole('button', { name: /Leer datos de la factura/ });
  await attachPdf();
  extract.mockResolvedValueOnce(reading({ total: '118.00', tax: '18.00' }));
  fireEvent.click(screen.getByRole('button', { name: /Leer datos de la factura/ }));
  await waitFor(() => expect(screen.getByLabelText(/^Total/)).toHaveValue(118));

  fireEvent.change(screen.getByLabelText(/^Total/), { target: { value: '120' } });
  extract.mockResolvedValueOnce(reading({ total: '118', tax: '18.5' }));
  fireEvent.click(screen.getByRole('button', { name: /Volver a leer/ }));

  const dialog = await screen.findByText('¿Reemplazar lo que escribiste?');
  const modal = dialog.closest('.modal-content') as HTMLElement;
  expect(within(modal).getByText('120')).toBeInTheDocument();
  expect(within(modal).getByText('118')).toBeInTheDocument();
  fireEvent.click(within(modal).getByRole('button', { name: 'Conservar lo que escribí' }));

  expect(screen.getByLabelText(/^Total/)).toHaveValue(120);
  // Lo que no estaba en conflicto sí se actualizó.
  expect(screen.getByLabelText(/^IGV/)).toHaveValue(18.5);
});

it('si falla guardar la foto, «Guardar sin la foto» reenvía sin adjuntos y conserva lo leído', async () => {
  const onSaved = renderForm();
  await screen.findByRole('button', { name: /Leer datos de la factura/ });
  await attachPdf();
  extract.mockResolvedValue(reading({
    documentType: 'Factura', issuerRuc: '20601234567', issuerName: 'Distribuidora SAC', issueDate: '2026-11-20',
    taxableSubtotal: '100', tax: '18', total: '118',
  }));
  fireEvent.click(screen.getByRole('button', { name: /Leer datos de la factura/ }));
  await waitFor(() => expect(screen.getByLabelText(/^Total/)).toHaveValue(118));

  create.mockRejectedValueOnce({ isAxiosError: true, response: { status: 503, data: { error: 'Almacenamiento de adjuntos no disponible' } } });
  create.mockResolvedValueOnce({ id: 'inv-1' });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar comprobante' }));

  const retry = await screen.findByRole('button', { name: 'Guardar sin la foto' });
  expect(screen.getByText(/Tus datos siguen aquí/)).toBeInTheDocument();
  expect(create.mock.calls[0][0].getAll('attachments')).toHaveLength(1);
  fireEvent.click(retry);

  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const second = create.mock.calls[1][0];
  expect(second.getAll('attachments')).toHaveLength(0);
  expect(second.get('total')).toBe('118');
  expect(second.get('issuerName')).toBe('Distribuidora SAC');
  // Sin serie ni número no se envían (son opcionales).
  expect(second.has('series')).toBe(false);
  expect(second.has('number')).toBe(false);
  // Registrar compra sigue recibiendo las líneas leídas.
  expect(onSaved.mock.calls[0][1]).toMatchObject({ items: [{ description: 'Guantes', unitsPerPackage: 100 }] });
});

it('un comprobante repetido muestra el mensaje y el enlace a la factura existente', async () => {
  renderForm();
  await screen.findByRole('button', { name: /Leer datos de la factura/ });
  await attachPdf();
  extract.mockResolvedValue(reading({
    documentType: 'Factura', series: 'F001', number: '45871', issuerRuc: '20601234567', issuerName: 'Distribuidora SAC',
    issueDate: '2026-11-20', taxableSubtotal: '100', tax: '18', total: '118',
  }));
  fireEvent.click(screen.getByRole('button', { name: /Leer datos de la factura/ }));
  await waitFor(() => expect(screen.getByLabelText(/^Total/)).toHaveValue(118));

  create.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 409, data: { error: 'Ese comprobante ya está registrado: Factura F001-45871 de Distribuidora SAC.', existingId: 'inv-9' } },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar comprobante' }));

  const link = await screen.findByRole('link', { name: /Ver la factura ya registrada/ });
  expect(link).toHaveAttribute('href', '/invoices/inv-9');
  expect(screen.getByRole('alert')).toHaveTextContent('Ese comprobante ya está registrado');
  expect(create.mock.calls[0][0].get('series')).toBe('F001');
});

it('el error de lectura aparece junto al botón de leer', async () => {
  renderForm();
  await screen.findByRole('button', { name: /Leer datos de la factura/ });
  await attachPdf();
  extract.mockRejectedValue({ isAxiosError: true, code: 'ECONNABORTED' });
  fireEvent.click(screen.getByRole('button', { name: /Leer datos de la factura/ }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('tardó demasiado');
  expect(alert.closest('.invoice-read__actions')).not.toBeNull();
});

it('sin almacenamiento avisa antes y no envía la foto', async () => {
  defaults.mockResolvedValue({ ...baseDefaults, storageAvailable: false });
  renderForm();
  expect(await screen.findByText(/la foto no quedará guardada/)).toBeInTheDocument();
  await attachPdf();
  extract.mockResolvedValue(reading({
    documentType: 'Boleta', issuerRuc: '20601234567', issuerName: 'Farmacia SAC', issueDate: '2026-11-20',
    taxableSubtotal: '10', tax: '1.8', total: '11.8',
  }));
  fireEvent.click(screen.getByRole('button', { name: /Leer datos de la factura/ }));
  await waitFor(() => expect(screen.getByLabelText(/^Total/)).toHaveValue(11.8));
  create.mockResolvedValueOnce({ id: 'inv-2' });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar comprobante' }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0].getAll('attachments')).toHaveLength(0);
});
