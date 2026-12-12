import React, { useMemo } from 'react';

const ACCENT_MAP = {
  green: { color: '#36D67E', bg: 'rgba(54, 214, 126, 0.12)', border: 'rgba(54, 214, 126, 0.28)' },
  red: { color: '#E5484D', bg: 'rgba(229, 72, 77, 0.13)', border: 'rgba(229, 72, 77, 0.30)' },
  amber: { color: '#E5A93D', bg: 'rgba(229, 169, 61, 0.13)', border: 'rgba(229, 169, 61, 0.30)' },
  lavender: { color: '#B9ABFF', bg: 'rgba(185, 171, 255, 0.12)', border: 'rgba(185, 171, 255, 0.28)' },
  blue: { color: '#5299D8', bg: 'rgba(82, 153, 216, 0.12)', border: 'rgba(82, 153, 216, 0.28)' },
  neutral: { color: '#DCDCE0', bg: 'rgba(255, 255, 255, 0.05)', border: 'rgba(255, 255, 255, 0.10)' },
};

function Sparkline({ data, color }) {
  const path = useMemo(() => {
    if (!Array.isArray(data) || data.length < 2) return null;
    const min = Math.min(...data);
    const max = Math.max(...data);
    const span = max - min || 1;
    const width = 68;
    const height = 22;
    return data
      .map((val, i) => {
        const x = (i / (data.length - 1)) * width;
        const y = height - ((val - min) / span) * (height - 4) - 2;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [data]);

  if (!path) return null;
  return (
    <svg width="68" height="22" viewBox="0 0 68 22" aria-hidden="true">
      <path d={path} fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function MetricCard({
  label,
  value,
  subtext = '',
  icon = null,
  accent = 'neutral',
  sparklineData = null,
  headerRight = null,
}) {
  const theme = ACCENT_MAP[accent] || ACCENT_MAP.neutral;

  return (
    <article className="pw-kpi-card" aria-label={label}>
      <div className="pw-kpi-top">
        <span className="pw-kpi-label">{label}</span>
        {headerRight ||
          (icon ? (
            <span
              className="pw-kpi-icon"
              style={{
                color: theme.color,
                backgroundColor: theme.bg,
                borderColor: theme.border,
              }}
              aria-hidden="true"
            >
              {icon}
            </span>
          ) : null)}
      </div>
      <div className="pw-kpi-value-row">
        <div
          className="pw-kpi-value"
          style={{ color: accent === 'red' && Number(value) > 0 ? '#ff7c80' : accent === 'green' ? theme.color : '#ffffff' }}
        >
          {value}
        </div>
        <Sparkline data={sparklineData} color={theme.color} />
      </div>
      {subtext ? <div className="pw-kpi-sub">{subtext}</div> : null}
    </article>
  );
}
