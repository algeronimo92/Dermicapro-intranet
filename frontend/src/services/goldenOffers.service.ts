import api from './api';

/** Un servicio incluido en una golden offer: lo que se cobra o el regalo. */
export interface GoldenOfferItem {
  id: string;
  servicePackageId: string;
  serviceName: string;
  packageLabel: string;
  sessions: number;
  /** Lo que cuesta dentro de la oferta (el regalo, 0). */
  price: number;
  /** Lo que cuesta ese paquete fuera de la oferta. */
  listPrice: number;
  isGift: boolean;
}

/**
 * Golden offer: servicios distintos que se venden juntos, con alguno de regalo.
 * Sólo la vende el personal de cabina, con el paciente en atención.
 */
export interface GoldenOffer {
  id: string;
  name: string;
  /** Precio total de la oferta. */
  price: number;
  /** Separación (adelanto) mínima que se cobra al venderla. */
  minReservation: number;
  /** Comisión total: se reparte entre quien separó la cita y quien la vende en cabina. */
  commissionTotal: number;
  isActive: boolean;
  items: GoldenOfferItem[];
}

export type GoldenOfferPaymentMethod = 'cash' | 'card' | 'transfer' | 'yape' | 'plin';

export interface GoldenOfferSaleInput {
  goldenOfferId: string;
  reservationAmount: number;
  reservationPaymentMethod: GoldenOfferPaymentMethod;
  /**
   * Sesión de la cita que la oferta reemplaza (un «cambio por golden offer»).
   * Sin ella, la oferta se agrega a lo que el paciente vino a hacerse.
   */
  replacedSessionId?: string;
}

/** Lo que administración escribe al crear o editar una oferta. */
export interface GoldenOfferFormData {
  name: string;
  minReservation: number;
  commissionTotal: number;
  isActive: boolean;
  /** El regalo no lleva precio: va en 0. */
  items: { servicePackageId: string; price?: number; isGift: boolean }[];
}

export const goldenOffersService = {
  /** Las ofertas que se pueden vender. `includeInactive` (sólo administración) trae también las pausadas. */
  async getGoldenOffers(includeInactive = false): Promise<GoldenOffer[]> {
    const response = await api.get<GoldenOffer[]>('/golden-offers', { params: includeInactive ? { includeInactive: true } : undefined });
    return response.data;
  },

  async create(data: GoldenOfferFormData): Promise<GoldenOffer> {
    const response = await api.post<GoldenOffer>('/golden-offers', data);
    return response.data;
  },

  /** Las ventas ya hechas conservan su precio, su separación y su comisión: editar sólo cambia las siguientes. */
  async update(id: string, data: GoldenOfferFormData): Promise<GoldenOffer> {
    const response = await api.put<GoldenOffer>(`/golden-offers/${id}`, data);
    return response.data;
  },

  async remove(id: string): Promise<void> {
    await api.delete(`/golden-offers/${id}`);
  },

  /**
   * Vende la oferta desde la cita en atención. Como cambio, quita el servicio
   * que reemplaza y deja lo que se cobra de la oferta en esta misma cita; el
   * resto (y siempre el regalo) queda pendiente de agendar.
   */
  async sell(appointmentId: string, input: GoldenOfferSaleInput): Promise<void> {
    const { replacedSessionId, ...sale } = input;
    await api.put(`/appointments/${appointmentId}`, {
      // Si otra persona ya movió la cita, el servidor lo dice en vez de vender a ciegas.
      expectedStatus: 'in_progress',
      sessionOperations: {
        ...(replacedSessionId ? { toDelete: [replacedSessionId] } : {}),
        goldenOffer: { ...sale, scheduleToday: replacedSessionId !== undefined },
      },
    });
  },
};
