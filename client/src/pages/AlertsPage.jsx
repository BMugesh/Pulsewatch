import React from 'react';
import { Link } from 'react-router-dom';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { StatusBadge } from '../components/monitors/StatusBadge.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useActivity } from '../hooks/useActivity.js';
import { useMonitorsList } from '../hooks/useMonitors.js';
import { formatUtcOrLocalTimestamp } from '../utils/dates.js';

export function AlertsPage() {
  const monitorsQuery = useMonitorsList({ limit: 100 });
  const failuresQuery = useActivity({ limit: 25, status: 'failure' });

  const monitors = monitorsQuery.data?.data || [];
  const activeAlerts = monitors.filter(
    (m) => m.isActive && (m.currentStatus === 'down' || (m.consecutiveFailures || 0) > 0)
  );
  const recentFailures = failuresQuery.data?.data || [];

  return (
    <div>
      <PageHeader
        title="Alerts"
        subtitle="Failure-detection policy thresholds and live reliability alert events."
      />

      <InlineAlert variant="info" title="External Alert Delivery (MVP Boundary)">
        External notification integrations (email, SMS, Slack, PagerDuty, webhooks) are not
        configured in the MVP backend. PulseWatch evaluates every endpoint check against the active
        failure policy below and surfaces live alerts in the dashboard and notification center.
      </InlineAlert>

      <div className="pw-two-col" style={{ marginBottom: 18 }}>
        <GlassCard title="Active Failure Detection Policy" style={{ marginBottom: 0 }}>
          <div style={{ display: 'grid', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="pw-help">Down Threshold</span>
              <strong>3 consecutive failures</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="pw-help">Recovery Threshold</span>
              <strong>1 successful check matching expected HTTP status</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="pw-help">Warning State</span>
              <strong>1–2 consecutive failures (pre-outage)</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="pw-help">Check Deadline</span>
              <strong>Per-endpoint configured timeout (100ms–300s)</strong>
            </div>
          </div>
        </GlassCard>

        <GlassCard
          title={`Triggered Endpoint Alerts (${activeAlerts.length})`}
          subtitle="Endpoints currently Down or accumulating consecutive failures"
          style={{ marginBottom: 0 }}
        >
          {monitorsQuery.error ? (
            <ErrorState
              title="Unable to load endpoint alerts"
              message={monitorsQuery.error.message}
              onRetry={() => monitorsQuery.refetch()}
            />
          ) : monitorsQuery.isLoading ? (
            <LoadingState label="Loading alerts" rows={3} />
          ) : activeAlerts.length === 0 ? (
            <p className="pw-help" style={{ margin: 0 }}>
              No active endpoint alerts triggered.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {activeAlerts.map((m) => (
                <div
                  key={m.id}
                  style={{
                    padding: 10,
                    borderRadius: 'var(--pw-radius-sm)',
                    border:
                      m.currentStatus === 'down'
                        ? '1px solid var(--pw-red-border)'
                        : '1px solid var(--pw-amber-border)',
                    background:
                      m.currentStatus === 'down' ? 'var(--pw-red-bg)' : 'var(--pw-amber-bg)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Link to={`/monitors/${m.id}`} style={{ fontWeight: 600, color: '#fff' }}>
                      {m.name}
                    </Link>
                    <StatusBadge monitor={m} />
                  </div>
                  <div className="pw-help" style={{ marginTop: 4 }}>
                    {m.consecutiveFailures} consecutive failures
                    {m.lastErrorMessage ? ` · ${m.lastErrorMessage}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </GlassCard>
      </div>

      <GlassCard title="Recent Failure Events" subtitle="Latest failed checks recorded by the monitoring engine">
        {failuresQuery.error ? (
          <ErrorState
            title="Unable to load failure events"
            message={failuresQuery.error.message}
            onRetry={() => failuresQuery.refetch()}
          />
        ) : failuresQuery.isLoading ? (
          <LoadingState label="Loading failure events" rows={4} />
        ) : recentFailures.length === 0 ? (
          <p className="pw-help" style={{ margin: 0 }}>
            No failure events recorded.
          </p>
        ) : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Error Type</th>
                  <th scope="col">Status Code</th>
                  <th scope="col">Endpoint State</th>
                </tr>
              </thead>
              <tbody>
                {recentFailures.map((ev) => (
                  <tr key={ev.pingLogId}>
                    <td>{formatUtcOrLocalTimestamp(ev.checkedAt)}</td>
                    <td>
                      <Link to={`/monitors/${ev.monitorId}`} style={{ fontWeight: 600, color: '#fff' }}>
                        {ev.monitorName}
                      </Link>
                    </td>
                    <td>
                      <span className="pw-badge pw-badge-down">{ev.errorType || 'failure'}</span>
                    </td>
                    <td>{ev.statusCode ?? '—'}</td>
                    <td>{ev.currentStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
