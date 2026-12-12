import React from 'react';
import { formatRelativeTime } from '../../utils/dates.js';

const STATE_CONFIG = {
  live: { label: 'Live', className: 'pw-badge-up', symbol: '●' },
  reconnecting: { label: 'Reconnecting', className: 'pw-badge-warn', symbol: '◌' },
  polling: { label: 'Polling (30s)', className: 'pw-badge-info', symbol: '↻' },
  offline: { label: 'Offline / Stale', className: 'pw-badge-down', symbol: '▲' },
};

export function ConnectionStatus({ state, lastSyncedAt }) {
  const cfg = STATE_CONFIG[state] || STATE_CONFIG.offline;
  return (
    <span
      className={`pw-badge ${cfg.className}`}
      title={lastSyncedAt ? `Last synced ${formatRelativeTime(lastSyncedAt)}` : 'Not synced yet'}
    >
      <span aria-hidden="true">{cfg.symbol}</span>
      <span>{cfg.label}</span>
    </span>
  );
}
