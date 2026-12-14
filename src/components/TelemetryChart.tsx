import { useMemo, useState } from 'react';
import type { AnomalyEvent, TimelinePoint } from '../types/telemetry';
import { formatClock, formatPercent, formatRate } from '../lib/format';

interface TelemetryChartProps {
  points: TimelinePoint[];
  anomalies?: AnomalyEvent[];
  title: string;
  subtitle?: string;
  onSelectAnomaly?: (anomaly: AnomalyEvent) => void;
}

const CHART_W = 860;
const CHART_H = 264;
const PAD_L = 44;
const PAD_R = 16;
const PAD_T = 16;
const PAD_B = 28;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;

function buildSmoothPath(coords: Array<[number, number]>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) {
    const first = coords[0]!;
    return `M ${first[0].toFixed(1)} ${first[1].toFixed(1)}`;
  }
  const parts: string[] = [`M ${coords[0]![0].toFixed(1)} ${coords[0]![1].toFixed(1)}`];
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1]!;
    const curr = coords[i]!;
    const midX = (prev[0] + curr[0]) / 2;
    parts.push(
      `C ${midX.toFixed(1)} ${prev[1].toFixed(1)}, ${midX.toFixed(1)} ${curr[1].toFixed(1)}, ${curr[0].toFixed(1)} ${curr[1].toFixed(1)}`,
    );
  }
  return parts.join(' ');
}

export function TelemetryChart({
  points,
  anomalies = [],
  title,
  subtitle,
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
        cpuPath: '',
        cpuArea: '',
        memPath: '',
        diskPath: '',
        netPath: '',
        maxDiskBps: 1024 * 1024,
        maxNetBps: 1024 * 1024,
        markers: [] as Array<{ x: number; anomaly: AnomalyEvent }>,
      };
    }

    const maxDiskBps = Math.max(
      25 * 1024 * 1024,
      ...points.map((p) => p.diskBps),
    );
    const maxNetBps = Math.max(
      10 * 1024 * 1024,
      ...points.map((p) => p.netBps),
    );

    const xAt = (idx: number) =>
      points.length === 1
        ? PAD_L + PLOT_W
        : PAD_L + (idx / (points.length - 1)) * PLOT_W;
    const yPct = (pct: number) =>
      PAD_T + PLOT_H - (Math.min(100, Math.max(0, pct)) / 100) * PLOT_H;

    const cpuCoords: Array<[number, number]> = points.map((p, i) => [xAt(i), yPct(p.cpuPct)]);
    const memCoords: Array<[number, number]> = points.map((p, i) => [xAt(i), yPct(p.memoryPct)]);
    const diskCoords: Array<[number, number]> = points.map((p, i) => [
      xAt(i),
      yPct((p.diskBps / maxDiskBps) * 100),
    ]);
    const netCoords: Array<[number, number]> = points.map((p, i) => [
      xAt(i),
      yPct((p.netBps / maxNetBps) * 100),
    ]);

    const cpuPath = buildSmoothPath(cpuCoords);
    const firstX = cpuCoords[0]![0].toFixed(1);
    const lastX = cpuCoords[cpuCoords.length - 1]![0].toFixed(1);
    const baseY = (PAD_T + PLOT_H).toFixed(1);
    const cpuArea = `${cpuPath} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;

    const minTs = points[0]!.timestampMs;
    const maxTs = points[points.length - 1]!.timestampMs;
    const span = Math.max(1, maxTs - minTs);

    const markers = anomalies
      .filter((a) => a.timestampMs >= minTs && a.timestampMs <= maxTs)
      .slice(0, 12)
      .map((anomaly) => ({
        x: PAD_L + ((anomaly.timestampMs - minTs) / span) * PLOT_W,
        anomaly,
      }));

    return {
      cpuPath,
      cpuArea,
      memPath: buildSmoothPath(memCoords),
      diskPath: buildSmoothPath(diskCoords),
      netPath: buildSmoothPath(netCoords),
      maxDiskBps,
      maxNetBps,
      markers,
    };
  }, [points, anomalies]);

  const activePoint =
    hoverIdx !== null && points[hoverIdx]
      ? points[hoverIdx]!
      : points[points.length - 1] ?? null;

  const hoverX =
    hoverIdx !== null && points.length > 1
      ? PAD_L + (hoverIdx / (points.length - 1)) * PLOT_W
      : null;

  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * CHART_W - PAD_L;
    const ratio = Math.min(1, Math.max(0, relX / PLOT_W));
    const idx = Math.round(ratio * (points.length - 1));
    setHoverIdx(idx);
  };

  const yTicks = [0, 25, 50, 75, 100];
  const xTickIndices =
    points.length > 4
      ? [0, Math.floor(points.length * 0.25), Math.floor(points.length * 0.5), Math.floor(points.length * 0.75), points.length - 1]
      : points.map((_, i) => i);

  return (
    <section className="card" aria-label={title}>
      <div className="card-header">
        <div>
          <h2 className="card-title">{title}</h2>
          {subtitle && <p className="card-subtitle">{subtitle}</p>}
        </div>
        <div className="chart-toolbar">
          <button
            type="button"
            className="legend-toggle"
            aria-pressed={showCpu}
            onClick={() => setShowCpu((v) => !v)}
          >
            <span className="legend-swatch swatch-cpu" />
            <span>CPU</span>
          </button>
          <button
            type="button"
            className="legend-toggle"
            aria-pressed={showMem}
            onClick={() => setShowMem((v) => !v)}
          >
            <span className="legend-swatch swatch-mem" />
            <span>Memory</span>
          </button>
          <button
            type="button"
            className="legend-toggle"
            aria-pressed={showDisk}
            onClick={() => setShowDisk((v) => !v)}
          >
            <span className="legend-swatch swatch-disk" />
            <span>Disk I/O</span>
          </button>
          <button
            type="button"
            className="legend-toggle"
            aria-pressed={showNet}
            onClick={() => setShowNet((v) => !v)}
          >
            <span className="legend-swatch swatch-net" />
            <span>Network</span>
          </button>
        </div>
      </div>

      <div className="chart-frame">
        <svg
          className="chart-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          preserveAspectRatio="none"
          onMouseMove={handlePointerMove}
          onMouseLeave={() => setHoverIdx(null)}
          role="img"
          aria-label="System performance telemetry chart"
        >
          {/* Calibrated horizontal gridlines & graduation ticks */}
          {yTicks.map((tick) => {
            const y = PAD_T + PLOT_H - (tick / 100) * PLOT_H;
            return (
              <g key={tick}>
                <line
                  x1={PAD_L}
                  x2={CHART_W - PAD_R}
                  y1={y}
                  y2={y}
                  stroke="var(--hairline)"
                  strokeWidth={1}
                />
                <line
                  x1={PAD_L - 5}
                  x2={PAD_L}
                  y1={y}
                  y2={y}
                  stroke="var(--hairline-strong)"
                  strokeWidth={1}
                />
                <text
                  x={PAD_L - 9}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--ink-muted)"
                  fontFamily="var(--font-mono)"
                  fontSize="11"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {/* Time axis ticks */}
          {xTickIndices.map((idx, i) => {
            const pt = points[idx];
            if (!pt) return null;
            const x =
              points.length === 1
                ? PAD_L + PLOT_W
                : PAD_L + (idx / (points.length - 1)) * PLOT_W;
            return (
              <g key={`${idx}-${i}`}>
                <line
                  x1={x}
                  x2={x}
                  y1={PAD_T + PLOT_H}
                  y2={PAD_T + PLOT_H + 4}
                  stroke="var(--hairline-strong)"
                  strokeWidth={1}
                />
                <text
                  x={x}
                  y={CHART_H - 6}
                  textAnchor={i === 0 ? 'start' : i === xTickIndices.length - 1 ? 'end' : 'middle'}
                  fill="var(--ink-muted)"
                  fontFamily="var(--font-mono)"
                  fontSize="11"
                >
                  {formatClock(pt.timestampMs)}
                </text>
              </g>
            );
          })}

          {/* Secondary series first */}
          {showNet && computed.netPath && (
            <path
              d={computed.netPath}
              fill="none"
              stroke="var(--series-net)"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          )}

          {showDisk && computed.diskPath && (
            <path
              d={computed.diskPath}
              fill="none"
              stroke="var(--series-disk)"
              strokeWidth={1.5}
            />
          )}

          {showMem && computed.memPath && (
            <path
              d={computed.memPath}
              fill="none"
              stroke="var(--series-mem)"
              strokeWidth={1.75}
            />
          )}

          {/* Lead trace: CPU in Borosilicate Teal */}
          {showCpu && computed.cpuArea && (
            <path d={computed.cpuArea} fill="var(--accent)" fillOpacity={0.08} />
          )}
          {showCpu && computed.cpuPath && (
            <path
              d={computed.cpuPath}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeLinejoin="round"
            />
          )}

          {/* Anomaly datum markers */}
          {computed.markers.map(({ x, anomaly }) => (
            <g
              key={anomaly.id}
              onClick={() => onSelectAnomaly?.(anomaly)}
              className="anomaly-marker"
            >
              <line
                x1={x}
                x2={x}
                y1={PAD_T}
                y2={PAD_T + PLOT_H}
                stroke={anomaly.severity === 'critical' ? 'var(--sig-crit)' : 'var(--sig-warn)'}
                strokeWidth={1}
                strokeDasharray="2 3"
                strokeOpacity={0.6}
              />
              <circle
                cx={x}
                cy={PAD_T + 5}
                r={3.5}
                fill={anomaly.severity === 'critical' ? 'var(--sig-crit)' : 'var(--sig-warn)'}
              />
            </g>
          ))}

          {/* Interactive crosshair scrubber */}
          {hoverX !== null && activePoint && (
            <g>
              <line
                x1={hoverX}
                x2={hoverX}
                y1={PAD_T}
                y2={PAD_T + PLOT_H}
                stroke="var(--ink-secondary)"
                strokeWidth={1}
              />
              {showCpu && (
                <circle
                  cx={hoverX}
                  cy={PAD_T + PLOT_H - (Math.min(100, activePoint.cpuPct) / 100) * PLOT_H}
                  r={4}
                  fill="var(--accent)"
                  stroke="var(--surface-card)"
                  strokeWidth={2}
                />
              )}
              {showMem && (
                <circle
                  cx={hoverX}
                  cy={PAD_T + PLOT_H - (Math.min(100, activePoint.memoryPct) / 100) * PLOT_H}
                  r={3.5}
                  fill="var(--series-mem)"
                  stroke="var(--surface-card)"
                  strokeWidth={2}
                />
              )}
            </g>
          )}
        </svg>
      </div>

      {activePoint && (
        <div className="chart-readout">
          <div className="readout-group mono">
            <span>{formatClock(activePoint.timestampMs)}</span>
            <span>CPU {formatPercent(activePoint.cpuPct)}</span>
            <span>Memory {formatPercent(activePoint.memoryPct)}</span>
            <span>Disk {formatRate(activePoint.diskBps)}</span>
            <span>Net {formatRate(activePoint.netBps)}</span>
          </div>
          <div className="mono readout-top">
            Top: {activePoint.topAppName} ({formatPercent(activePoint.topAppCpuPct)})
          </div>
        </div>
      )}
    </section>
  );
}
