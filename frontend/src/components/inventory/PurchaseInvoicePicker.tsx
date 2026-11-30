import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FilePlus2, FileSearch, FileText, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { Modal } from '../Modal';
import { InvoiceEntryForm } from '../InvoiceEntryForm';
import { invoicesService, type ExtractedInvoice, type ExtractedInvoiceItem } from '../../services/invoices.service';
import {
  apiErrorMessage,
  formatDateOnly,
  formatInvoiceAmount,
  inventoryService,
  type InvoiceSummary,
} from '../../services/inventory.service';
import { isPurchaseDocument } from './purchaseLines';
import { isPendingInvoice, pendingFromForm, type PurchaseInvoiceValue } from './pendingInvoice';

interface PurchaseInvoicePickerProps {
  value: PurchaseInvoiceValue | null;
  onChange: (invoice: PurchaseInvoiceValue | null) => void;
  /**
   * Registrar compra: la factura nueva solo se prepara aquí y se guarda al
   * registrar la compra. Sin esto (adjuntarla a una compra ya registrada) se
   * guarda en el momento.
   */
  deferRegistration?: boolean;
  /**
   * Líneas leídas con IA de la factura recién registrada: la compra las
   * propone como productos. Sin esta función (adjuntar la factura a una compra
   * ya registrada) las líneas no se proponen: el stock ya se sumó.
   */
  onItemsRead?: (items: ExtractedInvoiceItem[]) => void;
  disabled?: boolean;
  /** Texto de ayuda junto a los botones. */
  hint?: string;
}

/**
 * Factura de una compra: se registra en el momento (mismo formulario de
 * Facturas, fijado como Productos) o se elige una de Productos ya registrada
 * que todavía no tenga compra. Queda visible también en Facturas.
 */
export function PurchaseInvoicePicker({ value, onChange, deferRegistration, onItemsRead, disabled, hint }: PurchaseInvoicePickerProps) {
  const { modules } = useAuth();
  const canRegister = modules.invoices.create;
  const canPick = modules.invoices.view;
  const [registerOpen, setRegisterOpen] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const [available, setAvailable] = useState<InvoiceSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Se registró una nota de crédito/débito: queda en Facturas, pero no es una compra.
  const [notPurchaseType, setNotPurchaseType] = useState<string | null>(null);

  if (!canRegister && !canPick) {
    return <p className="purchase-invoice__hint">No tienes acceso a Facturas: la compra se registrará sin factura.</p>;
  }

  const openPicker = async () => {
    setPickOpen(true);
    setAvailable(null);
    setError(null);
    try {
      setAvailable(await inventoryService.getAvailableInvoices());
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudieron cargar las facturas'));
    }
  };

  // Se decide con el tipo guardado (la persona pudo corregir lo leído por la
  // IA en el formulario), no con el leído. Si no se puede consultar, vale el
  // leído; nunca se supone «Factura».
  const handleRegistered = async ({ id }: { id: string }, extracted?: ExtractedInvoice) => {
    setRegisterOpen(false);
    setNotPurchaseType(null);
    let summary: InvoiceSummary;
    try {
      summary = await invoicesService.detail(id, new AbortController().signal);
    } catch {
      const fields = extracted?.fields ?? {};
      summary = {
        id,
        documentType: fields.documentType ?? '',
        issuerRuc: fields.issuerRuc ?? '',
        issuerName: fields.issuerName ?? 'Comprobante registrado',
        issueDate: fields.issueDate ?? new Date().toISOString(),
        currency: fields.currency ?? 'PEN',
        total: fields.total ?? '0',
      };
    }
    if (summary.documentType && !isPurchaseDocument(summary.documentType)) {
      setNotPurchaseType(summary.documentType);
      return;
    }
    // Primero la factura y después sus líneas: al cambiar de factura la compra
    // limpia las líneas leídas de la anterior.
    onChange(summary);
    if (onItemsRead && extracted?.items.length) onItemsRead(extracted.items);
  };

  const handlePrepared = (form: FormData, extracted?: ExtractedInvoice) => {
    const pending = pendingFromForm(form);
    setRegisterOpen(false);
    setNotPurchaseType(null);
    if (pending.documentType && !isPurchaseDocument(pending.documentType)) {
      setNotPurchaseType(pending.documentType);
      return;
    }
    onChange(pending);
    if (onItemsRead && extracted?.items.length) onItemsRead(extracted.items);
  };

  const pending = isPendingInvoice(value);

  return (
    <div className="purchase-invoice">
      {value ? (
        <div className="purchase-invoice__selected">
          <FileText size={20} aria-hidden />
          <div>
            <strong>{value.documentType}{(value).series && (value).number ? ` ${(value).series}-${(value).number}` : ''} · {value.issuerName}</strong>
            <span>
              {[value.issuerRuc && `RUC ${value.issuerRuc}`, value.issueDate && formatDateOnly(value.issueDate), formatInvoiceAmount(value)]
                .filter(Boolean).join(' · ')}
            </span>
            {pending && (
              <span className="purchase-invoice__pending">
                Se guardará en Facturas al registrar la compra. Si sales sin registrarla, no se guarda.
              </span>
            )}
          </div>
          <button type="button" className="purchase-invoice__remove" onClick={() => onChange(null)} disabled={disabled} aria-label="Quitar la factura">
            <X size={16} />
          </button>
        </div>
      ) : (
        <div className="purchase-invoice__actions">
          {canRegister && (
            <button type="button" className="action-btn secondary" onClick={() => setRegisterOpen(true)} disabled={disabled}>
              <FilePlus2 size={16} aria-hidden /> Registrar factura
            </button>
          )}
          {canPick && (
            <button type="button" className="action-btn secondary" onClick={openPicker} disabled={disabled}>
              <FileSearch size={16} aria-hidden /> Elegir una ya registrada
            </button>
          )}
          <span className="purchase-invoice__hint">
            {hint ?? 'Opcional. Queda también en Facturas, como «Productos» (aunque la compra sea de insumos).'}
          </span>
        </div>
      )}

      {notPurchaseType && (
        <div className="alert alert-warning" role="alert">
          Ese comprobante es una {notPurchaseType.toLowerCase()}:{' '}
          {deferRegistration ? 'no corresponde a una compra y no se guardó (regístralo en Facturas si lo necesitas).' : 'quedó guardado en Facturas, pero no suma stock.'}
          {' '}Si devolviste productos al proveedor, regístralo en{' '}
          {modules.inventory.return ? <Link to="/inventory/returns/new">Devoluciones</Link> : 'Devoluciones'}.
        </div>
      )}

      <Modal isOpen={registerOpen} onClose={() => setRegisterOpen(false)} title="Factura de la compra" size="large">
        {registerOpen && (
          <InvoiceEntryForm
            fixedCategory="products"
            onSaved={handleRegistered}
            {...(deferRegistration && { onPrepared: handlePrepared })}
            cancel={<button type="button" className="btn btn-secondary" onClick={() => setRegisterOpen(false)}>Cancelar</button>}
          />
        )}
      </Modal>

      <Modal isOpen={pickOpen} onClose={() => setPickOpen(false)} title="Elegir factura de productos" size="medium">
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {!available && !error && <p role="status">Cargando facturas…</p>}
        {available && available.length === 0 && (
          <p className="purchase-invoice__hint">No hay facturas ni boletas de Productos sin compra. Registra una nueva.</p>
        )}
        {available && available.length > 0 && (
          <ul className="purchase-invoice__list">
            {available.map(invoice => (
              <li key={invoice.id}>
                <button type="button" onClick={() => { setNotPurchaseType(null); onChange(invoice); setPickOpen(false); }}>
                  <strong>{invoice.documentType}{(invoice).series && (invoice).number ? ` ${(invoice).series}-${(invoice).number}` : ''} · {invoice.issuerName}</strong>
                  <span>RUC {invoice.issuerRuc} · {formatDateOnly(invoice.issueDate)} · {formatInvoiceAmount(invoice)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </div>
  );
}
