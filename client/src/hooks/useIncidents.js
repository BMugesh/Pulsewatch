import { useQuery } from '@tanstack/react-query';
import { statisticsApi } from '../services/statisticsApi.js';
import { useAuth } from './useAuth.js';

export function useMonitorIncidents(monitorId, { limit = 50 } = {}) {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['monitorIncidents', ownerId, monitorId, limit],
    queryFn: ({ signal }) => statisticsApi.getIncidents(monitorId, { limit }, { signal }),
    enabled: Boolean(isAuthenticated && ownerId && monitorId),
  });
}
