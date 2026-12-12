import React from 'react';
import { Link } from 'react-router-dom';
import { formatRelativeTime } from '../../utils/dates.js';
import { formatResponseTime } from '../../utils/duration.js';
import { ErrorState } from '../feedback/ErrorState.jsx';
import { LoadingState } from '../feedback/LoadingState.jsx';
import { GlassCard } from '../ui/GlassCard.jsx';

export function ActivityFeed({ items, isLoading, error, onRetry, viewAllLink = '/activity' }) {
  return (
    <GlassCard
      title="Recent Monitoring Activity"
      subtitle="Live stream of completed endpoint health checks"
      headerAction={
        viewAllLink ? (
          <Link to={viewAllLink} className="pw-help">
            View all
          </Link>
        ) : null
      }
      style={{ marginBottom: 0 }}
    >
      {error ? (
        <ErrorState
          title="Unable to load recent activity"
          message={error.message}
          onRetry={onRetry}
        />
      ) : isLoading && !items ? (
        <LoadingState label="Loading recent activity" rows={4} />
      ) : !items || items.length === 0 ? (
        <p className="pw-help" style={{ margin: 0 }}>
          No completed health checks recorded yet.
        </p>
      ) : (
        <div className="pw-table-wrap">
          <table className="pw-table">
            <thead>
              <tr>
                <th scope="col">Endpoint</th>
                <th scope="col">Outcome</th>
                <th scope="col">Code</th>
                <th scope="col">Latency</th>
                <th scope="col">Checked</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.pingLogId}>
                  <td>
                    <Link to={`/monitors/${item.monitorId}`} style={{ fontWeight: 500, color: '#fff' }}>
                      {item.monitorName}
                    </Link>
                  </td>
                  <td>
                    <span
                      className={`pw-badge ${
                        item.status === 'success' ? 'pw-badge-up' : 'pw-badge-down'
                      }`}
                    >
                      {item.status === 'success'
                        ? '● Check OK'
                        : `▲ ${item.errorType || 'Failure'}`}
                    </span>
                  </td>
                  <td>{item.statusCode ?? '—'}</td>
                  <td>{formatResponseTime(item.responseTime)}</td>
                  <td className="pw-help">{formatRelativeTime(item.checkedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </GlassCard>
  );
}
