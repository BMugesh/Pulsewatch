import React from 'react';

export function SearchBar({
  value,
  onChange,
  placeholder = 'Search endpoints...',
  ariaLabel = 'Search endpoints',
  style = undefined,
}) {
  return (
    <div style={{ position: 'relative', ...style }}>
      <input
        type="search"
        className="pw-input"
        style={{ width: '100%', paddingLeft: 30 }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
      />
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: 10,
          top: '50%',
          transform: 'translateY(-50%)',
          color: 'var(--pw-text-subtle)',
          pointerEvents: 'none',
        }}
      >
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.3-4.3" />
      </svg>
    </div>
  );
}
