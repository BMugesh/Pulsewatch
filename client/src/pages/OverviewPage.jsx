import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { InfrastructureHealthBar } from '../components/charts/InfrastructureHealthBar.jsx';
import { ResponseTimeChart } from '../components/charts/ResponseTimeChart.jsx';
import { StatusDistributionChart } from '../components/charts/StatusDistributionChart.jsx';
import { ActivityFeed } from '../components/dashboard/ActivityFeed.jsx';
import { RecentIncidents } from '../components/dashboard/RecentIncidents.jsx';
import { SummaryCards } from '../components/dashboard/SummaryCards.jsx';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog.jsx';
import { EmptyState } from '../components/feedback/EmptyState.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { EndpointFormModal } from '../components/monitors/EndpointFormModal.jsx';
import { EndpointTable } from '../components/monitors/EndpointTable.jsx';
import { DateRangeSelector } from '../components/ui/DateRangeSelector.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { SearchBar } from '../components/ui/SearchBar.jsx';
import { useToast } from '../components/ui/ToastRegion.jsx';
import { useActivity } from '../hooks/useActivity.js';
import { useDashboardSummary } from '../hooks/useDashboardSummary.js';
import { useFleetUptime } from '../hooks/useFleetUptime.js';
import {
  useAllMonitors,
  useDeleteMonitor,
  useToggleMonitorActive,
} from '../hooks/useMonitors.js';
import { useRealtimeStatus } from '../hooks/useRealtimeStatus.js';

export function OverviewPage() {
  const [fleetWindow, setFleetWindow] = useState('7d');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [togglingId, setTogglingId] = useState(null);
  const [tablePage, setTablePage] = useState(1);
  const PAGE_SIZE = 50;

  const { refreshAllVisible } = useRealtimeStatus();
  const { addToast } = useToast();

  const summaryQuery = useDashboardSummary();
  const fleetQuery = useFleetUptime(fleetWindow);
  const monitorsQuery = useAllMonitors();
  const activityQuery = useActivity({ limit: 60 });

  const toggleMutation = useToggleMonitorActive();
  const deleteMutation = useDeleteMonitor();

  const monitors = useMemo(() => monitorsQuery.data?.data || [], [monitorsQuery.data]);
  const activityItems = useMemo(() => activityQuery.data?.data || [], [activityQuery.data]);

  const filteredMonitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return monitors.filter((m) => {
      if (statusFilter === 'paused' && m.isActive) return false;
      if (statusFilter && statusFilter !== 'paused') {
        if (!m.isActive || m.currentStatus !== statusFilter) return false;
      }
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.url.toLowerCase().includes(q) ||
        m.method.toLowerCase().includes(q)
      );
    });
  }, [monitors, searchQuery, statusFilter]);

  const totalTablePages = Math.max(1, Math.ceil(filteredMonitors.length / PAGE_SIZE));
  const safeTablePage = Math.min(tablePage, totalTablePages);
  const pagedMonitors = useMemo(() => {
    const start = (safeTablePage - 1) * PAGE_SIZE;
    return filteredMonitors.slice(start, start + PAGE_SIZE);
  }, [filteredMonitors, safeTablePage]);

  const handleToggleActive = async (monitor) => {
    setTogglingId(monitor.id);
    try {
      const updated = await toggleMutation.mutateAsync({
        id: monitor.id,
        isActive: !monitor.isActive,
      });
      addToast({
        title: updated.isActive ? 'Monitoring resumed' : 'Monitoring paused',
        message: updated.name,
        variant: 'info',
      });
    } catch (err) {
      addToast({
        title: 'Failed to update endpoint',
        message: err?.message || 'Unable to toggle monitoring state.',
        variant: 'error',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      addToast({
        title: 'Endpoint deleted',
        message: `${deleteTarget.name} removed from active monitoring.`,
        variant: 'info',
      });
      setDeleteTarget(null);
    } catch (err) {
      addToast({
        title: 'Delete failed',
        message: err?.message || 'Unable to delete endpoint.',
        variant: 'error',
      });
      setDeleteTarget(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Real-time visibility into your API infrastructure."
        actions={
          <>
            <DateRangeSelector
              value={fleetWindow}
              onChange={setFleetWindow}
              ariaLabel="Dashboard time range"
            />
            <button type="button" className="pw-btn" onClick={refreshAllVisible}>
              Refresh
            </button>
            <button
              type="button"
              className="pw-btn pw-btn-primary"
              onClick={() => setAddModalOpen(true)}
            >
              + Add Endpoint
            </button>
          </>
        }
      />

      {/* 1. Six KPI Cards */}
      <SummaryCards
        summary={summaryQuery.data}
        summaryLoading={summaryQuery.isLoading}
        summaryError={summaryQuery.error}
        onRetrySummary={() => summaryQuery.refetch()}
        monitors={monitors}
        activityItems={activityItems}
        fleetUptime={fleetQuery.data}
        fleetLoading={fleetQuery.isLoading}
        fleetError={fleetQuery.error}
        onRetryFleet={() => fleetQuery.refetch()}
        fleetWindow={fleetWindow}
        onFleetWindowChange={setFleetWindow}
      />

      {/* 2. Infrastructure Health Overview */}
      <InfrastructureHealthBar monitors={monitors} fleetUptime={fleetQuery.data} />

      {/* 3. Analytics: Response Time (~65%) + Endpoint Status Distribution (~35%) */}
      <div className="pw-analytics-grid">
        <ResponseTimeChart
          logs={activityItems}
          title="API Response Time Analytics (Recent Checks)"
          style={{ marginBottom: 0 }}
        />
        <StatusDistributionChart monitors={monitors} />
      </div>

      {/* 4. Operations: Recent Incidents + Live Monitoring Activity */}
      <div className="pw-two-col" style={{ marginBottom: 18 }}>
        <RecentIncidents
          monitors={monitors}
          isLoading={monitorsQuery.isLoading}
          error={monitorsQuery.error}
          onRetry={() => monitorsQuery.refetch()}
        />
        <ActivityFeed
          items={activityItems.slice(0, 10)}
          isLoading={activityQuery.isLoading}
          error={activityQuery.error}
          onRetry={() => activityQuery.refetch()}
        />
      </div>

      {/* 5. Full-width Endpoint Overview Table */}
      <GlassCard
        title="Endpoint Overview"
        subtitle="Live registered endpoints connected to automated monitoring"
        headerAction={
          <div className="pw-actions-row">
            <SearchBar
              value={searchQuery}
              onChange={(val) => {
                setSearchQuery(val);
                setTablePage(1);
              }}
              placeholder="Filter endpoints..."
              style={{ width: 210 }}
            />
            <select
              aria-label="Filter endpoints by status"
              className="pw-select"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setTablePage(1);
              }}
            >
              <option value="">All states</option>
              <option value="up">Operational (Up)</option>
              <option value="down">Down</option>
              <option value="unknown">Unknown</option>
              <option value="paused">Paused</option>
            </select>
            <Link to="/monitors" className="pw-btn pw-btn-sm">
              Full View
            </Link>
          </div>
        }
      >
        {monitorsQuery.error ? (
          <ErrorState
            title="Unable to load endpoints"
            message={monitorsQuery.error.message}
            onRetry={() => monitorsQuery.refetch()}
          />
        ) : monitorsQuery.isLoading && !monitorsQuery.data ? (
          <LoadingState label="Loading endpoints" rows={4} />
        ) : monitors.length === 0 ? (
          <EmptyState
            title="No endpoints registered yet"
            description="Add an HTTP or HTTPS API endpoint to begin automated health monitoring."
            action={
              <button
                type="button"
                className="pw-btn pw-btn-primary"
                onClick={() => setAddModalOpen(true)}
              >
                + Add Endpoint
              </button>
            }
          />
        ) : filteredMonitors.length === 0 ? (
          <EmptyState
            title="No endpoints match your filter"
            description="Try clearing the search query or status filter."
            action={
              <button
                type="button"
                className="pw-btn"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('');
                }}
              >
                Clear filters
              </button>
            }
          />
        ) : (
          <>
            <EndpointTable
              monitors={pagedMonitors}
              onToggleActive={handleToggleActive}
              onRequestDelete={setDeleteTarget}
              onEditMonitor={setEditTarget}
              togglingId={togglingId}
            />
            {totalTablePages > 1 ? (
              <div
                className="pw-actions-row"
                style={{ marginTop: 14, justifyContent: 'space-between' }}
              >
                <span className="pw-help">
                  Showing {(safeTablePage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safeTablePage * PAGE_SIZE, filteredMonitors.length)} of{' '}
                  {filteredMonitors.length} endpoints
                </span>
                <div className="pw-actions-row">
                  <button
                    type="button"
                    className="pw-btn pw-btn-sm"
                    disabled={safeTablePage <= 1}
                    onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </button>
                  <span className="pw-help">
                    Page {safeTablePage} of {totalTablePages}
                  </span>
                  <button
                    type="button"
                    className="pw-btn pw-btn-sm"
                    disabled={safeTablePage >= totalTablePages}
                    onClick={() => setTablePage((p) => Math.min(totalTablePages, p + 1))}
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </GlassCard>

      <EndpointFormModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
      />

      <EndpointFormModal
        open={Boolean(editTarget)}
        monitor={editTarget}
        onClose={() => setEditTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Endpoint"
        message={
          deleteTarget
            ? `"${deleteTarget.name}" will be removed from monitoring and scheduled checks will stop immediately. Historical PingLogs remain retained for 35 days.`
            : ''
        }
        confirmLabel="Delete Endpoint"
        destructive
        busy={deleteMutation.isPending}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
