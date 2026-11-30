import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ScanText } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  INVOICE_CATEGORY_LABELS,
  invoicesService,
  type ExtractedInvoice,
  type InvoiceCategory,
  type InvoiceDefaults,
  type InvoiceDetail,
} from '../services/invoices.service';
import { FormSelect } from './FormSelect';
import { Modal } from './Modal';
import { Select } from './Select';
import { InvoiceAttachmentPicker } from './InvoiceAttachmentPicker';
import {
  customerFields,
  defaultFields,
  entryFieldOptions,
  entryFields,
  entryGroups,
  type InvoiceField,
} from './invoiceFields';
import {
  INVOICE_MAX_FILE_BYTES,
  INVOICE_MAX_FILES,
  INVOICE_MAX_READ_TOTAL_BYTES,
  formatMegabytes,
} from '../utils/imageResize';
import {
  applyReadMerge,
  fileKey,
  normalizeFieldValue,
  planReadMerge,
  readConflicts,
  readErrorMessage,
  readSummary,
  saveErrorInfo,
  seriesNumberError,
  type FieldValues,
  type ReadPlan,
} from '../utils/invoiceEntry';

interface InvoiceEntryFormProps {
  initialInvoice?: InvoiceDetail;
  /** Fija el tipo (ej. la factura de una compra siempre es de Productos). */
  fixedCategory?: InvoiceCategory;
  /** `extracted`: lo leído con IA en este formulario, si se usó (sus líneas sirven para la compra). */
  onSaved: (invoice: { id: string }, extracted?: ExtractedInvoice) => void;
  /** Botón Cancelar: un enlace (página) o una acción (modal). */
  cancel: ReactNode;
  /**
   * Si el comprobante ya estaba registrado (409), ofrecer «Usar la ya
   * registrada» en vez de solo enlazarla (p. ej. desde Registrar compra).
   */
  onUseExisting?: (invoiceId: string) => void;
  /**
   * Preparar sin guardar: el formulario valida y entrega los datos (con los
   * adjuntos) en vez de registrarlos. La factura de una compra se guarda recién
   * al registrar la compra, para no dejar facturas sueltas si la compra no sigue.
   */
  onPrepared?: (data: FormData, extracted?: ExtractedInvoice) => void;
  /** Factura ya preparada que se vuelve a abrir para corregirla (datos, adjuntos y lo leído). */
  prepared?: { data: FormData; extracted?: ExtractedInvoice };
}

/** Los valores de una factura preparada, para volver a abrir su formulario. */
function preparedAsInvoice(data: FormData): InvoiceDetail {
  const entries = [...data.entries()].filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return Object.fromEntries(entries) as unknown as InvoiceDetail;
}

const preparedFiles = (data?: FormData) =>
  (data?.getAll('attachments') ?? []).filter((file): file is File => file instanceof File);

function initialValues(invoice?: InvoiceDetail): FieldValues {
  const values: FieldValues = {};
  for (const field of entryFields) {
    const raw = invoice?.[field.name];
    values[field.name] = raw == null || raw === '' ? field.defaultValue ?? '' : normalizeFieldValue(field.name, String(raw));
  }
  return values;
}

const fieldLabel = (name: string) => entryFields.find(field => field.name === name)?.label ?? name;
const displayValue = (name: string, value: string) =>
  !value ? '(vacío)' : name === 'paymentCondition' && value === 'Contado' ? 'Al contado' : value;

/**
 * Formulario de un comprobante de compra. Lo usa Facturas y también Inventario,
 * para registrar la factura de una compra sin salir de la pantalla.
 *
 * Si el admin configuró la lectura con IA, al registrar se adjunta primero la
 * foto o el PDF y «Leer datos de la factura» llena los campos; la persona los
 * revisa contra el comprobante antes de guardar. Nada se guarda al leer.
 *
 * Los campos son controlados para poder combinar una lectura con lo que la
 * persona ya escribió: antes cada lectura volvía a montar el formulario y
 * borraba, sin aviso, las correcciones hechas a mano.
 */
export function InvoiceEntryForm({ initialInvoice, fixedCategory, onSaved, cancel, onUseExisting, onPrepared, prepared }: InvoiceEntryFormProps) {
  const { modules } = useAuth();
  const idPrefix = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saveIssue, setSaveIssue] = useState<{ storage: boolean; existingId?: string }>({ storage: false });
  const [loadError, setLoadError] = useState('');
  const [defaults, setDefaults] = useState<InvoiceDefaults>();
  const [retainedIds, setRetainedIds] = useState(initialInvoice?.attachments.map(file => file.id) ?? []);
  const [newFiles, setNewFiles] = useState<File[]>(() => preparedFiles(prepared?.data));
  const [preparing, setPreparing] = useState(false);
  // Valores del formulario y los que tenía al llenarse por última vez (al abrir
  // o con la última lectura): la diferencia es lo que la persona cambió a mano.
  const startingInvoice = prepared ? preparedAsInvoice(prepared.data) : initialInvoice;
  const [values, setValues] = useState<FieldValues>(() => initialValues(startingInvoice));
  const [baseline, setBaseline] = useState<FieldValues>(() => initialValues(startingInvoice));
  const [readMarked, setReadMarked] = useState<string[]>([]);
  const [extracted, setExtracted] = useState<ExtractedInvoice | null>(prepared?.extracted ?? null);
  const [readKeys, setReadKeys] = useState<string[]>(() => (prepared?.extracted ? preparedFiles(prepared.data).map(fileKey) : []));
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  const [pendingPlan, setPendingPlan] = useState<ReadPlan | null>(null);

  useEffect(() => {
    const request = new AbortController();
    invoicesService.defaults(request.signal)
      .then(setDefaults)
      .catch(err => {
        if (!request.signal.aborted) setLoadError(saveErrorInfo(err, 'No se pudieron cargar los datos del cliente').message);
      });
    return () => request.abort();
  }, []);

  // Al editar se muestra el cliente guardado en el comprobante.
  const customer = initialInvoice ?? defaults;
  const categories = defaults?.categories ?? [];
  const forcedCategory = fixedCategory ?? (categories.length === 1 ? categories[0] : undefined);
  const canRead = !initialInvoice && !!defaults?.aiAvailable;
  // Sin dato (servidor antiguo) se asume que sí hay almacenamiento.
  const storageAvailable = defaults?.storageAvailable !== false;
  const busy = saving || reading || preparing;
  const filesChangedSinceRead = !!extracted && newFiles.map(fileKey).join('|') !== readKeys.join('|');

  function setField(name: string, value: string) {
    setValues(current => ({ ...current, [name]: value }));
    // Lo que se toca deja de ser «leído»: ya es de la persona.
    setReadMarked(marked => (marked.includes(name) ? marked.filter(n => n !== name) : marked));
  }

  function applyPlan(plan: ReadPlan, keepMine: boolean) {
    const merged = applyReadMerge(plan, values, baseline, keepMine);
    setValues(merged.values);
    setBaseline(merged.baseline);
    setReadMarked(merged.readMarked);
    setPendingPlan(null);
  }

  async function readInvoice() {
    if (!newFiles.length || busy) return;
    const total = newFiles.reduce((sum, file) => sum + file.size, 0);
    if (total > INVOICE_MAX_READ_TOTAL_BYTES) {
      setReadError(`Los archivos pesan ${formatMegabytes(total)} en total; para leerlos juntos el máximo es ${formatMegabytes(INVOICE_MAX_READ_TOTAL_BYTES)}. Quita alguno o tómalos más cerca.`);
      return;
    }
    setReadError('');
    setReading(true);
    let result: ExtractedInvoice;
    try {
      result = await invoicesService.extract(newFiles);
    } catch (err) {
      setReadError(readErrorMessage(err));
      return;
    } finally {
      setReading(false);
    }
    // Las líneas y avisos se guardan siempre: Registrar compra usa las líneas
    // nuevas aunque la persona conserve sus datos del encabezado.
    setExtracted(result);
    setReadKeys(newFiles.map(fileKey));
    const plan = planReadMerge(values, baseline, result.fields, entryFieldOptions);
    if (readConflicts(plan).length) setPendingPlan(plan);
    else applyPlan(plan, false);
  }

  async function save(form: HTMLFormElement, withoutFiles: boolean) {
    if (saving || !defaults) return;
    const pairError = seriesNumberError(values.series ?? '', values.number ?? '');
    if (pairError) {
      setError(pairError);
      setSaveIssue({ storage: false });
      return;
    }
    // Sin almacenamiento la foto solo sirve para leer: no se envía.
    const attachments = withoutFiles || !storageAvailable ? [] : newFiles;
    if (attachments.length + retainedIds.length > INVOICE_MAX_FILES || attachments.some(file => file.size > INVOICE_MAX_FILE_BYTES)) {
      setError(`Adjunta hasta ${INVOICE_MAX_FILES} archivos de ${formatMegabytes(INVOICE_MAX_FILE_BYTES)} como máximo cada uno.`);
      setSaveIssue({ storage: false });
      return;
    }
    const data = new FormData(form);
    // Los adjuntos (subidos o fotos tomadas) viven en el estado del selector;
    // se envían en el mismo campo "attachments" de siempre.
    data.delete('attachments');
    attachments.forEach(file => data.append('attachments', file, file.name));
    // Serie y número son opcionales: vacíos no se envían, salvo al editar un
    // comprobante que los tenía y la persona los borró ('' = quitarlos).
    const series = normalizeFieldValue('series', values.series);
    const number = normalizeFieldValue('number', values.number);
    const hadDocumentNumber = !!(initialInvoice?.series || initialInvoice?.number);
    if (series || number || hadDocumentNumber) {
      data.set('series', series);
      data.set('number', number);
    } else {
      data.delete('series');
      data.delete('number');
    }
    if (forcedCategory) data.set('category', forcedCategory);
    if (initialInvoice) {
      data.set('revision', String(initialInvoice.revision));
      data.set('retainedAttachmentIds', JSON.stringify(retainedIds));
    }
    setError('');
    setSaveIssue({ storage: false });
    if (onPrepared) {
      onPrepared(data, extracted ?? undefined);
      return;
    }
    setSaving(true);
    try {
      const invoice = initialInvoice ? await invoicesService.update(initialInvoice.id, data) : await invoicesService.create(data);
      onSaved(invoice, extracted ?? undefined);
    } catch (err) {
      const info = saveErrorInfo(err);
      setError(info.message);
      setSaveIssue({ storage: info.storage && attachments.length > 0, existingId: info.existingId });
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation(); // dentro de un modal, no enviar el formulario de atrás
    void save(event.currentTarget, false);
  }

  function saveWithoutFiles() {
    const form = formRef.current;
    if (form && form.reportValidity()) void save(form, true);
  }

  const missingAfterRead = (field: InvoiceField) => !!extracted && !!field.required && !values[field.name]?.trim();

  const readPanel = canRead && (
    <div className="invoice-read__actions">
      <button type="button" className="btn btn-primary" onClick={readInvoice} disabled={newFiles.length === 0 || busy}>
        <ScanText size={16} aria-hidden="true" /> {reading ? 'Leyendo el comprobante…' : extracted ? 'Volver a leer' : 'Leer datos de la factura'}
      </button>
      <small>
        {newFiles.length === 0
          ? 'Adjunta el comprobante y el sistema llena los datos por ti. También puedes llenarlos a mano.'
          : newFiles.length > 1
            ? `Se leerán los ${newFiles.length} archivos, en orden, como un solo comprobante. Tú revisas antes de guardar.`
            : 'El sistema llena los datos; tú los revisas antes de guardar.'}
      </small>
      {readError && <p className="invoice-error invoice-read__error" role="alert">{readError}</p>}
    </div>
  );

  const attachmentsPanel = (
    <fieldset className={`invoice-panel${canRead ? ' invoice-read' : ''}`} disabled={saving || reading}>
      <legend>{canRead ? 'Foto o PDF del comprobante' : <>Adjuntos <span className="invoice-optional">Opcional</span></>}</legend>
      {initialInvoice && initialInvoice.attachments.length > 0 && <div className="invoice-existing-files">
        <p>Conserva los archivos marcados. Los que desmarques se eliminarán al guardar.</p>
        {initialInvoice.attachments.map(file => <label key={file.id}>
          <input type="checkbox" checked={retainedIds.includes(file.id)} onChange={event => setRetainedIds(ids => event.target.checked ? [...ids, file.id] : ids.filter(id => id !== file.id))} />
          <span>{file.fileName}</span>
        </label>)}
      </div>}
      {!storageAvailable && (
        <p className="invoice-notice" role="note">
          <AlertTriangle size={16} aria-hidden="true" />
          {canRead
            ? 'Se leerán los datos, pero la foto no quedará guardada con el comprobante: el sistema no tiene dónde guardar archivos. Avisa al administrador.'
            : 'El sistema no tiene dónde guardar archivos por ahora: el comprobante se guarda sin adjuntos. Avisa al administrador.'}
        </p>
      )}
      {(canRead || storageAvailable) && (
        <div className="invoice-fields">
          <div className="invoice-field-wide">
            <span id={`${idPrefix}-files`}>Fotos o PDF del comprobante</span>
            <InvoiceAttachmentPicker
              files={newFiles}
              onChange={setNewFiles}
              maxFiles={INVOICE_MAX_FILES - retainedIds.length}
              disabled={saving || reading}
              onPreparingChange={setPreparing}
            />
            <small>
              Hasta {INVOICE_MAX_FILES} fotos (de cualquier tipo, también HEIC del iPhone) o PDF de {formatMegabytes(INVOICE_MAX_FILE_BYTES)} cada uno; las fotos se achican solas.
              En el celular, «Tomar foto» abre la cámara.
            </small>
          </div>
        </div>
      )}
      {readPanel}
      {extracted && (
        <div className="invoice-read__result" role="status">
          <strong>
            {readSummary(extracted, readKeys.length)}{extracted.documentNumber && ` · ${extracted.documentNumber}`}.
            Revisa los datos contra el comprobante antes de guardar.
          </strong>
          {(extracted.warnings.length > 0 || filesChangedSinceRead) && (
            <ul>
              {filesChangedSinceRead && <li>Cambiaste los archivos después de leer: pulsa «Volver a leer» para incluirlos.</li>}
              {extracted.warnings.map(warning => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          <p className="invoice-read__legend">
            <span className="invoice-field-badge">Leído</span> lo llenó la lectura ·{' '}
            <span className="invoice-field-badge invoice-field-badge--missing">Falta</span> no se leyó: llénalo a mano
          </p>
        </div>
      )}
    </fieldset>
  );

  const fieldsProps = { values, readMarked, idPrefix, onChange: setField, missing: missingAfterRead };

  return (
    <form className="invoice-form" onSubmit={submit} ref={formRef}>
      {canRead && attachmentsPanel}
      <div className="invoice-form-layout">
        <section className="invoice-form-column" aria-label="Datos del comprobante">
          {!forcedCategory && categories.length > 1 && (
            <fieldset className="invoice-panel" disabled={saving}>
              <legend>Tipo de factura</legend>
              <div className="invoice-fields">
                <label className="invoice-field-wide">
                  <span>¿Es de tratamientos o de productos?<span className="invoice-required" aria-hidden="true"> *</span></span>
                  <FormSelect
                    name="category"
                    required
                    defaultValue={initialInvoice?.category ?? 'treatments'}
                    options={categories.map(c => ({ value: c, label: INVOICE_CATEGORY_LABELS[c] }))}
                  />
                </label>
              </div>
            </fieldset>
          )}
          {entryGroups.map(group => (
            <fieldset className="invoice-panel" key={group.title} disabled={saving || reading}>
              <legend>{group.title}</legend>
              <InvoiceFormFields fields={group.fields} {...fieldsProps} />
            </fieldset>
          ))}
        </section>
        <div className="invoice-form-column">
          <section className="invoice-form-column invoice-form-defaults" aria-label="Moneda, pago y cliente">
            <fieldset className="invoice-panel" disabled={saving || reading}>
              <legend>Moneda y pago</legend>
              <InvoiceFormFields fields={defaultFields} {...fieldsProps} />
            </fieldset>
            <section className="invoice-panel invoice-customer" aria-labelledby={`${idPrefix}-customer`}>
              <h3 id={`${idPrefix}-customer`}>Cliente del comprobante</h3>
              {customer ? (
                <dl>
                  {customerFields.map(field => (
                    <div key={field.name}><dt>{field.label}</dt><dd>{customer[field.name]}</dd></div>
                  ))}
                </dl>
              ) : loadError ? <p className="invoice-error" role="alert">{loadError}</p> : <p role="status">Cargando datos del cliente…</p>}
            </section>
          </section>
          {!canRead && attachmentsPanel}
        </div>
      </div>
      {error && (
        <div className="invoice-save-error" role="alert">
          <p className="invoice-error">{error}</p>
          {saveIssue.storage && (
            <>
              <p>Puedes guardarlo sin la foto y adjuntarla después, editando el comprobante.</p>
              <button type="button" className="btn btn-secondary" onClick={saveWithoutFiles} disabled={saving}>Guardar sin la foto</button>
            </>
          )}
          {saveIssue.existingId && (
            <div className="invoice-actions">
              {modules.invoices.view && (
                <Link to={`/invoices/${saveIssue.existingId}`} target="_blank" rel="noopener noreferrer">
                  Ver la factura ya registrada (se abre en otra pestaña)
                </Link>
              )}
              {onUseExisting && (
                <button type="button" className="btn btn-secondary" onClick={() => onUseExisting(saveIssue.existingId!)}>
                  Usar la ya registrada
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <div className="invoice-actions invoice-form-actions">
        {cancel}
        <button className="btn btn-primary" type="submit" disabled={busy || !defaults}>{saving ? 'Guardando…' : onPrepared ? 'Usar esta factura' : 'Guardar comprobante'}</button>
      </div>

      <Modal isOpen={!!pendingPlan} onClose={() => pendingPlan && applyPlan(pendingPlan, true)} title="¿Reemplazar lo que escribiste?" size="small">
        {pendingPlan && <ReadConflictBody plan={pendingPlan} onChoose={keepMine => applyPlan(pendingPlan, keepMine)} />}
      </Modal>
    </form>
  );
}

function ReadConflictBody({ plan, onChoose }: { plan: ReadPlan; onChoose: (keepMine: boolean) => void }) {
  const conflicts = readConflicts(plan);
  const others = plan.changes.length - conflicts.length;
  return (
    <div className="invoice-conflict">
      <p>
        Cambiaste a mano {conflicts.length === 1 ? 'un campo' : `${conflicts.length} campos`} y la lectura trae otro dato.
        {others > 0 && ` Los otros ${others === 1 ? 'campo se llena' : `${others} campos se llenan`} con lo leído igual.`}
      </p>
      <div className="invoice-conflict__table" role="table" aria-label="Lo que se reemplazaría">
        <div role="row" className="invoice-conflict__head">
          <span role="columnheader">Campo</span><span role="columnheader">Lo que escribiste</span><span role="columnheader">Lo leído</span>
        </div>
        {conflicts.map(change => (
          <div role="row" key={change.name}>
            <span role="rowheader">{fieldLabel(change.name)}</span>
            <span role="cell" data-label="Lo que escribiste">{displayValue(change.name, change.mine)}</span>
            <span role="cell" data-label="Lo leído">{displayValue(change.name, change.read)}</span>
          </div>
        ))}
      </div>
      <div className="invoice-actions invoice-conflict__actions">
        <button type="button" className="btn btn-secondary" onClick={() => onChoose(true)}>Conservar lo que escribí</button>
        <button type="button" className="btn btn-primary" onClick={() => onChoose(false)}>Usar lo leído</button>
      </div>
    </div>
  );
}

interface FieldsProps {
  fields: InvoiceField[];
  values: FieldValues;
  readMarked: string[];
  idPrefix: string;
  onChange: (name: string, value: string) => void;
  missing: (field: InvoiceField) => boolean;
}

function InvoiceFormFields({ fields, values, readMarked, idPrefix, onChange, missing }: FieldsProps) {
  return (
    <div className="invoice-fields">
      {fields.map(field => {
        const id = `${idPrefix}-${field.name}`;
        const isRead = readMarked.includes(field.name);
        const isMissing = missing(field);
        const className = [
          field.wide && 'invoice-field-wide',
          'invoice-field',
          isRead && 'invoice-field--read',
          isMissing && 'invoice-field--missing',
        ].filter(Boolean).join(' ');
        const value = values[field.name] ?? '';
        return (
          <div key={field.name} className={className}>
            <label htmlFor={id}>
              {field.label}{field.required && <span className="invoice-required" aria-hidden="true"> *</span>}
              {isRead && <span className="invoice-field-badge">Leído</span>}
              {isMissing && <span className="invoice-field-badge invoice-field-badge--missing">Falta</span>}
            </label>
            {field.options ? (
              <>
                <Select
                  id={id}
                  name={field.name}
                  value={value}
                  onChange={event => onChange(field.name, event.target.value)}
                  required={field.required}
                  placeholder={field.defaultValue ? undefined : 'Selecciona una opción'}
                  options={field.options.map(option => ({ value: option, label: option === 'Contado' ? 'Al contado' : option }))}
                />
                {/* El input oculto del Select no se valida: este sí, y el navegador avisa si queda vacío. */}
                {field.required && (
                  <input className="sr-only" tabIndex={-1} aria-hidden="true" required value={value} onChange={() => undefined} />
                )}
              </>
            ) : (
              <input
                id={id}
                name={field.name}
                value={value}
                onChange={event => onChange(field.name, field.uppercase ? event.target.value.toUpperCase() : event.target.value)}
                required={field.required}
                type={field.type === 'amount' ? 'number' : field.type ?? 'text'}
                min={field.type === 'amount' ? '0' : undefined}
                max={field.type === 'amount' ? '9999999999.99' : undefined}
                step={field.type === 'amount' ? '0.01' : undefined}
                pattern={field.pattern}
                maxLength={field.maxLength}
                inputMode={field.inputMode}
                placeholder={field.placeholder}
                autoCapitalize={field.uppercase ? 'characters' : undefined}
                aria-invalid={isMissing || undefined}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
