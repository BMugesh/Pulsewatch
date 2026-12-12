import React from 'react';
import { formatUtcOrLocalTimestamp } from '../../utils/dates.js';

export function UptimeBar({ logs, maxItems = 30 }) {
  const recent = Array.isArray(logs) ? [...logs].slice(0, maxItems).reverse() : [];
  if (recent.length === 0) {
    return <p className="pw-help">No recorded checks yet.</p>;
  }

  const successCount = recent.filter((l) => l.status === 'success').length;
  const summaryText = `${successCount} of last ${recent.length} recorded checks succeeded.`;

  return (
    <div>
      <div className="pw-uptime-strip" role="img" aria-label={summaryText}>
        {recent.map((log) => (
          <span
            key={log.id}
            className={`pw-uptime-tick ${
              log.status === 'success' ? 'pw-uptime-tick-success' : 'pw-uptime-tick-failure'
            }`}
            title={`${formatUtcOrLocalTimestamp(log.checkedAt)} — ${log.status} (${log.responseTime} ms)`}
          />
        ))}
      </div>
      <div className="pw-help" style={{ marginTop: 6 }}>
        {summaryText}
      </div>
    </div>
  );
}
