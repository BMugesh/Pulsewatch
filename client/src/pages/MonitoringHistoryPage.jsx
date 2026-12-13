import React, { useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { EmptyState } from '../components/feedback/EmptyState.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { dashboardApi } from '../services/dashboardApi.js';
import { formatUtcOrLocalTimestamp } from '../utils/dates.js';
import { formatResponseTime } from '../utils/duration.js';

export function MonitoringHistoryPage({
  title = 'Monitoring History',
  subtitle = 'Chronological PingLog records across all active endpoints (35-day raw retention).',
} = {}) {
  const { ownerId, isAuthenticated } = useAuth();
  const [statusFilter, setStatusFilter] = useState('');

  const historyQuery = useInfiniteQuery({
    queryKey: ['history', ownerId, statusFilter],
    queryFn: ({ pageParam, signal }) =>
      dashboardApi.getActivity(
        {
          limit: 50,
          status: statusFilter || undefined,
          cursor: pageParam || undefined,
        },
        { signal }
      ),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) =>
      lastPage?.hasNextPage && lastPage?.nextCursor ? lastPage.nextCursor : undefined,
    enabled: Boolean(isAuthenticated && ownerId),
  });

  const rows = useMemo(
    () => historyQuery.data?.pages?.flatMap((page) => page.data || []) || [],
    [historyQuery.data]
  );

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
            <button type="button" className="pw-btn" onClick={() => historyQuery.refetch()}>
              Refresh
            </button>
          </div>
        }
      />

      <GlassCard>
        {historyQuery.error && rows.length === 0 ? (
          <ErrorState
            title="Unable to load monitoring history"
            message={historyQuery.error.message}
            onRetry={() => historyQuery.refetch()}
          />
        ) : historyQuery.isLoading && rows.length === 0 ? (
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

            {historyQuery.error && rows.length > 0 ? (
              <div style={{ marginTop: 14 }}>
                <InlineAlert variant="error">
                  {historyQuery.error.message || 'Unable to load older checks.'}
                </InlineAlert>
              </div>
            ) : null}

            {historyQuery.hasNextPage ? (
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="pw-btn"
                  disabled={historyQuery.isFetchingNextPage}
                  onClick={() => historyQuery.fetchNextPage()}
                >
                  {historyQuery.isFetchingNextPage ? 'Loading older...' : 'Load older checks'}
                </button>
              </div>
            ) : null}
          </>
        )}
      </GlassCard>
    </div>
  );
}
