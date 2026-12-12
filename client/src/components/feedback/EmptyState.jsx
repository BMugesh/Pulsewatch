import React from 'react';

export function EmptyState({ title, description, action = null }) {
  return (
    <div className="pw-card" role="region" aria-label={title}>
      <h3 className="pw-card-title">{title}</h3>
      {description ? <p className="pw-help" style={{ marginTop: 6 }}>{description}</p> : null}
      {action ? <div style={{ marginTop: 12 }}>{action}</div> : null}
    </div>
  );
}
