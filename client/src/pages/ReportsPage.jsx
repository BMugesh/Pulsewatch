import React, { useState } from 'react';
import { EmptyState } from '../components/feedback/EmptyState.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { StatusBadge } from '../components/monitors/StatusBadge.jsx';
import { DateRangeSelector } from '../components/ui/DateRangeSelector.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useFleetUptime } from '../hooks/useFleetUptime.js';
import { useAllMonitors } from '../hooks/useMonitors.js';
import { formatIntervalSeconds, formatResponseTime } from '../utils/duration.js';

export function ReportsPage() {
  const [windowRange, setWindowRange] = useState('7d');
  const monitorsQuery = useAllMonitors();
  const fleetQuery = useFleetUptime(windowRange);

  const monitors = monitorsQuery.data?.data || [];
  const fleet = fleetQuery.data;

  const exportCsv = () => {
    const header = ['Name', 'URL', 'Method', 'Active', 'Status', 'LastResponseMs', 'IntervalSec', 'ExpectedStatus'];
    const lines = [header.join(',')];
    for (const m of monitors) {
      lines.push(
        [
          `"${String(m.name).replace(/"/g, '""')}"`,
          `"${String(m.url).replace(/"/g, '""')}"`,
          m.method,
          m.isActive,
          m.currentStatus,
          m.lastResponseTime ?? '',
          m.interval,
          m.expectedStatus,
        ].join(',')
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pulsewatch-report-${windowRange}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportJson = () => {
    const payload = {
      generatedAt: new Date().toISOString(),
      window: windowRange,
      fleetUptime: fleet || null,
      endpoints: monitors,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pulsewatch-report-${windowRange}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Reliability summary and exportable endpoint snapshots from live monitoring telemetry."
        actions={
          <>
            <DateRangeSelector value={windowRange} onChange={setWindowRange} />
            <button type="button" className="pw-btn" onClick={exportCsv} disabled={monitors.length === 0}>
              Export CSV
            </button>
            <button type="button" className="pw-btn pw-btn-primary" onClick={exportJson} disabled={monitors.length === 0}>
              Export JSON
            </button>
          </>
        }
      />

      <GlassCard
        title={`Fleet Availability Summary (${windowRange})`}
        subtitle={
          fleet?.recordedChecks
            ? `${fleet.successCount} successful checks out of ${fleet.recordedChecks} recorded checks`
            : 'No recorded checks in selected window'
        }
      >
        {fleetQuery.error ? (
          <ErrorState
            title="Unable to load fleet report"
            message={fleetQuery.error.message}
            onRetry={() => fleetQuery.refetch()}
          />
        ) : fleetQuery.isLoading ? (
          <LoadingState label="Loading report" rows={2} />
        ) : (
          <div style={{ fontSize: 28, fontWeight: 700, color: 'var(--pw-green)' }}>
            {fleet?.uptimePct !== null && fleet?.uptimePct !== undefined ? `${fleet.uptimePct}%` : '—'}
          </div>
        )}
      </GlassCard>

      <GlassCard title={`Endpoint Inventory Snapshot (${monitors.length})`}>
        {monitorsQuery.error ? (
          <ErrorState
            title="Unable to load endpoints"
            message={monitorsQuery.error.message}
            onRetry={() => monitorsQuery.refetch()}
          />
        ) : monitorsQuery.isLoading ? (
          <LoadingState label="Loading endpoint inventory" rows={4} />
        ) : monitors.length === 0 ? (
          <EmptyState
            title="No endpoints registered yet"
            description="Add an API endpoint to include it in exported uptime and inventory reports."
          />
        ) : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Method</th>
                  <th scope="col">Status</th>
                  <th scope="col">Last Response</th>
                  <th scope="col">Interval</th>
                </tr>
              </thead>
              <tbody>
                {monitors.map((m) => (
                  <tr key={m.id}>
                    <td style={{ fontWeight: 600 }}>{m.name}</td>
                    <td>{m.method}</td>
                    <td>
                      <StatusBadge monitor={m} />
                    </td>
                    <td>{formatResponseTime(m.lastResponseTime)}</td>
                    <td>{formatIntervalSeconds(m.interval)}</td>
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
