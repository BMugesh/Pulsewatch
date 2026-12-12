import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../components/feedback/EmptyState.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { dashboardApi } from '../services/dashboardApi.js';
import { formatUtcOrLocalTimestamp } from '../utils/dates.js';
import { formatResponseTime } from '../utils/duration.js';

export function MonitoringHistoryPage({
  title = 'Monitoring History',
  subtitle = 'Chronological PingLog records across all active endpoints (35-day raw retention).',
} = {}) {
  const [statusFilter, setStatusFilter] = useState('');
  const [rows, setRows] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState(null);

  const fetchFirstPage = useCallback(
    async (signal) => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await dashboardApi.getActivity(
          { limit: 50, status: statusFilter || undefined },
          { signal }
        );
        setRows(res.data || []);
        setNextCursor(res.nextCursor || null);
        setHasNextPage(Boolean(res.hasNextPage));
      } catch (err) {
        if (err?.message !== 'Request aborted') {
          setError(err);
        }
      } finally {
        setIsLoading(false);
      }
    },
    [statusFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchFirstPage(controller.signal);
    return () => controller.abort();
  }, [fetchFirstPage]);

  const loadMore = async () => {
    if (!hasNextPage || !nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await dashboardApi.getActivity({
        limit: 50,
        status: statusFilter || undefined,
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
  };

  return (
    <div>
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          <div className="pw-actions-row">
            <select
              aria-label="Filter check outcome"
              className="pw-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All outcomes</option>
              <option value="success">Success only</option>
              <option value="failure">Failures only</option>
            </select>
            <button type="button" className="pw-btn" onClick={() => fetchFirstPage()}>
              Refresh
            </button>
          </div>
        }
      />

      <GlassCard>
        {error && rows.length === 0 ? (
          <ErrorState
            title="Unable to load monitoring history"
            message={error.message}
            onRetry={() => fetchFirstPage()}
          />
        ) : isLoading && rows.length === 0 ? (
          <LoadingState label="Loading monitoring history" rows={6} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No check records found"
            description={
              statusFilter
                ? 'No checks match the selected outcome filter.'
                : 'Health checks will appear here as scheduled checks complete.'
            }
          />
        ) : (
          <>
            <div className="pw-table-wrap">
              <table className="pw-table">
                <thead>
                  <tr>
                    <th scope="col">Timestamp</th>
                    <th scope="col">Endpoint</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">Status Code</th>
                    <th scope="col">Response Time</th>
                    <th scope="col">Error Type</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.pingLogId}>
                      <td>{formatUtcOrLocalTimestamp(row.checkedAt)}</td>
                      <td>
                        <Link to={`/monitors/${row.monitorId}`} style={{ fontWeight: 600, color: '#fff' }}>
                          {row.monitorName}
                        </Link>
                      </td>
                      <td>
                        <span
                          className={`pw-badge ${
                            row.status === 'success' ? 'pw-badge-up' : 'pw-badge-down'
                          }`}
                        >
                          {row.status === 'success' ? '● Success' : '▲ Failure'}
                        </span>
                      </td>
                      <td>{row.statusCode ?? '—'}</td>
                      <td>{formatResponseTime(row.responseTime)}</td>
                      <td>{row.errorType || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {hasNextPage ? (
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="pw-btn"
                  disabled={isLoadingMore}
                  onClick={loadMore}
                >
                  {isLoadingMore ? 'Loading older...' : 'Load older checks'}
                </button>
              </div>
            ) : null}
          </>
        )}
      </GlassCard>
    </div>
  );
}
