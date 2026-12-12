import React from 'react';

const DEFAULT_OPTIONS = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

export function DateRangeSelector({
  value,
  onChange,
  options = DEFAULT_OPTIONS,
  ariaLabel = 'Select time range',
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      style={{
        display: 'inline-flex',
        background: 'rgba(255,255,255,0.03)',
        border: '1px solid var(--pw-border)',
        borderRadius: 'var(--pw-radius-sm)',
        padding: 2,
        gap: 2,
      }}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            className="pw-btn pw-btn-sm"
            style={{
              minHeight: 26,
              padding: '2px 10px',
              border: 'none',
              background: active ? 'rgba(185, 171, 255, 0.16)' : 'transparent',
              color: active ? '#ffffff' : 'var(--pw-text-muted)',
            }}
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
