import { apiRequest } from './apiClient.js';

export const historyApi = {
  getLogs: (monitorId, { from, to, status, limit = 50, cursor } = {}, { signal } = {}) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (status) params.set('status', status);
    if (limit) params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);
    const qs = params.toString();
    return apiRequest(
      `/api/monitors/${encodeURIComponent(monitorId)}/logs${qs ? `?${qs}` : ''}`,
      { signal }
    );
  },
};
