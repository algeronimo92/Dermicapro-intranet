import api from './api';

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

  async removeInvoiceAi(): Promise<InvoiceAiStatus> {
    const response = await api.delete<{ data: InvoiceAiStatus }>('/settings/integrations/invoice-ai');
    return response.data.data;
  },
};
