import api from './api';
import { Appointment, PackageWithoutAppointment, PaginatedResponse, AppointmentStatus } from '../types';
import { getLocalDateString } from '../utils/dateUtils';

export interface AppointmentServiceDto {
  servicePackageId: string;
  orderId?: string;
  sessionNumber?: number;
}

export interface CreateAppointmentDto {
  patientId: string;
  serviceId?: string; // DEPRECATED: Ya no se usa, todas las sesiones van en services[]
  scheduledDate: string;
  durationMinutes?: number;
  reservationAmount?: number;
  reservationPaymentMethod?: string;
  orderId?: string; // DEPRECATED: Ya no se usa
  services?: AppointmentServiceDto[]; // Array de todas las sesiones (REQUERIDO)
}

export interface UpdateAppointmentDto extends Partial<CreateAppointmentDto> {
  status?: AppointmentStatus;
  /** Por qué se cambia la fecha o el estado; queda en el historial de la cita. */
  changeReason?: string;
  /** Estado de la cita tal como se veía en pantalla: si ya es otro, el servidor no guarda nada (409). */
  expectedStatus?: string;
  /** Fecha de la cita (ISO) tal como se veía en pantalla: si ya es otra, el servidor no guarda nada (409). */
  expectedScheduledDate?: string;
}

export interface RescheduleAppointmentDto {
  /** Nueva fecha y hora en ISO (UTC); debe ser futura. */
  scheduledDate: string;
  reason?: string;
  /** Estado de la cita tal como se veía en pantalla: si ya es otro, el servidor no guarda nada (409). */
  expectedStatus?: string;
  /** Fecha de la cita (ISO) tal como se veía en pantalla: si ya es otra, el servidor no guarda nada (409). */
  expectedScheduledDate?: string;
}

export interface RescheduleAppointmentResult {
  appointment: { id: string; scheduledDate: string; status: string };
  /** `true`: se creó una cita nueva (la anterior quedó como «no asistió»). */
  created: boolean;
  /** Sesiones que pasaron a la nueva fecha. */
  carriedSessions: number;
  /** Sesiones de la cita que no pasaron: ya tenían otra cita o su tratamiento fue concluido. */
  skippedSessions: number;
}

/** La cita tal como la devuelve `PUT /appointments/:id`. */
export type UpdatedAppointment = Appointment & {
  /** Sólo al cancelar: tratamientos de la cita que quedaron sin ninguna cita y nunca empezaron. */
  packagesWithoutAppointment?: PackageWithoutAppointment[];
};

export interface AttendAppointmentDto {
  serviceId?: string;
  notes?: string;
  treatmentNotes?: string;
  weight?: number;
  bodyMeasurement?: Record<string, number>;
  healthNotes?: string;
  beforePhotoUrls?: string[];
  afterPhotoUrls?: string[];
}

export interface GetAppointmentsParams {
  page?: number;
  limit?: number;
  status?: AppointmentStatus;
  patientId?: string;
  serviceId?: string;
  dateFrom?: string;
  dateTo?: string;
  showCancelled?: boolean;
}

export const appointmentsService = {
  async getAppointments(params?: GetAppointmentsParams): Promise<PaginatedResponse<Appointment>> {
    const response = await api.get<PaginatedResponse<Appointment>>('/appointments', { params });
    return response.data;
  },

  async getAppointment(id: string): Promise<Appointment> {
    const response = await api.get<Appointment>(`/appointments/${id}`);
    return response.data;
  },

  async createAppointment(data: CreateAppointmentDto): Promise<Appointment> {
    const response = await api.post<Appointment>('/appointments', data);
    return response.data;
  },

  /**
   * Al cancelar (`status: 'cancelled'`) la respuesta trae además
   * `packagesWithoutAppointment`: los tratamientos que quedaron sin ninguna cita.
   */
  async updateAppointment(id: string, data: UpdateAppointmentDto): Promise<UpdatedAppointment> {
    const response = await api.put<UpdatedAppointment>(`/appointments/${id}`, data);
    return response.data;
  },

  /**
   * Da una nueva fecha: mueve la cita si está reservada o, si el paciente no
   * asistió, crea una cita nueva sólo para las sesiones que siguen sin fecha.
   */
  async reschedule(id: string, data: RescheduleAppointmentDto): Promise<RescheduleAppointmentResult> {
    const response = await api.post<RescheduleAppointmentResult>(`/appointments/${id}/reschedule`, data);
    return response.data;
  },

  /** Cancela la cita. Devuelve los tratamientos que quedaron sin ninguna cita (vacío = nada que preguntar). */
  async deleteAppointment(id: string): Promise<PackageWithoutAppointment[]> {
    const response = await api.delete<{ message: string; packagesWithoutAppointment?: PackageWithoutAppointment[] }>(
      `/appointments/${id}`,
    );
    return response.data.packagesWithoutAppointment ?? [];
  },

  async markAsAttended(id: string, data?: AttendAppointmentDto): Promise<Appointment> {
    const response = await api.post<Appointment>(`/appointments/${id}/attend`, data);
    return response.data;
  },

  async addAttendee(appointmentId: string, userId: string): Promise<Appointment> {
    const response = await api.post<Appointment>(`/appointments/${appointmentId}/attendees`, { userId });
    return response.data;
  },

  async removeAttendee(appointmentId: string, userId: string): Promise<Appointment> {
    const response = await api.delete<Appointment>(`/appointments/${appointmentId}/attendees/${userId}`);
    return response.data;
  },

  async uploadReceipt(id: string, files: File[], amount: number, paymentMethod: string = 'cash'): Promise<{ urls: string[]; appointment: Appointment }> {
    const formData = new FormData();
    files.forEach(file => formData.append('receipts', file));
    formData.append('amount', amount.toString());
    formData.append('paymentMethod', paymentMethod);
    const response = await api.post<{ urls: string[]; appointment: Appointment }>(`/appointments/${id}/upload-receipt`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },

  async uploadTreatmentPhotos(files: File[]): Promise<{ urls: string[] }> {
    const formData = new FormData();
    files.forEach(file => {
      formData.append('photos', file);
    });
    const response = await api.post<{ urls: string[] }>('/appointments/upload-photos', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  },

  async getTodayAppointments(): Promise<Appointment[]> {
    // ✅ Usar dateUtils para obtener fecha local correctamente
    const today = getLocalDateString();
    const response = await api.get<Appointment[]>(`/appointments/today`, {
      params: { date: today }
    });
    return response.data;
  },

  async addPhotosToAppointment(appointmentId: string, data: { photoUrls: string[], type: 'before' | 'after' }): Promise<Appointment> {
    const response = await api.post<Appointment>(`/appointments/${appointmentId}/add-photos`, data);
    return response.data;
  },

  async removePhotoFromAppointment(appointmentId: string, data: { type: 'before' | 'after', photoUrl: string }): Promise<Appointment> {
    const response = await api.delete<Appointment>(`/appointments/${appointmentId}/photos`, { data });
    return response.data;
  },

  async createAppointmentNote(appointmentId: string, note: string): Promise<any> {
    const response = await api.post(`/appointments/${appointmentId}/notes`, { note });
    return response.data;
  },
};
