import React from 'react';
import { Link } from 'react-router-dom';
import { formatRelativeTime } from '../../utils/dates.js';
import { ErrorState } from '../feedback/ErrorState.jsx';
import { LoadingState } from '../feedback/LoadingState.jsx';
import { StatusBadge } from '../monitors/StatusBadge.jsx';
import { GlassCard } from '../ui/GlassCard.jsx';

export function RecentIncidents({ monitors, isLoading, error, onRetry }) {
  const downMonitors = (monitors || []).filter((m) => m.isActive && m.currentStatus === 'down');
  const warningMonitors = (monitors || []).filter(
    (m) => m.isActive && m.currentStatus !== 'down' && (m.consecutiveFailures || 0) > 0
  );

  return (
    <GlassCard
      title="Recent Incidents & Warnings"
      subtitle="Endpoints experiencing sustained or emerging failures"
      headerAction={
        <Link to="/incidents" className="pw-help">
          View all
        </Link>
      }
      style={{ marginBottom: 0 }}
    >
      {error ? (
        <ErrorState
          title="Unable to load active incidents"
          message={error.message}
          onRetry={onRetry}
        />
      ) : isLoading && !monitors ? (
        <LoadingState label="Loading active incidents" rows={3} />
      ) : downMonitors.length === 0 && warningMonitors.length === 0 ? (
        <div
          style={{
            padding: 14,
            borderRadius: 'var(--pw-radius-sm)',
            background: 'var(--pw-green-bg)',
            border: '1px solid var(--pw-green-border)',
            color: 'var(--pw-green)',
            fontSize: 13,
          }}
        >
          All active endpoints are operational with zero ongoing incidents.
        </div>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
          {downMonitors.map((m) => (
            <li
              key={m.id}
              style={{
                padding: 12,
                border: '1px solid var(--pw-red-border)',
                background: 'var(--pw-red-bg)',
                borderRadius: 'var(--pw-radius-sm)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <Link to={`/monitors/${m.id}`} style={{ fontWeight: 600, color: '#fff' }}>
                  {m.name} — Outage
                </Link>
                <div className="pw-actions-row">
                  <span className="pw-badge pw-badge-down">Critical</span>
                  <StatusBadge monitor={m} />
                </div>
              </div>
              <div className="pw-help" style={{ marginTop: 6 }}>
                {m.consecutiveFailures} consecutive failures · Last checked{' '}
                {formatRelativeTime(m.lastCheckedAt)}
                {m.lastErrorMessage ? ` · ${m.lastErrorMessage}` : ''}
              </div>
            </li>
          ))}

          {warningMonitors.map((m) => (
            <li
              key={m.id}
              style={{
                padding: 12,
                border: '1px solid var(--pw-amber-border)',
                background: 'var(--pw-amber-bg)',
                borderRadius: 'var(--pw-radius-sm)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <Link to={`/monitors/${m.id}`} style={{ fontWeight: 600, color: '#fff' }}>
                  {m.name} — Intermittent Failures
                </Link>
                <span className="pw-badge pw-badge-warn">
                  Warning ({m.consecutiveFailures}/3)
                </span>
              </div>
              <div className="pw-help" style={{ marginTop: 6 }}>
                Last checked {formatRelativeTime(m.lastCheckedAt)}
                {m.lastErrorMessage ? ` · ${m.lastErrorMessage}` : ''}
              </div>
            </li>
          ))}
        </ul>
      )}
    </GlassCard>
  );
}
