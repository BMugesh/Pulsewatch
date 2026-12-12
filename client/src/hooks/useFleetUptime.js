import { useQuery } from '@tanstack/react-query';
import { dashboardApi } from '../services/dashboardApi.js';
import { useAuth } from './useAuth.js';

export function useFleetUptime(window = '7d') {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['fleetUptime', ownerId, window],
    queryFn: ({ signal }) => dashboardApi.getFleetUptime({ window }, { signal }),
    enabled: Boolean(isAuthenticated && ownerId),
  });
}
