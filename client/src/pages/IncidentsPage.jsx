import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { IncidentList } from '../components/history/IncidentList.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { StatusBadge } from '../components/monitors/StatusBadge.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useMonitorIncidents } from '../hooks/useIncidents.js';
import { useMonitorsList } from '../hooks/useMonitors.js';
import { formatRelativeTime } from '../utils/dates.js';

export function IncidentsPage() {
  const monitorsQuery = useMonitorsList({ limit: 100 });
  const monitors = monitorsQuery.data?.data || [];
  const [selectedMonitorId, setSelectedMonitorId] = useState('');

  const effectiveMonitorId = selectedMonitorId || monitors[0]?.id || '';
  const incidentsQuery = useMonitorIncidents(effectiveMonitorId);

  const downMonitors = monitors.filter((m) => m.isActive && m.currentStatus === 'down');

  return (
    <div>
      <PageHeader
        title="Incidents"
        subtitle="Active outages and derived historical failure runs across monitored endpoints."
      />

      <GlassCard
        title={`Active Outages (${downMonitors.length})`}
        subtitle="Endpoints that reached the 3 consecutive failure threshold"
      >
        {monitorsQuery.error ? (
          <ErrorState
            title="Unable to load monitors"
            message={monitorsQuery.error.message}
            onRetry={() => monitorsQuery.refetch()}
          />
        ) : monitorsQuery.isLoading ? (
          <LoadingState label="Loading endpoints" rows={3} />
        ) : downMonitors.length === 0 ? (
          <p className="pw-help" style={{ margin: 0, color: 'var(--pw-green)' }}>
            No endpoints are currently in the Down state.
          </p>
        ) : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Severity</th>
                  <th scope="col">Status</th>
                  <th scope="col">Consecutive Failures</th>
                  <th scope="col">Last Checked</th>
                  <th scope="col">Error Details</th>
                </tr>
              </thead>
              <tbody>
                {downMonitors.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link to={`/monitors/${m.id}`} style={{ fontWeight: 600, color: '#fff' }}>
                        {m.name}
                      </Link>
                    </td>
                    <td>
                      <span className="pw-badge pw-badge-down">Critical</span>
                    </td>
                    <td>
                      <StatusBadge monitor={m} />
                    </td>
                    <td>{m.consecutiveFailures}</td>
                    <td>{formatRelativeTime(m.lastCheckedAt)}</td>
                    <td>{m.lastErrorMessage || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>

      <GlassCard
        title="Incident Timeline (30-Day Window)"
        subtitle="Derived consecutive failure runs per endpoint"
        headerAction={
          monitors.length > 0 ? (
            <select
              aria-label="Select monitor for incident history"
              className="pw-select"
              value={effectiveMonitorId}
              onChange={(e) => setSelectedMonitorId(e.target.value)}
            >
              {monitors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : null
        }
      >
        {monitors.length === 0 && !monitorsQuery.isLoading ? (
          <p className="pw-help" style={{ margin: 0 }}>
            Register an endpoint to view derived incident history.
          </p>
        ) : effectiveMonitorId ? (
          <IncidentList
            incidents={incidentsQuery.data?.data}
            isLoading={incidentsQuery.isLoading}
            error={incidentsQuery.error}
            onRetry={() => incidentsQuery.refetch()}
          />
        ) : null}
      </GlassCard>
    </div>
  );
}
