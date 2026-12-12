import React from 'react';

export function InlineAlert({ variant = 'info', title = null, children }) {
  const variantClass =
    variant === 'error'
      ? 'pw-alert-error'
      : variant === 'warn'
        ? 'pw-alert-warn'
        : variant === 'success'
          ? 'pw-alert-success'
          : '';

  return (
    <div className={`pw-alert ${variantClass}`} role={variant === 'error' ? 'alert' : 'status'}>
      {title ? <div style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div> : null}
      <div>{children}</div>
    </div>
  );
}
