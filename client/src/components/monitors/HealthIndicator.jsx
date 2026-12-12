import React from 'react';
import { getDisplayStatus } from '../../utils/monitorStatus.js';

const COLOR_MAP = {
  up: '#36D67E',
  down: '#E5484D',
  paused: 'rgba(255,255,255,0.35)',
  unknown: '#B9ABFF',
};

export function HealthIndicator({ monitor, size = 9 }) {
  const displayStatus = getDisplayStatus(monitor);
  const color =
    displayStatus === 'up' && monitor?.consecutiveFailures > 0
      ? '#E5A93D'
      : COLOR_MAP[displayStatus] || COLOR_MAP.unknown;

  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        borderRadius: '50%',
        backgroundColor: color,
        boxShadow: displayStatus === 'up' || displayStatus === 'down' ? `0 0 8px ${color}66` : 'none',
        flexShrink: 0,
      }}
    />
  );
}
