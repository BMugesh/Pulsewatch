import React, { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ResponseTimeChart } from '../components/charts/ResponseTimeChart.jsx';
import { StatusDistributionChart } from '../components/charts/StatusDistributionChart.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { IncidentList } from '../components/history/IncidentList.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { DateRangeSelector } from '../components/ui/DateRangeSelector.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { MetricCard } from '../components/ui/MetricCard.jsx';
import { useActivity } from '../hooks/useActivity.js';
import { useFleetUptime } from '../hooks/useFleetUptime.js';
import { useMonitorIncidents } from '../hooks/useIncidents.js';
import { useMonitorLogs } from '../hooks/useMonitorLogs.js';
import { useMonitorsList } from '../hooks/useMonitors.js';
import { useMonitorStats } from '../hooks/useMonitorStats.js';
import { formatResponseTime } from '../utils/duration.js';

export function AnalyticsPage() {
  const [windowRange, setWindowRange] = useState('7d');
  const [selectedMonitorId, setSelectedMonitorId] = useState('');

  const monitorsQuery = useMonitorsList({ limit: 100 });
  const fleetQuery = useFleetUptime(windowRange);
  const activityQuery = useActivity({ limit: 200 });

  const monitors = useMemo(() => monitorsQuery.data?.data || [], [monitorsQuery.data]);
  const effectiveMonitorId = selectedMonitorId || monitors[0]?.id || '';

  const statsQuery = useMonitorStats(effectiveMonitorId, windowRange);
  const logsQuery = useMonitorLogs(effectiveMonitorId, { limit: 100 });
  const incidentsQuery = useMonitorIncidents(effectiveMonitorId, { limit: 50 });

  const activityItems = useMemo(() => activityQuery.data?.data || [], [activityQuery.data]);

  // HTTP Status Code distribution from real PingLogs of selected endpoint (or fleet activity)
  const statusDistribution = useMemo(() => {
    const source = logsQuery.rows.length > 0 ? logsQuery.rows : activityItems;
    const buckets = new Map();
    for (const item of source) {
      const code = item.statusCode ? `${item.statusCode}` : item.errorType || 'network_error';
      buckets.set(code, (buckets.get(code) || 0) + 1);
    }
    return Array.from(buckets.entries()).map(([code, count]) => ({ code, count }));
  }, [logsQuery.rows, activityItems]);

  // Failure breakdown by errorType
  const failureBreakdown = useMemo(() => {
    const source = logsQuery.rows.length > 0 ? logsQuery.rows : activityItems;
    const counts = new Map();
    for (const item of source) {
      if (item.status !== 'failure') continue;
      const errType = item.errorType || 'other';
      counts.set(errType, (counts.get(errType) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([errorType, count]) => ({ errorType, count }));
  }, [logsQuery.rows, activityItems]);

  const stats = statsQuery.data;
  const fleet = fleetQuery.data;

  return (
    <div>
      <PageHeader
        title="Analytics"
        subtitle="Historical uptime trends, latency telemetry, status code distribution, and failure frequency."
        actions={
          <>
            {monitors.length > 0 ? (
              <select
                aria-label="Select endpoint for analytics"
                className="pw-select"
                value={effectiveMonitorId}
                onChange={(e) => setSelectedMonitorId(e.target.value)}
              >
                {monitors.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.method})
                  </option>
                ))}
              </select>
            ) : null}
            <DateRangeSelector value={windowRange} onChange={setWindowRange} />
          </>
        }
      />

      {/* Fleet + Selected Endpoint Summary KPIs */}
      <div className="pw-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <MetricCard
          label={`Fleet Uptime (${windowRange})`}
          value={fleet?.uptimePct !== null && fleet?.uptimePct !== undefined ? `${fleet.uptimePct}%` : '—'}
          subtext={
            fleet?.recordedChecks
              ? `${fleet.successCount}/${fleet.recordedChecks} active fleet checks`
              : 'No recorded checks'
          }
          accent="green"
        />
        <MetricCard
          label={`Endpoint Uptime (${windowRange})`}
          value={stats?.uptimePct !== null && stats?.uptimePct !== undefined ? `${stats.uptimePct}%` : '—'}
          subtext={
            stats?.recordedChecks
              ? `${stats.successCount}/${stats.recordedChecks} checks succeeded`
              : 'No recorded checks'
          }
          accent="lavender"
        />
        <MetricCard
          label="Avg Response Time"
          value={formatResponseTime(stats?.avgResponseTime)}
          subtext={`Success-only: ${formatResponseTime(stats?.avgResponseTimeSuccessOnly)}`}
          accent="blue"
        />
        <MetricCard
          label="Max Response Time"
          value={formatResponseTime(stats?.maxResponseTime)}
          subtext={`Failures in window: ${stats?.failureCount ?? 0}`}
          accent={(stats?.failureCount ?? 0) > 0 ? 'amber' : 'neutral'}
        />
      </div>

      {monitorsQuery.error ? (
        <ErrorState
          title="Unable to load endpoints"
          message={monitorsQuery.error.message}
          onRetry={() => monitorsQuery.refetch()}
        />
      ) : monitorsQuery.isLoading ? (
        <GlassCard>
          <LoadingState label="Loading analytics" rows={4} />
        </GlassCard>
      ) : monitors.length === 0 ? (
        <GlassCard title="No Analytics Available">
          <p className="pw-help" style={{ margin: 0 }}>
            Register endpoints to begin collecting response-time and uptime telemetry.
          </p>
        </GlassCard>
      ) : (
        <>
          <div className="pw-analytics-grid">
            <ResponseTimeChart
              logs={logsQuery.rows}
              title="Endpoint Latency Trend (Recent 100 Checks)"
              style={{ marginBottom: 0 }}
            />
            <StatusDistributionChart monitors={monitors} />
          </div>

          <div className="pw-two-col" style={{ marginBottom: 18 }}>
            <GlassCard
              title="HTTP Status & Error Distribution"
              subtitle="Derived from recent recorded checks"
              style={{ marginBottom: 0 }}
            >
              {statusDistribution.length === 0 ? (
                <p className="pw-help" style={{ margin: 0 }}>
                  No recorded check responses yet.
                </p>
              ) : (
                <div style={{ width: '100%', height: 220 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={statusDistribution}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" />
                      <XAxis dataKey="code" tick={{ fontSize: 11, fill: 'rgba(255,255,255,0.6)' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'rgba(255,255,255,0.6)' }} />
                      <Tooltip
                        contentStyle={{
                          background: '#17171B',
                          border: '1px solid rgba(255,255,255,0.16)',
                          borderRadius: 8,
                          color: '#DCDCE0',
                        }}
                      />
                      <Bar dataKey="count" fill="#5299D8" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </GlassCard>

            <GlassCard
              title="Failure Frequency by Error Type"
              subtitle="Timeout, DNS, TLS, connection, and status mismatches"
              style={{ marginBottom: 0 }}
            >
              {failureBreakdown.length === 0 ? (
                <p className="pw-help" style={{ margin: 0 }}>
                  Zero failures recorded in the current check sample.
                </p>
              ) : (
                <div className="pw-table-wrap">
                  <table className="pw-table">
                    <thead>
                      <tr>
                        <th scope="col">Error Classification</th>
                        <th scope="col">Occurrences</th>
                      </tr>
                    </thead>
                    <tbody>
                      {failureBreakdown.map((row) => (
                        <tr key={row.errorType}>
                          <td>
                            <span className="pw-badge pw-badge-down">{row.errorType}</span>
                          </td>
                          <td>{row.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </GlassCard>
          </div>

          <GlassCard title="Historical Incidents (Selected Endpoint — 30d Window)">
            <IncidentList
              incidents={incidentsQuery.data?.data}
              isLoading={incidentsQuery.isLoading}
              error={incidentsQuery.error}
              onRetry={() => incidentsQuery.refetch()}
            />
          </GlassCard>
        </>
      )}
    </div>
  );
}
