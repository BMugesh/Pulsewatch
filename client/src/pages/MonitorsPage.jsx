import React, { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ConfirmDialog } from '../components/feedback/ConfirmDialog.jsx';
import { EmptyState } from '../components/feedback/EmptyState.jsx';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { EndpointFormModal } from '../components/monitors/EndpointFormModal.jsx';
import { EndpointTable } from '../components/monitors/EndpointTable.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { SearchBar } from '../components/ui/SearchBar.jsx';
import { useToast } from '../components/ui/ToastRegion.jsx';
import {
  useDeleteMonitor,
  useMonitorsList,
  useToggleMonitorActive,
} from '../hooks/useMonitors.js';

export function MonitorsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const isActiveParam = searchParams.get('isActive') || '';
  const statusParam = searchParams.get('currentStatus') || '';
  const cursorParam = searchParams.get('cursor') || '';

  const [searchQuery, setSearchQuery] = useState('');
  const [actionError, setActionError] = useState(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [togglingId, setTogglingId] = useState(null);

  const { addToast } = useToast();

  const listQuery = useMonitorsList({
    isActive: isActiveParam || undefined,
    currentStatus: statusParam || undefined,
    limit: 50,
    cursor: cursorParam || undefined,
  });

  const toggleMutation = useToggleMonitorActive();
  const deleteMutation = useDeleteMonitor();

  const updateFilter = (key, value) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('cursor');
    setSearchParams(next);
  };

  const handleToggleActive = async (monitor) => {
    setActionError(null);
    setTogglingId(monitor.id);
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
      setActionError(err?.message || 'Unable to update monitor state.');
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setActionError(null);
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      addToast({
        title: 'Endpoint deleted',
        message: `${deleteTarget.name} soft-deleted (history retained 35 days).`,
        variant: 'info',
      });
      setDeleteTarget(null);
    } catch (err) {
      setActionError(err?.message || 'Unable to delete monitor.');
      setDeleteTarget(null);
    }
  };

  const rawMonitors = useMemo(() => listQuery.data?.data || [], [listQuery.data]);
  const monitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rawMonitors;
    return rawMonitors.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.url.toLowerCase().includes(q) ||
        m.method.toLowerCase().includes(q)
    );
  }, [rawMonitors, searchQuery]);

  const hasFilters = Boolean(isActiveParam || statusParam || searchQuery.trim());

  return (
    <div>
      <PageHeader
        title="Endpoints"
        subtitle="Manage registered HTTP/HTTPS endpoints, monitoring intervals, and status thresholds."
        actions={
          <>
            <Link to="/monitors/new" className="pw-btn">
              Full Form
            </Link>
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

      {actionError ? <InlineAlert variant="error">{actionError}</InlineAlert> : null}

      <GlassCard>
        <div className="pw-filters-bar" style={{ marginBottom: 14 }}>
          <div className="pw-field" style={{ minWidth: 220, flex: 1 }}>
            <label htmlFor="pw-endpoint-search" className="pw-label">
              Search Loaded Endpoints
            </label>
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search by name, URL, or method..."
              ariaLabel="Search endpoints"
            />
          </div>

          <div className="pw-field">
            <label htmlFor="pw-filter-active" className="pw-label">
              Monitoring State
            </label>
            <select
              id="pw-filter-active"
              className="pw-select"
              value={isActiveParam}
              onChange={(e) => updateFilter('isActive', e.target.value)}
            >
              <option value="">All</option>
              <option value="true">Active only</option>
              <option value="false">Paused only</option>
            </select>
          </div>

          <div className="pw-field">
            <label htmlFor="pw-filter-status" className="pw-label">
              Health Status
            </label>
            <select
              id="pw-filter-status"
              className="pw-select"
              value={statusParam}
              onChange={(e) => updateFilter('currentStatus', e.target.value)}
            >
              <option value="">All statuses</option>
              <option value="up">Up</option>
              <option value="down">Down</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>

          {hasFilters ? (
            <button
              type="button"
              className="pw-btn"
              onClick={() => {
                setSearchQuery('');
                setSearchParams(new URLSearchParams());
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>

        {listQuery.error ? (
          <ErrorState
            title="Unable to load endpoints"
            message={listQuery.error.message}
            onRetry={() => listQuery.refetch()}
          />
        ) : listQuery.isLoading && !listQuery.data ? (
          <LoadingState label="Loading endpoints" rows={5} />
        ) : monitors.length === 0 ? (
          hasFilters ? (
            <EmptyState
              title="No endpoints match these filters"
              description="Adjust or clear your active state, health status, or search filter."
              action={
                <button
                  type="button"
                  className="pw-btn"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchParams(new URLSearchParams());
                  }}
                >
                  Clear filters
                </button>
              }
            />
          ) : (
            <EmptyState
              title="No endpoints registered yet"
              description="Add an HTTP or HTTPS endpoint to start monitoring availability and latency."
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
          )
        ) : (
          <>
            <EndpointTable
              monitors={monitors}
              onToggleActive={handleToggleActive}
              onRequestDelete={setDeleteTarget}
              onEditMonitor={setEditTarget}
              togglingId={togglingId}
            />
            {cursorParam || (listQuery.data?.hasNextPage && listQuery.data?.nextCursor) ? (
              <div className="pw-actions-row" style={{ marginTop: 14 }}>
                {cursorParam ? (
                  <button
                    type="button"
                    className="pw-btn"
                    onClick={() => {
                      const next = new URLSearchParams(searchParams);
                      next.delete('cursor');
                      setSearchParams(next);
                    }}
                  >
                    First page
                  </button>
                ) : null}
                {listQuery.data?.hasNextPage && listQuery.data?.nextCursor ? (
                  <button
                    type="button"
                    className="pw-btn"
                    onClick={() => {
                      const next = new URLSearchParams(searchParams);
                      next.set('cursor', listQuery.data.nextCursor);
                      setSearchParams(next);
                    }}
                  >
                    Next page
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </GlassCard>

      <EndpointFormModal open={addModalOpen} onClose={() => setAddModalOpen(false)} />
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
