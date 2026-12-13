import React from 'react';
import { Link } from 'react-router-dom';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { StatusBadge } from '../components/monitors/StatusBadge.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useFleetUptime } from '../hooks/useFleetUptime.js';
import { useAllMonitors } from '../hooks/useMonitors.js';
import { formatRelativeTime } from '../utils/dates.js';

export function StatusPagesPage() {
  const monitorsQuery = useAllMonitors();
  const fleetQuery = useFleetUptime('7d');
  const monitors = monitorsQuery.data?.data || [];

  return (
    <div>
      <PageHeader
        title="Status Pages"
        subtitle="Consolidated internal availability board across registered API endpoints."
      />

      <InlineAlert variant="info" title="Public Status Pages Scope (MVP)">
        Per the approved D1 security boundary, all monitoring endpoints require administrator
        authentication. Unauthenticated public status pages are not enabled in this release; this
        view provides an internal real-time status summary.
      </InlineAlert>

      <GlassCard
        title="Live Service Status Summary"
        subtitle={
          fleetQuery.error
            ? '7-day fleet uptime unavailable'
            : fleetQuery.data?.uptimePct !== null && fleetQuery.data?.uptimePct !== undefined
              ? `7-day fleet uptime: ${fleetQuery.data.uptimePct}%`
              : '7-day fleet uptime awaiting check data'
        }
      >
        {monitorsQuery.error ? (
          <ErrorState
            title="Unable to load service status"
            message={monitorsQuery.error.message}
            onRetry={() => monitorsQuery.refetch()}
          />
        ) : monitorsQuery.isLoading ? (
          <LoadingState label="Loading status board" rows={4} />
        ) : monitors.length === 0 ? (
          <p className="pw-help" style={{ margin: 0 }}>
            No endpoints registered yet.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {monitors.map((m) => (
              <div
                key={m.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '12px 14px',
                  borderRadius: 'var(--pw-radius-sm)',
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid var(--pw-border)',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <Link to={`/monitors/${m.id}`} style={{ fontWeight: 600, color: '#fff' }}>
                    {m.name}
                  </Link>
                  <div className="pw-mono" style={{ color: 'var(--pw-text-muted)' }}>
                    {m.method} {m.url}
                  </div>
                </div>
                <div className="pw-actions-row">
                  <span className="pw-help">
                    {m.lastCheckedAt ? `Checked ${formatRelativeTime(m.lastCheckedAt)}` : 'Pending'}
                  </span>
                  <StatusBadge monitor={m} />
                </div>
              </div>
            ))}
          </div>
        )}
      </GlassCard>
    </div>
  );
}
