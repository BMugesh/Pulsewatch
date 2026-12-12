import React from 'react';
import { GlassCard } from '../ui/GlassCard.jsx';

export function InfrastructureHealthBar({ monitors = [], fleetUptime = null }) {
  const total = monitors.length;

  let operational = 0;
  let warning = 0;
  let down = 0;
  let unknown = 0;
  let paused = 0;

  for (const m of monitors) {
    if (!m.isActive) {
      paused += 1;
    } else if (m.currentStatus === 'down') {
      down += 1;
    } else if (m.consecutiveFailures > 0) {
      warning += 1;
    } else if (m.currentStatus === 'up') {
      operational += 1;
    } else {
      unknown += 1;
    }
  }

  const pct = (count) => (total === 0 ? 0 : Math.round((count / total) * 100));
  const opPct = pct(operational);
  const warnPct = pct(warning);
  const downPct = pct(down);
  const unknownPct = pct(unknown);
  const pausedPct = pct(paused);

  const uptimeLabel =
    fleetUptime?.uptimePct !== null && fleetUptime?.uptimePct !== undefined
      ? `${fleetUptime.uptimePct}% fleet availability (${fleetUptime.window})`
      : 'Awaiting recorded checks';

  return (
    <GlassCard
      title="Infrastructure Health Overview"
      subtitle={uptimeLabel}
      headerAction={
        <span className="pw-badge pw-badge-up">
          {total > 0 ? `${opPct}% Operational` : 'No Endpoints'}
        </span>
      }
    >
      {total === 0 ? (
        <p className="pw-help" style={{ margin: 0 }}>
          Register API endpoints to compute live infrastructure health distribution.
        </p>
      ) : (
        <>
          <div
            className="pw-health-segments"
            role="img"
            aria-label={`Health distribution: ${operational} operational, ${warning} sub-threshold warning, ${down} down, ${unknown} unknown, ${paused} paused`}
          >
            {operational > 0 ? (
              <div
                className="pw-health-segment"
                style={{ width: `${(operational / total) * 100}%`, background: 'var(--pw-green)' }}
                title={`Operational: ${operational} (${opPct}%)`}
              />
            ) : null}
            {warning > 0 ? (
              <div
                className="pw-health-segment"
                style={{ width: `${(warning / total) * 100}%`, background: 'var(--pw-amber)' }}
                title={`Warning (1-2 failures): ${warning} (${warnPct}%)`}
              />
            ) : null}
            {down > 0 ? (
              <div
                className="pw-health-segment"
                style={{ width: `${(down / total) * 100}%`, background: 'var(--pw-red)' }}
                title={`Down: ${down} (${downPct}%)`}
              />
            ) : null}
            {unknown > 0 ? (
              <div
                className="pw-health-segment"
                style={{ width: `${(unknown / total) * 100}%`, background: 'var(--pw-lavender)' }}
                title={`Unknown: ${unknown} (${unknownPct}%)`}
              />
            ) : null}
            {paused > 0 ? (
              <div
                className="pw-health-segment"
                style={{
                  width: `${(paused / total) * 100}%`,
                  background: 'rgba(255, 255, 255, 0.22)',
                }}
                title={`Paused: ${paused} (${pausedPct}%)`}
              />
            ) : null}
          </div>

          <div className="pw-health-legend">
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-green)' }} />
              Operational: <strong style={{ color: '#fff' }}>{operational}</strong> ({opPct}%)
            </span>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-amber)' }} />
              Warning (1–2 fails): <strong style={{ color: '#fff' }}>{warning}</strong> ({warnPct}%)
            </span>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-red)' }} />
              Down: <strong style={{ color: '#fff' }}>{down}</strong> ({downPct}%)
            </span>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-lavender)' }} />
              Unknown: <strong style={{ color: '#fff' }}>{unknown}</strong> ({unknownPct}%)
            </span>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'rgba(255,255,255,0.28)' }} />
              Paused: <strong style={{ color: '#fff' }}>{paused}</strong> ({pausedPct}%)
            </span>
          </div>
        </>
      )}
    </GlassCard>
  );
}
