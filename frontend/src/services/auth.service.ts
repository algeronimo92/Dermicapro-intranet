import api from './api';
import { AuthResponse, ModuleAccess, NO_MODULE_ACCESS, User } from '../types';

export const authService = {
  async login(email: string, password: string): Promise<AuthResponse> {
    const response = await api.post<AuthResponse>('/auth/login', { email, password });
    return response.data;
  },

  async loginWithPin(userId: string, pin: string): Promise<AuthResponse> {
    const response = await api.post<AuthResponse>('/auth/login-pin', { userId, pin });
    return response.data;
  },

  async logout(): Promise<void> {
    await api.post('/auth/logout');
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
  },

  async getMe(): Promise<User> {
    const response = await api.get<User>('/auth/me');
    return response.data;
  },

  async refresh(refreshToken: string): Promise<AuthResponse> {
    const response = await api.post<AuthResponse>('/auth/refresh', { refreshToken });
    return response.data;
  },

  /** Qué módulos (Facturas, Inventario) ve y qué puede hacer según los privilegios de su rol. */
  async getMyModules(): Promise<ModuleAccess> {
    const response = await api.get<Partial<ModuleAccess>>('/auth/me/modules');
    // Un módulo que el servidor no envía (backend anterior) queda sin acceso, no rompe la pantalla.
    return { ...NO_MODULE_ACCESS, ...response.data };
  },

  async updateMe(data: { firstName?: string; lastName?: string; email?: string; sex?: string; themeMode?: 'light' | 'dark' | 'auto' }): Promise<User> {
    const response = await api.put<User>('/auth/me', data);
    return response.data;
  },

  /** currentPassword se omite sólo en el primer inicio de sesión (mustChangePassword). */
  async changePassword(currentPassword: string | undefined, newPassword: string): Promise<void> {
    await api.put('/auth/me/password', { currentPassword, newPassword });
  },

  /** Siempre responde lo mismo, exista o no la cuenta. */
  async forgotPassword(email: string): Promise<string> {
    const response = await api.post<{ message: string }>('/auth/forgot-password', { email });
    return response.data.message;
  },

  async checkResetToken(token: string): Promise<{ firstName: string }> {
    const response = await api.post<{ firstName: string }>('/auth/reset-password/check', { token });
    return response.data;
  },

  async resetPassword(token: string, newPassword: string): Promise<void> {
    await api.post('/auth/reset-password', { token, newPassword });
  },

  async setPin(currentPassword: string, pin: string): Promise<void> {
    await api.put('/auth/me/pin', { currentPassword, pin });
  },

  async removePin(): Promise<void> {
    await api.delete('/auth/me/pin');
  },
};
