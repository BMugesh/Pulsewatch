import { useQuery } from '@tanstack/react-query';
import { dashboardApi } from '../services/dashboardApi.js';
import { useAuth } from './useAuth.js';

export function useActivity({ limit = 25, status } = {}) {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['activity', ownerId, { limit, status }],
    queryFn: ({ signal }) => dashboardApi.getActivity({ limit, status }, { signal }),
    enabled: Boolean(isAuthenticated && ownerId),
  });
}
