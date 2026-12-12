import React from 'react';
import { Link } from 'react-router-dom';

export function MonitorActions({
  monitor,
  onToggleActive,
  onRequestDelete,
  isToggling = false,
  isDeleting = false,
  showDetailsLink = true,
}) {
  return (
    <div className="pw-actions-row">
      {showDetailsLink ? (
        <Link to={`/monitors/${monitor.id}`} className="pw-btn pw-btn-sm pw-hide-tablet">
          Details
        </Link>
      ) : null}
      <Link to={`/monitors/${monitor.id}/edit`} className="pw-btn pw-btn-sm">
        Edit
      </Link>
      <button
        type="button"
        className="pw-btn pw-btn-sm"
        disabled={isToggling || isDeleting}
        onClick={() => onToggleActive(monitor)}
      >
        {isToggling ? 'Updating...' : monitor.isActive ? 'Pause' : 'Resume'}
      </button>
      <button
        type="button"
        className="pw-btn pw-btn-sm pw-btn-danger"
        disabled={isToggling || isDeleting}
        onClick={() => onRequestDelete(monitor)}
      >
        Delete
      </button>
    </div>
  );
}
