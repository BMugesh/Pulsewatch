import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatIntervalSeconds, formatResponseTime } from '../../utils/duration.js';
import { getDisplayStatus } from '../../utils/monitorStatus.js';
import { LastChecked } from './LastChecked.jsx';
import { MonitorActions } from './MonitorActions.jsx';
import { StatusBadge } from './StatusBadge.jsx';

export function EndpointTable({
  monitors,
  onToggleActive = null,
  onRequestDelete = null,
  onEditMonitor = null,
  togglingId = null,
  compact = false,
}) {
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortDir, setSortDir] = useState('desc');

  const toggleSort = (col) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
  };

  const sortedMonitors = useMemo(() => {
    const list = [...(monitors || [])];
    list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortBy === 'status') cmp = getDisplayStatus(a).localeCompare(getDisplayStatus(b));
      else if (sortBy === 'responseTime') {
        cmp = (a.lastResponseTime ?? Number.MAX_SAFE_INTEGER) - (b.lastResponseTime ?? Number.MAX_SAFE_INTEGER);
      } else if (sortBy === 'lastCheckedAt') {
        cmp = (Date.parse(a.lastCheckedAt || '') || 0) - (Date.parse(b.lastCheckedAt || '') || 0);
      } else {
        cmp = (Date.parse(a.createdAt || '') || 0) - (Date.parse(b.createdAt || '') || 0);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [monitors, sortBy, sortDir]);

  const sortArrow = (col) => (sortBy === col ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '');

  return (
    <div className="pw-table-wrap" tabIndex={0} aria-label="Registered endpoints table">
      <table className="pw-table">
        <thead>
          <tr>
            <th scope="col">
              <button
                type="button"
                onClick={() => toggleSort('name')}
                style={{ background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}
              >
                Endpoint{sortArrow('name')}
              </button>
            </th>
            <th scope="col" className="pw-hide-tablet">
              Method
            </th>
            <th scope="col">
              <button
                type="button"
                onClick={() => toggleSort('status')}
                style={{ background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}
              >
                Status{sortArrow('status')}
              </button>
            </th>
            <th scope="col">
              <button
                type="button"
                onClick={() => toggleSort('responseTime')}
                style={{ background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}
              >
                Response Time{sortArrow('responseTime')}
              </button>
            </th>
            <th scope="col" className="pw-hide-narrow">
              Interval / Target
            </th>
            <th scope="col">
              <button
                type="button"
                onClick={() => toggleSort('lastCheckedAt')}
                style={{ background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}
              >
                Last Checked{sortArrow('lastCheckedAt')}
              </button>
            </th>
            {!compact && onToggleActive && onRequestDelete ? <th scope="col">Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {sortedMonitors.map((monitor) => (
            <tr key={monitor.id}>
              <td>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Link to={`/monitors/${monitor.id}`} style={{ fontWeight: 600, color: '#ffffff' }}>
                    {monitor.name}
                  </Link>
                  <span className="pw-badge pw-badge-paused pw-show-tablet-inline">{monitor.method}</span>
                </div>
                <div className="pw-mono pw-endpoint-url" style={{ color: 'var(--pw-text-muted)', maxWidth: 320 }}>
                  {monitor.url}
                </div>
                {monitor.isActive && monitor.consecutiveFailures > 0 && monitor.currentStatus !== 'down' ? (
                  <div className="pw-help" style={{ color: 'var(--pw-warn-text)', marginTop: 2 }}>
                    Warning: {monitor.consecutiveFailures}/3 failures before Down
                  </div>
                ) : null}
              </td>
              <td className="pw-hide-tablet">
                <span className="pw-badge pw-badge-paused">{monitor.method}</span>
              </td>
              <td>
                <StatusBadge monitor={monitor} />
              </td>
              <td>{formatResponseTime(monitor.lastResponseTime)}</td>
              <td className="pw-hide-narrow">
                <div>{formatIntervalSeconds(monitor.interval)}</div>
                <div className="pw-help">HTTP {monitor.expectedStatus}</div>
              </td>
              <td>
                <LastChecked timestamp={monitor.lastCheckedAt} />
              </td>
              {!compact && onToggleActive && onRequestDelete ? (
                <td>
                  <div className="pw-actions-row">
                    {onEditMonitor ? (
                      <button
                        type="button"
                        className="pw-btn pw-btn-sm"
                        onClick={() => onEditMonitor(monitor)}
                      >
                        Quick Edit
                      </button>
                    ) : null}
                    <MonitorActions
                      monitor={monitor}
                      onToggleActive={onToggleActive}
                      onRequestDelete={onRequestDelete}
                      isToggling={togglingId === monitor.id}
                    />
                  </div>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
