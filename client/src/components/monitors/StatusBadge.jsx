import React from 'react';
import { getDisplayStatus, STATUS_LABELS, STATUS_SYMBOLS } from '../../utils/monitorStatus.js';

export function StatusBadge({ monitor, statusOverride = null }) {
  const displayStatus = statusOverride || getDisplayStatus(monitor);
  const label = STATUS_LABELS[displayStatus] || 'Unknown';
  const symbol = STATUS_SYMBOLS[displayStatus] || '○';
  const className = `pw-badge pw-badge-${displayStatus}`;

  return (
    <span className={className}>
      <span aria-hidden="true">{symbol}</span>
      <span>{label}</span>
    </span>
  );
}
