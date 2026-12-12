import React from 'react';

export function ErrorState({ title = 'Unable to load data', message, onRetry = null }) {
  return (
    <div className="pw-alert pw-alert-error" role="alert">
      <div style={{ fontWeight: 600 }}>{title}</div>
      {message ? <div style={{ marginTop: 4 }}>{message}</div> : null}
      {onRetry ? (
        <div style={{ marginTop: 10 }}>
          <button type="button" className="pw-btn pw-btn-sm" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}
