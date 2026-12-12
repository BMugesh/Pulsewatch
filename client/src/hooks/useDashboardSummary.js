import { useQuery } from '@tanstack/react-query';
import { dashboardApi } from '../services/dashboardApi.js';
import { useAuth } from './useAuth.js';

export function useDashboardSummary() {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['summary', ownerId],
    queryFn: ({ signal }) => dashboardApi.getSummary({ signal }),
    enabled: Boolean(isAuthenticated && ownerId),
  });
}
