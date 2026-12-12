import React from 'react';

export function PageHeader({ title, subtitle = null, actions = null }) {
  return (
    <div className="pw-page-header">
      <div>
        <h1 className="pw-page-title">{title}</h1>
        {subtitle ? <p className="pw-page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="pw-actions-row">{actions}</div> : null}
    </div>
  );
}
