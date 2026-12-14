import { useMemo, useState } from 'react';
import type { AnomalyEvent, TimelinePoint } from '../types/telemetry';
import { formatClock, formatPercent, formatRate } from '../lib/format';

interface TelemetryChartProps {
  points: TimelinePoint[];
  anomalies?: AnomalyEvent[];
  title: string;
  onSelectAnomaly?: (anomaly: AnomalyEvent) => void;
}

const W = 900;
const H = 200;
const PAD_L = 10;
const PAD_R = 42;
const PAD_T = 12;
const PAD_B = 22;
const PW = W - PAD_L - PAD_R;
const PH = H - PAD_T - PAD_B;

function buildPolyline(coords: Array<[number, number]>): string {
  return coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

export function TelemetryChart({
  points,
  anomalies = [],
  title,
  onSelectAnomaly,
}: TelemetryChartProps) {
  const [showCpu, setShowCpu] = useState(true);
  const [showMem, setShowMem] = useState(true);
  const [showDisk, setShowDisk] = useState(false);
  const [showNet, setShowNet] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const computed = useMemo(() => {
    if (points.length === 0) {
      return {
        cpuLine: '',
        memLine: '',
        diskLine: '',
        netLine: '',
        markers: [] as Array<{ x: number; anomaly: AnomalyEvent }>,
      };
    }

    const maxDisk = Math.max(25 * 1024 * 1024, ...points.map((p) => p.diskBps));
    const maxNet = Math.max(10 * 1024 * 1024, ...points.map((p) => p.netBps));
    const xAt = (i: number) =>
      points.length === 1 ? PAD_L + PW : PAD_L + (i / (points.length - 1)) * PW;
    const yAt = (pct: number) =>
      PAD_T + PH - (Math.min(100, Math.max(0, pct)) / 100) * PH;

    const cpuLine = buildPolyline(points.map((p, i) => [xAt(i), yAt(p.cpuPct)]));
    const memLine = buildPolyline(points.map((p, i) => [xAt(i), yAt(p.memoryPct)]));
    const diskLine = buildPolyline(
      points.map((p, i) => [xAt(i), yAt((p.diskBps / maxDisk) * 100)]),
    );
    const netLine = buildPolyline(
      points.map((p, i) => [xAt(i), yAt((p.netBps / maxNet) * 100)]),
    );

    const minTs = points[0]!.timestampMs;
    const maxTs = points[points.length - 1]!.timestampMs;
    const span = Math.max(1, maxTs - minTs);

    const markers = anomalies
      .filter((a) => a.timestampMs >= minTs && a.timestampMs <= maxTs)
      .slice(0, 12)
      .map((anomaly) => ({
        x: PAD_L + ((anomaly.timestampMs - minTs) / span) * PW,
        anomaly,
      }));

    return { cpuLine, memLine, diskLine, netLine, markers };
  }, [points, anomalies]);

  const active =
    hoverIdx !== null && points[hoverIdx]
      ? points[hoverIdx]!
      : points[points.length - 1] ?? null;

  const hoverX =
    hoverIdx !== null && points.length > 1
      ? PAD_L + (hoverIdx / (points.length - 1)) * PW
      : null;

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = ((e.clientX - rect.left) / rect.width) * W - PAD_L;
    const ratio = Math.min(1, Math.max(0, rel / PW));
    setHoverIdx(Math.round(ratio * (points.length - 1)));
  };

  const yTicks = [0, 25, 50, 75, 100];
  const xIndices =
    points.length > 4
      ? [
          0,
          Math.floor(points.length * 0.25),
          Math.floor(points.length * 0.5),
          Math.floor(points.length * 0.75),
          points.length - 1,
        ]
      : points.map((_, i) => i);

  return (
    <>
      <div className="pane-bar">
        <div className="pane-bar-group">
          <span className="pane-bar-title">{title}</span>
          <span className="pane-bar-meta">{points.length} samples</span>
        </div>

        <div className="trace-toggles" role="group" aria-label="Visible traces">
          <button
            type="button"
            className="trace-btn"
            aria-pressed={showCpu}
            onClick={() => setShowCpu((v) => !v)}
          >
            <span className="swatch swatch-cpu" />
            <span>CPU</span>
          </button>
          <button
            type="button"
            className="trace-btn"
            aria-pressed={showMem}
            onClick={() => setShowMem((v) => !v)}
          >
            <span className="swatch swatch-mem" />
            <span>Memory</span>
          </button>
          <button
            type="button"
            className="trace-btn"
            aria-pressed={showDisk}
            onClick={() => setShowDisk((v) => !v)}
          >
            <span className="swatch swatch-disk" />
            <span>Disk</span>
          </button>
          <button
            type="button"
            className="trace-btn"
            aria-pressed={showNet}
            onClick={() => setShowNet((v) => !v)}
          >
            <span className="swatch swatch-net" />
            <span>Net</span>
          </button>
        </div>
      </div>

      <div className="chart-canvas-wrap">
        <svg
          className="chart-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverIdx(null)}
          role="img"
          aria-label="System performance oscilloscope trace"
        >
          {/* Horizontal calibrated grid + right-aligned instrument axis */}
          {yTicks.map((tick) => {
            const y = PAD_T + PH - (tick / 100) * PH;
            return (
              <g key={tick}>
                <line
                  x1={PAD_L}
                  x2={PAD_L + PW}
                  y1={y}
                  y2={y}
                  stroke="var(--rule)"
                  strokeWidth={1}
                />
                <text
                  x={PAD_L + PW + 6}
                  y={y + 3.5}
                  textAnchor="start"
                  fill="var(--ink-3)"
                  fontFamily="var(--font-mono)"
                  fontSize="10"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {/* Vertical time gridlines */}
          {xIndices.map((idx, i) => {
            const pt = points[idx];
            if (!pt) return null;
            const x =
              points.length === 1 ? PAD_L + PW : PAD_L + (idx / (points.length - 1)) * PW;
            return (
              <g key={`${idx}-${i}`}>
                <line
                  x1={x}
                  x2={x}
                  y1={PAD_T}
                  y2={PAD_T + PH}
                  stroke="var(--rule)"
                  strokeWidth={1}
                  strokeDasharray="2 4"
                />
                <text
                  x={x}
                  y={H - 5}
                  textAnchor={i === 0 ? 'start' : i === xIndices.length - 1 ? 'end' : 'middle'}
                  fill="var(--ink-3)"
                  fontFamily="var(--font-mono)"
                  fontSize="10"
                >
                  {formatClock(pt.timestampMs)}
                </text>
              </g>
            );
          })}

          {/* Crisp oscilloscope trace polylines (zero glowing fills) */}
          {showNet && computed.netLine && (
            <polyline
              points={computed.netLine}
              fill="none"
              stroke="var(--trace-net)"
              strokeWidth={1.25}
              strokeDasharray="4 3"
            />
          )}
          {showDisk && computed.diskLine && (
            <polyline
              points={computed.diskLine}
              fill="none"
              stroke="var(--trace-disk)"
              strokeWidth={1.35}
            />
          )}
          {showMem && computed.memLine && (
            <polyline
              points={computed.memLine}
              fill="none"
              stroke="var(--trace-mem)"
              strokeWidth={1.5}
            />
          )}
          {showCpu && computed.cpuLine && (
            <polyline
              points={computed.cpuLine}
              fill="none"
              stroke="var(--trace-cpu)"
              strokeWidth={1.75}
              strokeLinejoin="round"
            />
          )}

          {/* Anomaly flags */}
          {computed.markers.map(({ x, anomaly }) => (
            <g
              key={anomaly.id}
              className="anomaly-marker"
              onClick={() => onSelectAnomaly?.(anomaly)}
            >
              <line
                x1={x}
                x2={x}
                y1={PAD_T}
                y2={PAD_T + PH}
                stroke={anomaly.severity === 'critical' ? 'var(--sig-crit)' : 'var(--sig-warn)'}
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              <rect
                x={x - 3}
                y={PAD_T - 2}
                width={6}
                height={6}
                fill={anomaly.severity === 'critical' ? 'var(--sig-crit)' : 'var(--sig-warn)'}
              />
            </g>
          ))}

          {/* Interactive vertical scrub crosshair */}
          {hoverX !== null && active && (
            <g>
              <line
                x1={hoverX}
                x2={hoverX}
                y1={PAD_T}
                y2={PAD_T + PH}
                stroke="var(--ink-2)"
                strokeWidth={1}
              />
              {showCpu && (
                <circle
                  cx={hoverX}
                  cy={PAD_T + PH - (Math.min(100, active.cpuPct) / 100) * PH}
                  r={3.5}
                  fill="var(--trace-cpu)"
                  stroke="var(--bg-pane)"
                  strokeWidth={1.5}
                />
              )}
              {showMem && (
                <circle
                  cx={hoverX}
                  cy={PAD_T + PH - (Math.min(100, active.memoryPct) / 100) * PH}
                  r={3}
                  fill="var(--trace-mem)"
                  stroke="var(--bg-pane)"
                  strokeWidth={1.5}
                />
              )}
            </g>
          )}
        </svg>
      </div>

      {active && (
        <div className="chart-footer-bar">
          <div className="chart-footer-vals">
            <span>{formatClock(active.timestampMs)}</span>
            <span>CPU {formatPercent(active.cpuPct)}</span>
            <span>MEM {formatPercent(active.memoryPct)}</span>
            <span>DISK {formatRate(active.diskBps)}</span>
            <span>NET {formatRate(active.netBps)}</span>
          </div>
          <span>
            Lead: {active.topAppName} ({formatPercent(active.topAppCpuPct)})
          </span>
        </div>
      )}
    </>
  );
}
