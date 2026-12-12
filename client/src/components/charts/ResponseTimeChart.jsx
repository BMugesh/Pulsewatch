import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatUtcOrLocalTimestamp } from '../../utils/dates.js';
import { formatResponseTime } from '../../utils/duration.js';
import { GlassCard } from '../ui/GlassCard.jsx';

export function ResponseTimeChart({
  logs,
  title = 'API Response Time Analytics',
  latencyWarningMs = 1500,
  style = undefined,
}) {
  const [showTable, setShowTable] = useState(false);

  const { chartData, avgMs, minMs, maxMs } = useMemo(() => {
    if (!Array.isArray(logs) || logs.length === 0) {
      return { chartData: [], avgMs: null, minMs: null, maxMs: null };
    }

    // Input logs/activity arrive newest-first; chart displays chronological left-to-right
    const ordered = [...logs].reverse();
    let sum = 0;
    let min = Infinity;
    let max = 0;

    const points = ordered.map((entry) => {
      const rt = Number(entry.responseTime ?? 0);
      sum += rt;
      if (rt < min) min = rt;
      if (rt > max) max = rt;

      return {
        id: entry.id || entry.pingLogId,
        monitorName: entry.monitorName || null,
        checkedAt: entry.checkedAt,
        timeLabel: new Date(entry.checkedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        responseTime: rt,
        status: entry.status,
        errorType: entry.errorType,
        statusCode: entry.statusCode,
      };
    });

    return {
      chartData: points,
      avgMs: Math.round(sum / points.length),
      minMs: min === Infinity ? null : min,
      maxMs: max,
    };
  }, [logs]);

  return (
    <GlassCard
      title={title}
      subtitle={
        chartData.length > 0
          ? `Avg: ${formatResponseTime(avgMs)} · Min: ${formatResponseTime(minMs)} · Max: ${formatResponseTime(maxMs)} (${chartData.length} checks)`
          : 'No recorded checks in selected sample'
      }
      headerAction={
        chartData.length > 0 ? (
          <button
            type="button"
            className="pw-btn pw-btn-sm"
            onClick={() => setShowTable((v) => !v)}
            aria-expanded={showTable}
          >
            {showTable ? 'Hide table' : 'View as table'}
          </button>
        ) : null
      }
      style={style}
    >
      {chartData.length === 0 ? (
        <p className="pw-help" style={{ margin: '14px 0' }}>
          Not enough recorded checks to chart.
        </p>
      ) : (
        <>
          <div
            style={{ width: '100%', height: 245 }}
            role="img"
            aria-label={`Response time chart across ${chartData.length} checks`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" />
                <XAxis
                  dataKey="timeLabel"
                  tick={{ fontSize: 11, fill: 'rgba(255,255,255,0.5)' }}
                  axisLine={{ stroke: 'rgba(255,255,255,0.12)' }}
                  tickLine={false}
                  minTickGap={26}
                />
                <YAxis
                  domain={[0, 'auto']}
                  tick={{ fontSize: 11, fill: 'rgba(255,255,255,0.5)' }}
                  axisLine={{ stroke: 'rgba(255,255,255,0.12)' }}
                  tickLine={false}
                  tickFormatter={(v) => `${v}ms`}
                  width={58}
                />
                <Tooltip
                  contentStyle={{
                    background: '#17171B',
                    border: '1px solid rgba(255,255,255,0.16)',
                    borderRadius: 8,
                    color: '#DCDCE0',
                    fontSize: 12,
                  }}
                  formatter={(value, _name, props) => {
                    const p = props?.payload;
                    const label = p?.monitorName ? `${p.monitorName} — ` : '';
                    const suffix =
                      p?.status === 'failure' ? ` (${p.errorType || 'failure'})` : ' (success)';
                    return [`${label}${value} ms${suffix}`, 'Latency'];
                  }}
                  labelFormatter={(_label, payload) => {
                    const iso = payload?.[0]?.payload?.checkedAt;
                    return iso ? formatUtcOrLocalTimestamp(iso) : '';
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="responseTime"
                  stroke="#B9ABFF"
                  strokeWidth={2}
                  isAnimationActive={false}
                  dot={(dotProps) => {
                    const { cx, cy, payload } = dotProps;
                    if (cx === undefined || cy === undefined) return null;
                    const isFail = payload?.status === 'failure';
                    const isSlow = !isFail && payload?.responseTime >= latencyWarningMs;
                    const fill = isFail ? '#E5484D' : isSlow ? '#E5A93D' : '#36D67E';
                    return (
                      <circle
                        key={payload.id}
                        cx={cx}
                        cy={cy}
                        r={isFail ? 4.2 : isSlow ? 3.5 : 2.3}
                        fill={fill}
                        stroke="#050507"
                        strokeWidth={1}
                      />
                    );
                  }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="pw-health-legend" style={{ marginTop: 8 }}>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-green)' }} />
              Healthy check
            </span>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-amber)' }} />
              Slow (≥{latencyWarningMs} ms)
            </span>
            <span className="pw-legend-item">
              <span className="pw-legend-dot" style={{ background: 'var(--pw-red)' }} />
              Failed / Timeout
            </span>
          </div>

          {showTable ? (
            <div className="pw-table-wrap" style={{ marginTop: 12 }}>
              <table className="pw-table">
                <thead>
                  <tr>
                    <th scope="col">Checked At</th>
                    {chartData.some((c) => c.monitorName) ? <th scope="col">Endpoint</th> : null}
                    <th scope="col">Outcome</th>
                    <th scope="col">Status Code</th>
                    <th scope="col">Response Time</th>
                  </tr>
                </thead>
                <tbody>
                  {chartData.map((pt) => (
                    <tr key={pt.id}>
                      <td>{formatUtcOrLocalTimestamp(pt.checkedAt)}</td>
                      {chartData.some((c) => c.monitorName) ? (
                        <td>{pt.monitorName || '—'}</td>
                      ) : null}
                      <td>{pt.status === 'success' ? 'Success' : pt.errorType || 'Failure'}</td>
                      <td>{pt.statusCode ?? '—'}</td>
                      <td>{formatResponseTime(pt.responseTime)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </GlassCard>
  );
}
