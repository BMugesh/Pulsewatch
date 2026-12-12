import { apiRequest } from './apiClient.js';

export const statisticsApi = {
  getStats: (monitorId, { window = '24h' } = {}, { signal } = {}) => {
    const params = new URLSearchParams({ window });
    return apiRequest(
      `/api/monitors/${encodeURIComponent(monitorId)}/stats?${params.toString()}`,
      { signal }
    );
  },

  getIncidents: (monitorId, { from, to, limit = 50, cursor } = {}, { signal } = {}) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (limit) params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);
    const qs = params.toString();
    return apiRequest(
      `/api/monitors/${encodeURIComponent(monitorId)}/incidents${qs ? `?${qs}` : ''}`,
      { signal }
    );
  },
};
