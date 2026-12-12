import React, { useMemo } from 'react';
import { formatRelativeTime } from '../../utils/dates.js';
import { formatResponseTime } from '../../utils/duration.js';
import { ErrorState } from '../feedback/ErrorState.jsx';
import { LoadingState } from '../feedback/LoadingState.jsx';
import { DateRangeSelector } from '../ui/DateRangeSelector.jsx';
import { MetricCard } from '../ui/MetricCard.jsx';

export function SummaryCards({
  summary,
  summaryLoading,
  summaryError,
  onRetrySummary,
  monitors = [],
  activityItems = [],
  fleetUptime,
  fleetLoading,
  fleetError,
  onRetryFleet,
  fleetWindow,
  onFleetWindowChange,
}) {
  const warningCount = useMemo(
    () =>
      monitors.filter(
        (m) => m.isActive && m.currentStatus !== 'down' && (m.consecutiveFailures || 0) > 0
      ).length,
    [monitors]
  );

  const latencySparkline = useMemo(() => {
    if (!Array.isArray(activityItems) || activityItems.length < 2) return null;
    return [...activityItems]
      .slice(0, 14)
      .reverse()
      .map((a) => Number(a.responseTime ?? 0));
  }, [activityItems]);

  if (summaryError) {
    return (
      <ErrorState
        title="Unable to load summary KPIs"
        message={summaryError.message}
        onRetry={onRetrySummary}
      />
    );
  }

  if (summaryLoading && !summary) {
    return (
      <div className="pw-kpi-grid">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="pw-kpi-card">
            <LoadingState label="Loading KPI" rows={2} />
          </div>
        ))}
      </div>
    );
  }

  const counts = summary?.countsByCurrentStatus || { up: 0, down: 0, unknown: 0 };

  return (
    <section aria-label="Dashboard summary metrics">
      <div className="pw-kpi-grid">
        <MetricCard
          label="Total Endpoints"
          value={summary?.totalMonitors ?? 0}
          subtext={`${summary?.activeMonitors ?? 0} active · ${summary?.pausedMonitors ?? 0} paused`}
          accent="lavender"
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="2" y="3" width="20" height="7" rx="2" />
              <rect x="2" y="14" width="20" height="7" rx="2" />
            </svg>
          }
        />

        <MetricCard
          label="Operational"
          value={counts.up}
          subtext={`${counts.unknown} pending initial check`}
          accent="green"
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          }
        />

        <MetricCard
          label="Sub-Threshold Warning"
          value={warningCount}
          subtext="1–2 consecutive failures"
          accent={warningCount > 0 ? 'amber' : 'neutral'}
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 9v4M12 17h.01" />
              <path d="m10.29 3.86-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.71-3l-8-14a2 2 0 0 0-3.42 0Z" />
            </svg>
          }
        />

        <MetricCard
          label="Down Endpoints"
          value={counts.down}
          subtext={`${summary?.failuresLastHour ?? 0} failed checks in last 1h`}
          accent={counts.down > 0 ? 'red' : 'neutral'}
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" />
              <path d="m15 9-6 6M9 9l6 6" />
            </svg>
          }
        />

        <MetricCard
          label="Avg Response Time"
          value={formatResponseTime(summary?.avgLastResponseTime)}
          subtext="Mean of active endpoints"
          accent="blue"
          sparklineData={latencySparkline}
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
            </svg>
          }
        />

        <MetricCard
          label={`Overall Uptime (${fleetWindow})`}
          value={
            fleetError
              ? 'Error'
              : fleetLoading && !fleetUptime
                ? '...'
                : fleetUptime?.uptimePct !== null && fleetUptime?.uptimePct !== undefined
                  ? `${fleetUptime.uptimePct}%`
                  : '—'
          }
          subtext={
            fleetError ? (
              <button type="button" className="pw-btn pw-btn-sm" onClick={onRetryFleet}>
                Retry
              </button>
            ) : fleetUptime?.recordedChecks ? (
              `${fleetUptime.successCount}/${fleetUptime.recordedChecks} checks succeeded`
            ) : (
              'No recorded checks'
            )
          }
          accent="green"
          headerRight={
            <DateRangeSelector
              value={fleetWindow}
              onChange={onFleetWindowChange}
              ariaLabel="Fleet uptime window"
            />
          }
        />
      </div>

      {summary?.generatedAt ? (
        <div className="pw-help" style={{ marginBottom: 16 }}>
          Last updated {formatRelativeTime(summary.generatedAt)} · Raw logs retained 35 days · Max
          analytics window 30 days.
        </div>
      ) : null}
    </section>
  );
}
