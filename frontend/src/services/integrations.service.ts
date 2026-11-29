import api from './api';
import type { ExtractedInvoice } from './invoices.service';

/** Lectura de facturas con IA (Google Gemini), para las facturas de las compras de inventario. */
export interface InvoiceAiStatus {
  provider: 'gemini';
  /** Hay una clave guardada. */
  configured: boolean;
  enabled: boolean;
  model: string;
  /** Últimos 4 caracteres de la clave: la clave completa nunca vuelve al navegador. */
  keyHint: string | null;
  updatedAt: string | null;
  /** Último fallo de una lectura (clave, modelo, permisos, cuota), en palabras simples. */
  lastErrorAt?: string | null;
  lastErrorMessage?: string | null;
  /** Última lectura que funcionó. */
  lastSuccessAt?: string | null;
}

/** «Probar lectura»: lo mismo que lee el formulario de facturas, más tiempo y consumo. */
export interface InvoiceAiTestResult extends ExtractedInvoice {
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  model: string;
}

export interface AiModel {
  id: string;
  label: string;
}

export const integrationsService = {
  async getInvoiceAi(): Promise<InvoiceAiStatus> {
    const response = await api.get<{ data: InvoiceAiStatus }>('/settings/integrations/invoice-ai');
    return response.data.data;
  },

  /** Modelos de la cuenta para la clave escrita (o, sin clave, para la guardada). También la valida. */
  async listInvoiceAiModels(apiKey?: string): Promise<AiModel[]> {
    const response = await api.post<{ data: AiModel[] }>('/settings/integrations/invoice-ai/models', { apiKey: apiKey || undefined });
    return response.data.data;
  },

  async saveInvoiceAi(data: { apiKey?: string; model: string; enabled: boolean }): Promise<InvoiceAiStatus> {
    const response = await api.put<{ data: InvoiceAiStatus }>('/settings/integrations/invoice-ai', data);
    return response.data.data;
  },

  /**
   * Lee 1 a 5 archivos con la clave y el modelo escritos (sin guardar) o, si no
   * vienen, con los guardados, aunque la lectura esté en pausa. No guarda nada.
   */
  async testInvoiceAi(files: File[], options: { apiKey?: string; model?: string } = {}): Promise<InvoiceAiTestResult> {
    const form = new FormData();
    files.forEach(file => form.append('files', file, file.name));
    if (options.apiKey) form.append('apiKey', options.apiKey);
    if (options.model) form.append('model', options.model);
    const response = await api.post<InvoiceAiTestResult | { data: InvoiceAiTestResult }>('/settings/integrations/invoice-ai/test', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 70_000, // igual que leer una factura: el servidor espera a Gemini 50 s
    });
    const body = response.data;
    // El resto de esta ruta responde { data }; se acepta también la forma de /invoices/extract.
    return 'data' in body && body.data && typeof body.data === 'object' ? body.data : (body as InvoiceAiTestResult);
  },

  async removeInvoiceAi(): Promise<InvoiceAiStatus> {
    const response = await api.delete<{ data: InvoiceAiStatus }>('/settings/integrations/invoice-ai');
    return response.data.data;
  },
};
