import { apiRequest } from './apiClient.js';

export const monitorApi = {
  list: ({ isActive, currentStatus, limit = 50, cursor } = {}, { signal } = {}) => {
    const params = new URLSearchParams();
    if (isActive !== undefined && isActive !== '') params.set('isActive', String(isActive));
    if (currentStatus) params.set('currentStatus', currentStatus);
    if (limit) params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);
    const qs = params.toString();
    return apiRequest(`/api/monitors${qs ? `?${qs}` : ''}`, { signal });
  },

  getById: (id, { signal } = {}) => apiRequest(`/api/monitors/${encodeURIComponent(id)}`, { signal }),

  create: (payload) =>
    apiRequest('/api/monitors', {
      method: 'POST',
      body: payload,
    }),

  update: (id, configVersion, payload) =>
    apiRequest(`/api/monitors/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: {
        'If-Match': String(configVersion),
      },
      body: payload,
    }),

  setActive: (id, isActive) =>
    apiRequest(`/api/monitors/${encodeURIComponent(id)}/active`, {
      method: 'PATCH',
      body: { isActive },
    }),

  remove: (id) =>
    apiRequest(`/api/monitors/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
