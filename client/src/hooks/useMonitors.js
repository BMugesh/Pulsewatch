import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { monitorApi } from '../services/monitorApi.js';
import { useAuth } from './useAuth.js';

const MAX_AUTO_PAGES = 10;

async function fetchAllMonitorPages(filters = {}, { signal } = {}) {
  const allItems = [];
  let cursor = undefined;
  let pages = 0;
  let lastPage = null;

  do {
    if (signal?.aborted) break;
    const page = await monitorApi.list(
      { ...filters, limit: 100, cursor },
      { signal }
    );
    lastPage = page;
    if (Array.isArray(page?.data)) {
      allItems.push(...page.data);
    }
    pages += 1;
    cursor = page?.hasNextPage && page?.nextCursor ? page.nextCursor : undefined;
  } while (cursor && pages < MAX_AUTO_PAGES);

  return {
    data: allItems,
    nextCursor: lastPage?.nextCursor || null,
    hasNextPage: Boolean(cursor),
  };
}

export function useMonitorsList(filters = {}) {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['monitors', ownerId, filters],
    queryFn: ({ signal }) => monitorApi.list(filters, { signal }),
    enabled: Boolean(isAuthenticated && ownerId),
  });
}

export function useAllMonitors(filters = {}) {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['monitors', ownerId, 'all', filters],
    queryFn: ({ signal }) => fetchAllMonitorPages(filters, { signal }),
    enabled: Boolean(isAuthenticated && ownerId),
  });
}

export function useMonitorDetail(id) {
  const { ownerId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['monitor', ownerId, id],
    queryFn: ({ signal }) => monitorApi.getById(id, { signal }),
    enabled: Boolean(isAuthenticated && ownerId && id),
    retry: (failureCount, err) => err?.status !== 404 && failureCount < 2,
  });
}

export function useCreateMonitor() {
  const { ownerId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload) => monitorApi.create(payload),
    onSuccess: (created) => {
      queryClient.setQueryData(['monitor', ownerId, created.id], created);
      queryClient.invalidateQueries({ queryKey: ['monitors', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
    },
  });
}

export function useUpdateMonitor(id) {
  const { ownerId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ configVersion, payload }) => monitorApi.update(id, configVersion, payload),
    onSuccess: (updated) => {
      queryClient.setQueryData(['monitor', ownerId, id], updated);
      queryClient.invalidateQueries({ queryKey: ['monitors', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
    },
  });
}

export function useToggleMonitorActive() {
  const { ownerId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, isActive }) => monitorApi.setActive(id, isActive),
    onMutate: async ({ id, isActive }) => {
      await queryClient.cancelQueries({ queryKey: ['monitors', ownerId] });
      await queryClient.cancelQueries({ queryKey: ['monitor', ownerId, id] });

      const prevDetail = queryClient.getQueryData(['monitor', ownerId, id]);
      const prevLists = queryClient.getQueriesData({ queryKey: ['monitors', ownerId] });

      if (prevDetail) {
        queryClient.setQueryData(['monitor', ownerId, id], { ...prevDetail, isActive });
      }
      queryClient.setQueriesData({ queryKey: ['monitors', ownerId] }, (oldPage) => {
        if (!oldPage || !Array.isArray(oldPage.data)) return oldPage;
        return {
          ...oldPage,
          data: oldPage.data.map((m) => (m.id === id ? { ...m, isActive } : m)),
        };
      });

      return { prevDetail, prevLists };
    },
    onError: (_err, { id }, context) => {
      if (context?.prevDetail) {
        queryClient.setQueryData(['monitor', ownerId, id], context.prevDetail);
      }
      if (context?.prevLists) {
        for (const [key, data] of context.prevLists) {
          queryClient.setQueryData(key, data);
        }
      }
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(['monitor', ownerId, updated.id], updated);
      queryClient.invalidateQueries({ queryKey: ['monitors', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
    },
  });
}

export function useDeleteMonitor() {
  const { ownerId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => monitorApi.remove(id),
    onSuccess: (_deleted, id) => {
      queryClient.removeQueries({ queryKey: ['monitor', ownerId, id] });
      queryClient.invalidateQueries({ queryKey: ['monitors', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['activity', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['history', ownerId] });
    },
  });
}
