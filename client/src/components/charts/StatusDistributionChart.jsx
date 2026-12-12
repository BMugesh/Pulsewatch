import React, { useMemo } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { GlassCard } from '../ui/GlassCard.jsx';

export function StatusDistributionChart({ monitors = [] }) {
  const { slices, total } = useMemo(() => {
    let operational = 0;
    let warning = 0;
    let down = 0;
    let other = 0;

    for (const m of monitors) {
      if (!m.isActive || m.currentStatus === 'unknown') {
        other += 1;
      } else if (m.currentStatus === 'down') {
        down += 1;
      } else if (m.consecutiveFailures > 0) {
        warning += 1;
      } else {
        operational += 1;
      }
    }

    const raw = [
      { name: 'Operational', value: operational, color: '#36D67E' },
      { name: 'Warning (1–2 fails)', value: warning, color: '#E5A93D' },
      { name: 'Down', value: down, color: '#E5484D' },
      { name: 'Unknown / Paused', value: other, color: '#B9ABFF' },
    ].filter((s) => s.value > 0);

    return { slices: raw, total: monitors.length };
  }, [monitors]);

  return (
    <GlassCard
      title="Endpoint Status Distribution"
      subtitle={total > 0 ? `${total} registered endpoints` : 'No registered endpoints'}
      style={{ marginBottom: 0, display: 'flex', flexDirection: 'column' }}
    >
      {total === 0 ? (
        <p className="pw-help" style={{ margin: '12px 0' }}>
          Add endpoints to inspect status distribution.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, flex: 1 }}>
          <div style={{ width: '100%', height: 190 }} role="img" aria-label="Endpoint status distribution chart">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={78}
                  paddingAngle={2}
                  stroke="rgba(5,5,7,0.8)"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {slices.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    background: '#17171B',
                    border: '1px solid rgba(255,255,255,0.16)',
                    borderRadius: 8,
                    color: '#DCDCE0',
                    fontSize: 12,
                  }}
                  formatter={(value, name) => [`${value} (${Math.round((value / total) * 100)}%)`, name]}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div style={{ display: 'grid', gap: 6 }}>
            {slices.map((s) => (
              <div
                key={s.name}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12.5,
                }}
              >
                <span className="pw-legend-item">
                  <span className="pw-legend-dot" style={{ background: s.color }} />
                  {s.name}
                </span>
                <span>
                  <strong style={{ color: '#fff' }}>{s.value}</strong>{' '}
                  <span className="pw-help">({Math.round((s.value / total) * 100)}%)</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}
