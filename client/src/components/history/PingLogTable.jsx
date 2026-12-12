import React from 'react';
import { formatUtcOrLocalTimestamp } from '../../utils/dates.js';
import { formatResponseTime } from '../../utils/duration.js';
import { ErrorState } from '../feedback/ErrorState.jsx';
import { LoadingState } from '../feedback/LoadingState.jsx';

export function PingLogTable({
  rows,
  isLoading,
  isLoadingMore,
  hasNextPage,
  error,
  hasFilter,
  isPausedBeforeCheck,
  onRetry,
  onLoadMore,
}) {
  if (error && rows.length === 0) {
    return (
      <ErrorState title="Unable to load check history" message={error.message} onRetry={onRetry} />
    );
  }

  if (isLoading && rows.length === 0) {
    return <LoadingState label="Loading check history" rows={5} />;
  }

  if (rows.length === 0) {
    if (hasFilter) {
      return <p className="pw-help">No recorded checks match the selected filter.</p>;
    }
    if (isPausedBeforeCheck) {
      return <p className="pw-help">Monitor is paused and has no recorded checks yet.</p>;
    }
    return <p className="pw-help">Not checked yet — awaiting first scheduled health check.</p>;
  }

  return (
    <div>
      {error ? (
        <ErrorState title="Failed to load older records" message={error.message} onRetry={onLoadMore} />
      ) : null}
      <div className="pw-table-wrap" tabIndex={0} aria-label="PingLog check history">
        <table className="pw-table">
          <thead>
            <tr>
              <th scope="col">Checked At</th>
              <th scope="col">Outcome</th>
              <th scope="col">Status Code</th>
              <th scope="col">Response Time</th>
              <th scope="col">Error / Metadata</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{formatUtcOrLocalTimestamp(row.checkedAt)}</td>
                <td>
                  <span
                    className={`pw-badge ${
                      row.status === 'success' ? 'pw-badge-up' : 'pw-badge-down'
                    }`}
                  >
                    {row.status === 'success' ? '● Success' : `▲ ${row.errorType || 'Failure'}`}
                  </span>
                </td>
                <td>{row.statusCode ?? '—'}</td>
                <td>{formatResponseTime(row.responseTime)}</td>
                <td>
                  {row.errorMessage ? (
                    <span style={{ color: 'var(--pw-down-text)' }}>{row.errorMessage}</span>
                  ) : row.metadata?.redirectCount > 0 ? (
                    <span className="pw-help">
                      {row.metadata.redirectCount} redirect(s) → {row.metadata.finalHost}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {hasNextPage ? (
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="pw-btn"
            disabled={isLoadingMore}
            onClick={onLoadMore}
          >
            {isLoadingMore ? 'Loading older...' : 'Load older checks'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
