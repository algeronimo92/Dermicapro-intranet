import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, Plug, ScanText, Unplug } from 'lucide-react';
import { Select } from '../Select';
import { apiErrorMessage } from '../../utils/apiError';
import { AiModel, InvoiceAiStatus, integrationsService } from '../../services/integrations.service';
import '../../styles/mail-settings.css';

type Busy = 'models' | 'save' | 'remove' | null;
type Notice = { kind: 'ok' | 'error'; text: string } | null;

/**
 * Configuración -> Integraciones (sólo admin). Por ahora una: la clave de
 * Google Gemini con la que Inventario lee la factura de una compra a partir
 * de su foto o PDF. La clave se guarda cifrada y no vuelve a mostrarse.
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
      setNotice({ kind: 'ok', text: enabled ? 'Guardado. Al registrar la factura de una compra aparecerá «Leer datos de la factura».' : 'Guardado. La lectura queda en pausa.' });
    } catch (err) {
      setNotice({ kind: 'error', text: apiErrorMessage(err, 'No se pudo guardar la integración') });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm('¿Quitar la clave de Gemini? Las facturas se volverán a llenar a mano.')) return;
    setBusy('remove');
    setNotice(null);
    try {
      setStatus(await integrationsService.removeInvoiceAi());
      setApiKey('');
      setModels(null);
      setNotice({ kind: 'ok', text: 'Integración quitada.' });
    } catch (err) {
      setNotice({ kind: 'error', text: apiErrorMessage(err, 'No se pudo quitar la integración') });
    } finally {
      setBusy(null);
    }
  };

  const tone = !status.configured ? 'info' : status.enabled ? 'ok' : 'warn';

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
              La clave se crea en Google AI Studio (aistudio.google.com), con la cuenta de Google de la clínica. Se guarda
              cifrada y no se vuelve a mostrar. Al leer una factura, su foto o PDF se envía a Google para procesarla, y
              cada lectura se cobra en esa cuenta.
            </span>
          </p>

          {status.configured && (
            <label className="checkbox-modern" style={{ cursor: 'pointer', margin: '8px 0' }}>
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span className="checkbox-custom" />
              <span style={{ fontSize: 'var(--font-size-sm)' }}>Lectura activa</span>
            </label>
          )}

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
              <button type="button" className="mail-btn mail-btn--ghost" onClick={remove} disabled={!!busy}>
                {busy === 'remove' ? <Loader2 size={14} className="mail-spin" /> : <Unplug size={14} />}Quitar la clave
              </button>
            )}
          </div>
        </form>
      </div>
    </Section>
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
    </section>
  );
}
