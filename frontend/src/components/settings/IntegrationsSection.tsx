import { CrmIntegrationSettings } from '../CrmIntegrationSettings';
import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ExternalLink, FlaskConical, Info, Loader2, Plug, ScanText, Unplug } from 'lucide-react';
import { Select } from '../Select';
import { ConfirmModal } from '../ConfirmModal';
import { InvoiceAttachmentPicker } from '../InvoiceAttachmentPicker';
import { entryFields } from '../invoiceFields';
import { apiErrorMessage } from '../../utils/apiError';
import { INVOICE_MAX_FILES } from '../../utils/imageResize';
import { readErrorMessage, readSummary } from '../../utils/invoiceEntry';
import {
  AiModel,
  InvoiceAiStatus,
  InvoiceAiTestResult,
  integrationsService,
} from '../../services/integrations.service';
import type { ExtractedInvoiceFields } from '../../services/invoices.service';
import '../../styles/mail-settings.css';
import '../../styles/invoices.css';

type Busy = 'models' | 'save' | 'remove' | 'test' | null;
type Notice = { kind: 'ok' | 'error'; text: string } | null;

const dateTime = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', dateStyle: 'medium', timeStyle: 'short' });
const formatDateTime = (value: string) => dateTime.format(new Date(value));

/**
 * Configuración -> Integraciones (sólo admin). Por ahora una: la clave de
 * Google Gemini con la que Inventario lee la factura de una compra a partir
 * de su foto o PDF. La clave se guarda cifrada y no vuelve a mostrarse.
 *
 * «Probar lectura» existe porque la lectura nunca se había probado contra
 * Gemini real antes de que la usara el personal: la admin sube un comprobante
 * de un proveedor y ve aquí mismo lo que se lee, sin guardar nada.
 */
export function IntegrationsSection() {
  const [status, setStatus] = useState<InvoiceAiStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [testFiles, setTestFiles] = useState<File[]>([]);
  const [testPreparing, setTestPreparing] = useState(false);
  const [testResult, setTestResult] = useState<InvoiceAiTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    integrationsService.getInvoiceAi()
      .then(s => {
        if (cancelled) return;
        setStatus(s);
        setModel(s.model);
        setEnabled(s.configured ? s.enabled : true);
      })
      .catch(err => { if (!cancelled) setLoadError(apiErrorMessage(err, 'No se pudo cargar la integración')); });
    return () => { cancelled = true; };
  }, []);

  if (loadError) return <Section><div className="mail-notice mail-notice--error"><AlertTriangle size={16} />{loadError}</div></Section>;
  if (!status) return <Section><div className="mail-loading"><Loader2 size={16} className="mail-spin" />Cargando...</div></Section>;

  const typedKey = apiKey.trim();
  // El modelo guardado siempre aparece, aunque todavía no se haya cargado la lista.
  const modelOptions = [
    ...(models ?? []).map(m => ({ value: m.id, label: m.label === m.id ? m.id : `${m.label} (${m.id})` })),
    ...(model && !(models ?? []).some(m => m.id === model) ? [{ value: model, label: model }] : []),
  ];

  /** Pide a Gemini los modelos de la cuenta: valida la clave y llena la lista. */
  const loadModels = async () => {
    setBusy('models');
    setNotice(null);
    try {
      const list = await integrationsService.listInvoiceAiModels(typedKey || undefined);
      setModels(list);
      if (list.length === 0) {
        setNotice({ kind: 'error', text: 'La clave funciona, pero la cuenta no tiene modelos que puedan leer documentos.' });
      } else {
        if (!list.some(m => m.id === model)) setModel(list[0].id);
        setNotice({ kind: 'ok', text: `La clave funciona: ${list.length} modelo(s) disponibles. Elige uno y guarda.` });
      }
    } catch (err) {
      setNotice({ kind: 'error', text: apiErrorMessage(err, 'No se pudo comprobar la clave') });
    } finally {
      setBusy(null);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!status.configured && !typedKey) return setNotice({ kind: 'error', text: 'Escribe la clave de API de Gemini.' });
    if (!model) return setNotice({ kind: 'error', text: 'Elige el modelo.' });
    setBusy('save');
    setNotice(null);
    try {
      setStatus(await integrationsService.saveInvoiceAi({ apiKey: typedKey || undefined, model, enabled }));
      setApiKey('');
      setNotice({ kind: 'ok', text: enabled ? 'Guardado. Al registrar la factura de una compra aparecerá «Leer datos de la factura».' : 'Guardado. La lectura queda en pausa: puedes probarla aquí antes de activarla.' });
    } catch (err) {
      setNotice({ kind: 'error', text: apiErrorMessage(err, 'No se pudo guardar la integración') });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('remove');
    setRemoveError(null);
    setNotice(null);
    try {
      setStatus(await integrationsService.removeInvoiceAi());
      setApiKey('');
      setModels(null);
      setTestResult(null);
      setConfirmRemove(false);
      setNotice({ kind: 'ok', text: 'Integración quitada.' });
    } catch (err) {
      setRemoveError(apiErrorMessage(err, 'No se pudo quitar la integración'));
    } finally {
      setBusy(null);
    }
  };

  const canTest = (!!typedKey || status.configured) && !!model;
  const runTest = async () => {
    if (!canTest || testFiles.length === 0 || busy || testPreparing) return;
    setBusy('test');
    setTestError(null);
    setTestResult(null);
    try {
      setTestResult(await integrationsService.testInvoiceAi(testFiles, { apiKey: typedKey || undefined, model }));
    } catch (err) {
      setTestError(readErrorMessage(err, 'No se pudo probar la lectura.'));
    } finally {
      setBusy(null);
    }
    // Con la clave guardada, la prueba actualiza «última lectura correcta / último fallo».
    if (!typedKey) {
      integrationsService.getInvoiceAi().then(setStatus).catch(() => undefined);
    }
  };

  const tone = !status.configured ? 'info' : status.enabled ? 'ok' : 'warn';
  const failedLast = !!status.lastErrorAt && (!status.lastSuccessAt || status.lastErrorAt > status.lastSuccessAt);

  return (
    <Section>
      <div className="settings-group">
        <label className="settings-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <ScanText size={16} aria-hidden /> Lectura de facturas con IA · Inventario
        </label>
        <p className="settings-hint">
          Sirve para <strong>Inventario</strong>: al registrar la factura de una compra, el sistema lee la foto o el PDF y
          llena solo los datos del comprobante (emisor, fecha, importes) y propone los productos que llegaron.
          La persona siempre revisa antes de guardar. Usa Google Gemini con la clave de la clínica.
        </p>

        <div className={`mail-status mail-status--${tone}`}>
          {tone === 'ok' ? <CheckCircle2 size={16} /> : tone === 'warn' ? <AlertTriangle size={16} /> : <Info size={16} />}
          <span>
            {!status.configured && 'Sin configurar: las facturas se llenan a mano.'}
            {status.configured && status.enabled && <>Activa con el modelo <strong>{status.model}</strong>{status.keyHint && <> · clave terminada en <code>{status.keyHint}</code></>}.</>}
            {status.configured && !status.enabled && 'En pausa: hay una clave guardada, pero las facturas se llenan a mano.'}
          </span>
        </div>

        {status.configured && (status.lastSuccessAt || status.lastErrorAt) && (
          <div className={`mail-status mail-status--${failedLast ? 'warn' : 'info'} invoice-ai-history`}>
            {failedLast ? <AlertTriangle size={16} /> : <Info size={16} />}
            <span>
              {status.lastSuccessAt
                ? <>Última lectura correcta: <strong>{formatDateTime(status.lastSuccessAt)}</strong>.</>
                : 'Todavía no hay una lectura correcta.'}
              {status.lastErrorAt && (
                <> Último fallo: <strong>{formatDateTime(status.lastErrorAt)}</strong>{status.lastErrorMessage && <> · {status.lastErrorMessage}</>}.</>
              )}
            </span>
          </div>
        )}

        {notice && (
          <div className={`mail-notice mail-notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
            {notice.kind === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
            {notice.text}
          </div>
        )}

        <form onSubmit={save}>
          <div className="mail-grid">
            <div className="mail-field">
              <label htmlFor="invoice-ai-key">Clave de API de Gemini</label>
              <input
                id="invoice-ai-key"
                type="password"
                value={apiKey}
                onChange={(e) => { setApiKey(e.target.value); setModels(null); }}
                placeholder={status.configured ? `•••• sin cambios${status.keyHint ? ` (termina en ${status.keyHint})` : ''}` : 'Pega aquí la clave'}
                autoComplete="new-password"
                spellCheck={false}
              />
            </div>
            <div className="mail-field">
              <label htmlFor="invoice-ai-model">Modelo</label>
              <Select
                id="invoice-ai-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                options={modelOptions}
                placeholder={modelOptions.length === 0 ? 'Comprueba la clave para ver los modelos' : undefined}
                disabled={modelOptions.length === 0}
              />
            </div>
          </div>

          <p className="mail-muted mail-muted--icon">
            <Info size={13} />
            <span>
              La clave se crea en{' '}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">
                Google AI Studio <ExternalLink size={12} aria-hidden="true" />
              </a>{' '}
              (se abre en otra pestaña), con la cuenta de Google de la clínica. Se guarda cifrada y no se vuelve a
              mostrar. Al leer una factura, su foto o PDF se envía a Google para procesarla, y cada lectura se cobra en esa cuenta.
            </span>
          </p>

          {/* Visible desde el primer guardado: así se puede guardar en pausa y probar
              antes de que el botón «Leer datos de la factura» le aparezca al personal. */}
          <label className="checkbox-modern" style={{ cursor: 'pointer', margin: '8px 0' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span className="checkbox-custom" />
            <span style={{ fontSize: 'var(--font-size-sm)' }}>Lectura activa</span>
          </label>

          <div className="mail-actions">
            <button type="button" className="mail-btn mail-btn--secondary" onClick={loadModels} disabled={!!busy || (!typedKey && !status.configured)}>
              {busy === 'models' ? <Loader2 size={14} className="mail-spin" /> : <Plug size={14} />}
              Comprobar clave y ver modelos
            </button>
            <button type="submit" className="mail-btn mail-btn--primary" disabled={!!busy}>
              {busy === 'save' && <Loader2 size={14} className="mail-spin" />}
              Guardar
            </button>
            {status.configured && (
              <button type="button" className="mail-btn mail-btn--ghost" onClick={() => { setRemoveError(null); setConfirmRemove(true); }} disabled={!!busy}>
                <Unplug size={14} />Quitar la clave
              </button>
            )}
          </div>
        </form>

        <section className="invoice-ai-test" aria-labelledby="invoice-ai-test-title">
          <h3 id="invoice-ai-test-title"><FlaskConical size={16} aria-hidden="true" /> Probar lectura</h3>
          <p className="settings-hint">
            Sube la foto o el PDF de un comprobante real de un proveedor (hasta {INVOICE_MAX_FILES} archivos, en orden) y mira lo que
            se lee. Usa la clave escrita arriba aunque no esté guardada, o la guardada, también con la lectura en pausa.
            No se guarda nada; la lectura se cobra en la cuenta de Google igual que una normal.
          </p>
          <InvoiceAttachmentPicker
            files={testFiles}
            onChange={files => { setTestFiles(files); setTestError(null); }}
            maxFiles={INVOICE_MAX_FILES}
            disabled={busy === 'test'}
            onPreparingChange={setTestPreparing}
          />
          <div className="mail-actions">
            <button
              type="button"
              className="mail-btn mail-btn--secondary"
              onClick={runTest}
              disabled={!!busy || testPreparing || testFiles.length === 0 || !canTest}
            >
              {busy === 'test' ? <Loader2 size={14} className="mail-spin" /> : <ScanText size={14} />}
              {busy === 'test' ? 'Leyendo…' : 'Probar lectura'}
            </button>
            {!canTest && <span className="mail-muted">Escribe la clave y elige el modelo para probar.</span>}
          </div>
          {testError && (
            <div className="mail-notice mail-notice--error" role="alert"><AlertTriangle size={16} />{testError}</div>
          )}
          {testResult && <TestResult result={testResult} sentFiles={testFiles.length} />}
        </section>
      </div>

      <ConfirmModal
        isOpen={confirmRemove}
        title="Quitar la clave de Gemini"
        message="¿Quitar la clave de Gemini?"
        details="Las facturas se volverán a llenar a mano. Para volver a usar la lectura habrá que pegar la clave otra vez."
        confirmLabel="Quitar la clave"
        loading={busy === 'remove'}
        loadingLabel="Quitando…"
        error={removeError}
        onConfirm={remove}
        onCancel={() => setConfirmRemove(false)}
      />
    </Section>
  );
}

function TestResult({ result, sentFiles }: { result: InvoiceAiTestResult; sentFiles: number }) {
  const fields = entryFields.filter(field => field.name in result.fields);
  const tokens = [
    result.inputTokens != null && `${result.inputTokens.toLocaleString('es-PE')} de entrada`,
    result.outputTokens != null && `${result.outputTokens.toLocaleString('es-PE')} de salida`,
  ].filter(Boolean).join(' · ');
  return (
    <div className="invoice-ai-test__result" role="status">
      <p>
        <strong>{readSummary(result, sentFiles)}</strong>
        {' · '}{(result.durationMs / 1000).toLocaleString('es-PE', { maximumFractionDigits: 1 })} s
        {' · '}modelo {result.model}
        {tokens && <> · tokens: {tokens}</>}. No se guardó nada.
      </p>
      {result.warnings.length > 0 && (
        <ul className="invoice-ai-test__warnings">
          {result.warnings.map(warning => <li key={warning}>{warning}</li>)}
        </ul>
      )}
      <dl className="invoice-ai-test__fields">
        {result.documentNumber && <div><dt>Serie y número</dt><dd>{result.documentNumber}</dd></div>}
        {fields.map(field => (
          <div key={field.name}>
            <dt>{field.label}</dt>
            <dd>{result.fields[field.name as keyof ExtractedInvoiceFields]}</dd>
          </div>
        ))}
        {fields.length === 0 && !result.documentNumber && <div><dt>Datos</dt><dd>No se leyó ningún dato del comprobante.</dd></div>}
      </dl>
      {result.items.length > 0 && (
        <div className="invoice-ai-test__items">
          <table>
            <caption>Líneas leídas</caption>
            <thead>
              <tr><th scope="col">Descripción</th><th scope="col">Cantidad</th><th scope="col">Unidades por empaque</th><th scope="col">Código</th></tr>
            </thead>
            <tbody>
              {result.items.map((item, i) => (
                <tr key={`${item.description}-${i}`}>
                  <td data-label="Descripción">{item.description}</td>
                  <td data-label="Cantidad">{item.quantity}{item.unit && ` ${item.unit}`}</td>
                  <td data-label="Unidades por empaque">{item.unitsPerPackage ?? '—'}</td>
                  <td data-label="Código">{item.code ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <section className="settings-section" id="integraciones">
      <div className="settings-section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Plug size={18} strokeWidth={1.75} color="var(--color-primary-text)" />
          <h2 className="settings-section-title" style={{ margin: 0 }}>Integraciones</h2>
        </div>
        <p className="settings-section-description">
          Servicios externos que usa el sistema. Solo visible para administradores.
        </p>
      </div>
      {children}
      <CrmIntegrationSettings />
    </section>
  );
}
