import { apiRequest } from './apiClient.js';

export const authApi = {
  getMe: ({ signal } = {}) => apiRequest('/api/auth/me', { signal }),
  login: (credentials) =>
    apiRequest('/api/auth/login', {
      method: 'POST',
      body: credentials,
    }),
  logout: () =>
    apiRequest('/api/auth/logout', {
      method: 'POST',
    }),
  changePassword: (payload) =>
    apiRequest('/api/auth/change-password', {
      method: 'POST',
      body: payload,
    }),
};
