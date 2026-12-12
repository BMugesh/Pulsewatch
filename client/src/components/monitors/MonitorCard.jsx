import React from 'react';
import { Link } from 'react-router-dom';
import { formatIntervalSeconds, formatResponseTime } from '../../utils/duration.js';
import { isSafeHttpUrl } from '../../utils/monitorStatus.js';
import { LastChecked } from './LastChecked.jsx';
import { MonitorActions } from './MonitorActions.jsx';
import { StatusBadge } from './StatusBadge.jsx';

export function MonitorCard({ monitor, onToggleActive, onRequestDelete, busyId = null }) {
  const isBusy = busyId === monitor.id;
  return (
    <article className="pw-card" style={{ marginBottom: 0 }}>
      <div className="pw-card-header">
        <div>
          <Link to={`/monitors/${monitor.id}`} style={{ fontWeight: 600, fontSize: 15 }}>
            {monitor.name}
          </Link>
          <div className="pw-mono" style={{ color: 'var(--pw-text-muted)', marginTop: 2 }}>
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
        <StatusBadge monitor={monitor} />
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 8,
          marginTop: 8,
          fontSize: 13,
        }}
      >
        <div>
          <div className="pw-help">Response</div>
          <div>{formatResponseTime(monitor.lastResponseTime)}</div>
        </div>
        <div>
          <div className="pw-help">Interval</div>
          <div>{formatIntervalSeconds(monitor.interval)}</div>
        </div>
        <div>
          <div className="pw-help">Last Checked</div>
          <div>
            <LastChecked timestamp={monitor.lastCheckedAt} />
          </div>
        </div>
      </div>

      {monitor.lastErrorMessage ? (
        <div className="pw-help" style={{ color: 'var(--pw-down-text)', marginTop: 8 }}>
          Latest error: {monitor.lastErrorMessage}
          {monitor.consecutiveFailures > 0 ? ` (${monitor.consecutiveFailures} consecutive)` : ''}
        </div>
      ) : null}

      {onToggleActive && onRequestDelete ? (
        <div style={{ marginTop: 12 }}>
          <MonitorActions
            monitor={monitor}
            onToggleActive={onToggleActive}
            onRequestDelete={onRequestDelete}
            isToggling={isBusy}
          />
        </div>
      ) : null}
    </article>
  );
}
