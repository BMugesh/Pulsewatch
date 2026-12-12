import { apiRequest } from './apiClient.js';

export const dashboardApi = {
  getSummary: ({ signal } = {}) => apiRequest('/api/dashboard/summary', { signal }),

  getFleetUptime: ({ window = '7d' } = {}, { signal } = {}) => {
    const params = new URLSearchParams({ window });
    return apiRequest(`/api/dashboard/fleet-uptime?${params.toString()}`, { signal });
  },

  getActivity: ({ limit = 25, status, cursor } = {}, { signal } = {}) => {
    const params = new URLSearchParams();
    if (limit) params.set('limit', String(limit));
    if (status) params.set('status', status);
    if (cursor) params.set('cursor', cursor);
    const qs = params.toString();
    return apiRequest(`/api/activity${qs ? `?${qs}` : ''}`, { signal });
  },

  getHealth: ({ signal } = {}) => apiRequest('/health', { signal }),
};
