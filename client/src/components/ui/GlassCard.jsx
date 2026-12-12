import React from 'react';

export function GlassCard({
  title = null,
  subtitle = null,
  headerAction = null,
  interactive = false,
  className = '',
  style = undefined,
  children,
  ...rest
}) {
  return (
    <section
      className={`pw-card ${interactive ? 'pw-card-interactive' : ''} ${className}`.trim()}
      style={style}
      {...rest}
    >
      {title || headerAction ? (
        <div className="pw-card-header">
          <div>
            {title ? <h2 className="pw-card-title">{title}</h2> : null}
            {subtitle ? <div className="pw-help">{subtitle}</div> : null}
          </div>
          {headerAction ? <div>{headerAction}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
