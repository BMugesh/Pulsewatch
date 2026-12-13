import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ResponseTimeChart } from '../components/charts/ResponseTimeChart.jsx';
import { UptimeBar } from '../components/charts/UptimeBar.jsx';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { IncidentList } from '../components/history/IncidentList.jsx';
import { PingLogTable } from '../components/history/PingLogTable.jsx';
import { LastChecked } from '../components/monitors/LastChecked.jsx';
import { MonitorActions } from '../components/monitors/MonitorActions.jsx';
import { StatusBadge } from '../components/monitors/StatusBadge.jsx';
import { DateRangeSelector } from '../components/ui/DateRangeSelector.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { MetricCard } from '../components/ui/MetricCard.jsx';
import { useToast } from '../components/ui/ToastRegion.jsx';
import { useMonitorIncidents } from '../hooks/useIncidents.js';
import { useMonitorLogs } from '../hooks/useMonitorLogs.js';
import {
  useDeleteMonitor,
  useMonitorDetail,
  useToggleMonitorActive,
} from '../hooks/useMonitors.js';
import { useMonitorStats } from '../hooks/useMonitorStats.js';
import { useRealtimeStatus } from '../hooks/useRealtimeStatus.js';
import { formatUtcOrLocalTimestamp } from '../utils/dates.js';
import { formatIntervalSeconds, formatResponseTime } from '../utils/duration.js';
import { isSafeHttpUrl } from '../utils/monitorStatus.js';

export function MonitorDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { addToast } = useToast();

  const [statsWindow, setStatsWindow] = useState('24h');
  const [logStatusFilter, setLogStatusFilter] = useState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [actionError, setActionError] = useState(null);

  const detailQuery = useMonitorDetail(id);
  const statsQuery = useMonitorStats(id, statsWindow);
  const incidentsQuery = useMonitorIncidents(id);
  const chartLogsQuery = useMonitorLogs(id, { limit: 100 });
  const logsQuery = useMonitorLogs(id, { status: logStatusFilter, limit: 50 });

  const toggleMutation = useToggleMonitorActive();
  const deleteMutation = useDeleteMonitor();
  const { staleHistoryMonitors, clearHistoryStale } = useRealtimeStatus();

  const hasNewChecks = staleHistoryMonitors.has(id);

  if (detailQuery.isLoading) {
    return (
      <GlassCard>
        <LoadingState label="Loading endpoint details" rows={6} />
      </GlassCard>
    );
  }

  if (detailQuery.error) {
    return (
      <div>
        <ErrorState
          title={detailQuery.error.status === 404 ? 'Endpoint not found' : 'Unable to load endpoint'}
          message={
            detailQuery.error.status === 404
              ? 'This endpoint does not exist or has been deleted.'
              : detailQuery.error.message
          }
          onRetry={detailQuery.error.status === 404 ? null : () => detailQuery.refetch()}
        />
        <Link to="/monitors" className="pw-btn">
          Back to Endpoints
        </Link>
      </div>
    );
  }

  const monitor = detailQuery.data;

  const handleToggleActive = async () => {
    setActionError(null);
    try {
      const updated = await toggleMutation.mutateAsync({
        id: monitor.id,
        isActive: !monitor.isActive,
      });
      addToast({
        title: updated.isActive ? 'Endpoint resumed' : 'Endpoint paused',
        message: updated.name,
        variant: 'info',
      });
    } catch (err) {
      setActionError(err?.message || 'Unable to update monitoring state.');
    }
  };

  const handleConfirmDelete = async () => {
    setActionError(null);
    try {
      await deleteMutation.mutateAsync(monitor.id);
      addToast({
        title: 'Endpoint deleted',
        message: `${monitor.name} removed from active monitoring.`,
        variant: 'info',
      });
      navigate('/monitors', { replace: true });
    } catch (err) {
      setActionError(err?.message || 'Unable to delete endpoint.');
      setConfirmDeleteOpen(false);
    }
  };

  const stats = statsQuery.data;

  return (
    <div>
      <div className="pw-page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 className="pw-page-title">{monitor.name}</h1>
            <StatusBadge monitor={monitor} />
          </div>
          <div className="pw-mono" style={{ color: 'var(--pw-text-muted)', marginTop: 6 }}>
            {monitor.method}{' '}
            {isSafeHttpUrl(monitor.url) ? (
              <a href={monitor.url} target="_blank" rel="noopener noreferrer">
                {monitor.url}
              </a>
            ) : (
              monitor.url
            )}
          </div>
        </div>

        <MonitorActions
          monitor={monitor}
          onToggleActive={handleToggleActive}
          onRequestDelete={() => setConfirmDeleteOpen(true)}
          isToggling={toggleMutation.isPending}
          isDeleting={deleteMutation.isPending}
          showDetailsLink={false}
        />
      </div>

      {actionError ? <InlineAlert variant="error">{actionError}</InlineAlert> : null}

      {!monitor.isActive ? (
        <InlineAlert variant="warn">
          Monitoring is paused. Stored status ({monitor.currentStatus}) is preserved, and uptime
          windows may include gaps while paused.
        </InlineAlert>
      ) : null}

      <div className="pw-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <MetricCard
          label="Latest Response"
          value={formatResponseTime(monitor.lastResponseTime)}
          subtext={`Code: ${monitor.lastStatusCode ?? '—'} (expected ${monitor.expectedStatus})`}
          accent="blue"
        />
        <MetricCard
          label="Last Checked"
          value={<LastChecked timestamp={monitor.lastCheckedAt} />}
          subtext={monitor.lastCheckedAt ? formatUtcOrLocalTimestamp(monitor.lastCheckedAt) : 'Pending'}
          accent="lavender"
        />
        <MetricCard
          label="Consecutive Failures"
          value={monitor.consecutiveFailures}
          subtext="Down threshold: 3 · Recovery: 1"
          accent={monitor.consecutiveFailures > 0 ? 'red' : 'green'}
        />
        <MetricCard
          label="Schedule & Timeout"
          value={`Every ${formatIntervalSeconds(monitor.interval)}`}
          subtext={`Timeout ${monitor.timeout} ms · v${monitor.configVersion}`}
          accent="neutral"
        />
      </div>

      {monitor.lastErrorMessage ? (
        <InlineAlert variant="error" title="Latest check error">
          {monitor.lastErrorMessage}
        </InlineAlert>
      ) : null}

      <GlassCard
        title="Uptime & Latency Statistics"
        headerAction={<DateRangeSelector value={statsWindow} onChange={setStatsWindow} />}
      >
        {statsQuery.error ? (
          <ErrorState
            title="Unable to load statistics"
            message={statsQuery.error.message}
            onRetry={() => statsQuery.refetch()}
          />
        ) : statsQuery.isLoading && !stats ? (
          <LoadingState label="Loading statistics" rows={3} />
        ) : stats?.recordedChecks === 0 ? (
          <p className="pw-help">No recorded checks in this {statsWindow} window.</p>
        ) : (
          <div>
            <div
              className="pw-kpi-grid"
              style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', marginBottom: 14 }}
            >
              <div>
                <div className="pw-kpi-label">Uptime ({statsWindow})</div>
                <div className="pw-kpi-value" style={{ color: 'var(--pw-green)' }}>
                  {stats?.uptimePct !== null ? `${stats.uptimePct}%` : '—'}
                </div>
                <div className="pw-kpi-sub">
                  {stats?.successCount}/{stats?.recordedChecks} checks succeeded
                </div>
              </div>
              <div>
                <div className="pw-kpi-label">Avg Latency (All)</div>
                <div className="pw-kpi-value">{formatResponseTime(stats?.avgResponseTime)}</div>
                <div className="pw-kpi-sub">
                  Success-only: {formatResponseTime(stats?.avgResponseTimeSuccessOnly)}
                </div>
              </div>
              <div>
                <div className="pw-kpi-label">Max Latency</div>
                <div className="pw-kpi-value">{formatResponseTime(stats?.maxResponseTime)}</div>
                <div className="pw-kpi-sub">
                  Dropped/coalesced: {stats?.droppedChecksApprox ?? 0}
                </div>
              </div>
            </div>
            <UptimeBar logs={chartLogsQuery.rows} />
          </div>
        )}
      </GlassCard>

      <ResponseTimeChart logs={chartLogsQuery.rows} />

      <GlassCard title="Incidents (Last 30 Days)">
        <IncidentList
          incidents={incidentsQuery.data?.data}
          isLoading={incidentsQuery.isLoading}
          error={incidentsQuery.error}
          onRetry={() => incidentsQuery.refetch()}
        />
      </GlassCard>

      <GlassCard
        title="Monitoring History"
        headerAction={
          <div className="pw-actions-row">
            <label htmlFor="pw-log-status" className="pw-help">
              Outcome:
            </label>
            <select
              id="pw-log-status"
              className="pw-select"
              value={logStatusFilter}
              onChange={(e) => setLogStatusFilter(e.target.value)}
            >
              <option value="">All</option>
              <option value="success">Success only</option>
              <option value="failure">Failures only</option>
            </select>
          </div>
        }
      >
        {hasNewChecks ? (
          <InlineAlert variant="info">
            New monitoring checks were recorded.{' '}
            <button
              type="button"
              className="pw-btn pw-btn-sm"
              onClick={() => {
                clearHistoryStale(id);
                chartLogsQuery.refetch();
                logsQuery.refetch();
              }}
            >
              Load latest checks
            </button>
          </InlineAlert>
        ) : null}

        <PingLogTable
          rows={logsQuery.rows}
          isLoading={logsQuery.isLoading}
          isLoadingMore={logsQuery.isLoadingMore}
          hasNextPage={logsQuery.hasNextPage}
          error={logsQuery.error}
          hasFilter={Boolean(logStatusFilter)}
          isPausedBeforeCheck={!monitor.isActive && !monitor.lastCheckedAt}
          onRetry={logsQuery.refetch}
          onLoadMore={logsQuery.loadMore}
        />
      </GlassCard>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete Endpoint"
        message={`"${monitor.name}" will be removed from monitoring and scheduled checks will stop immediately. Historical PingLogs remain retained for 35 days.`}
        confirmLabel="Delete Endpoint"
        destructive
        busy={deleteMutation.isPending}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}
