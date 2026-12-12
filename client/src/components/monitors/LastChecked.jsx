import React from 'react';
import { formatRelativeTime, formatUtcOrLocalTimestamp } from '../../utils/dates.js';

export function LastChecked({ timestamp }) {
  if (!timestamp) {
    return <span className="pw-help">Not checked yet</span>;
  }
  return (
    <time dateTime={timestamp} title={formatUtcOrLocalTimestamp(timestamp)}>
      {formatRelativeTime(timestamp)}
    </time>
  );
}
