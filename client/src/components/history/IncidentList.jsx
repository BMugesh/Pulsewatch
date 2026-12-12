import React from 'react';
import { formatUtcOrLocalTimestamp } from '../../utils/dates.js';
import { formatDurationSeconds } from '../../utils/duration.js';
import { ErrorState } from '../feedback/ErrorState.jsx';
import { LoadingState } from '../feedback/LoadingState.jsx';

export function IncidentList({ incidents, isLoading, error, onRetry }) {
  if (error) {
    return <ErrorState title="Unable to load incidents" message={error.message} onRetry={onRetry} />;
  }

  if (isLoading && !incidents) {
    return <LoadingState label="Loading incidents" rows={3} />;
  }

  if (!incidents || incidents.length === 0) {
    return <p className="pw-help">No failure runs recorded in this 30-day window.</p>;
  }

  return (
    <div>
      <div className="pw-table-wrap">
        <table className="pw-table">
          <thead>
            <tr>
              <th scope="col">Status</th>
              <th scope="col">Started At</th>
              <th scope="col">Resolved At</th>
              <th scope="col">Duration</th>
              <th scope="col">Consecutive Failures</th>
              <th scope="col">Initial Error</th>
              <th scope="col">Last Status Code</th>
            </tr>
          </thead>
          <tbody>
            {incidents.map((inc, idx) => (
              <tr key={`${inc.startedAt}-${idx}`}>
                <td>
                  <span className={`pw-badge ${inc.ongoing ? 'pw-badge-down' : 'pw-badge-up'}`}>
                    {inc.ongoing ? '▲ Ongoing' : '● Resolved'}
                  </span>
                </td>
                <td>
                  {formatUtcOrLocalTimestamp(inc.startedAt)}
                  {inc.truncatedAtStart ? (
                    <div className="pw-help">May have started before window</div>
                  ) : null}
                </td>
                <td>{inc.endedAt ? formatUtcOrLocalTimestamp(inc.endedAt) : 'Ongoing'}</td>
                <td>{formatDurationSeconds(inc.durationSeconds)}</td>
                <td>{inc.failureCount}</td>
                <td>{inc.firstErrorType}</td>
                <td>{inc.lastStatusCode ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="pw-help" style={{ marginTop: 8 }}>
        Incidents are derived from maximal runs of consecutive failure checks within the retained
        window; pauses do not split adjacent failures.
      </p>
    </div>
  );
}
