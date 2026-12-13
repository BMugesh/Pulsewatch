import { useCallback, useEffect, useState } from 'react';
import { historyApi } from '../services/historyApi.js';
import { useAuth } from './useAuth.js';

export function useMonitorLogs(monitorId, { status = '', limit = 50 } = {}) {
  const { isAuthenticated } = useAuth();
  const [rows, setRows] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState(null);

  const loadFirstPage = useCallback(
    async (signal) => {
      if (!isAuthenticated || !monitorId) {
        setIsLoading(false);
        return;
      }
      setIsLoading(true);
      setError(null);
      try {
        const res = await historyApi.getLogs(
          monitorId,
          { status: status || undefined, limit },
          { signal }
        );
        setRows(res.data || []);
        setNextCursor(res.nextCursor || null);
        setHasNextPage(Boolean(res.hasNextPage));
      } catch (err) {
        if (!err?.isAborted && (err?.status !== 0 || err?.message !== 'Request aborted')) {
          setError(err);
        }
      } finally {
        setIsLoading(false);
      }
    },
    [isAuthenticated, monitorId, status, limit]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadFirstPage(controller.signal);
    return () => controller.abort();
  }, [loadFirstPage]);

  const loadMore = useCallback(async () => {
    if (!hasNextPage || !nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setError(null);
    try {
      const res = await historyApi.getLogs(monitorId, {
        status: status || undefined,
        limit,
        cursor: nextCursor,
      });
      setRows((prev) => [...prev, ...(res.data || [])]);
      setNextCursor(res.nextCursor || null);
      setHasNextPage(Boolean(res.hasNextPage));
    } catch (err) {
      setError(err);
    } finally {
      setIsLoadingMore(false);
    }
  }, [hasNextPage, nextCursor, isLoadingMore, monitorId, status, limit]);

  return {
    rows,
    hasNextPage,
    isLoading,
    isLoadingMore,
    error,
    refetch: () => loadFirstPage(),
    loadMore,
  };
}
