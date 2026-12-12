import { useQuery } from '@tanstack/react-query';
import { statisticsApi } from '../services/statisticsApi.js';
import { useAuth } from './useAuth.js';

export function useMonitorStats(monitorId, window = '24h') {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['monitorStats', ownerId, monitorId, window],
    queryFn: ({ signal }) => statisticsApi.getStats(monitorId, { window }, { signal }),
    enabled: Boolean(isAuthenticated && ownerId && monitorId),
  });
}
