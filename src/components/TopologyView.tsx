import { useMemo, useState } from 'react';
import type { IpcChannel, ProcessEntry, SystemSnapshot } from '../types/telemetry';
import { formatBytes, formatChannelType, formatPercent } from '../lib/format';

interface TopologyViewProps {
  snapshot: SystemSnapshot;
  onInspectPid: (pid: number) => void;
}

interface GraphNode {
  process: ProcessEntry;
  x: number;
  y: number;
  tier: number;
  radius: number;
}

function formatGraphLabel(name: string): string {
  // Keep role suffixes like "(Renderer)", "(GPU)", "(Network)" readable
  const compact = name.replace(/^Google Chrome Helper\s*/, 'Chrome ');
  if (compact.length <= 24) return compact;
  return `${compact.slice(0, 23)}…`;
}

export function TopologyView({ snapshot, onInspectPid }: TopologyViewProps) {
  const [filterIpcOnly, setFilterIpcOnly] = useState(false);
  const [hoveredPid, setHoveredPid] = useState<number | null>(null);
  const [selectedPid, setSelectedPid] = useState<number | null>(null);

  const layout = useMemo(() => {
    const ipcPidSet = new Set<number>();
    for (const ch of snapshot.ipcChannels) {
      ipcPidSet.add(ch.sourcePid);
      ipcPidSet.add(ch.targetPid);
    }

    // Select up to 28 most significant processes (by IPC involvement, CPU, and memory)
    const candidates = snapshot.processes.filter((p) =>
      filterIpcOnly ? ipcPidSet.has(p.pid) : true,
    );

    const ranked = [...candidates]
      .sort((a, b) => {
        const aScore = (ipcPidSet.has(a.pid) ? 40 : 0) + a.cpuPct * 2 + a.memoryBytes / (256 * 1024 * 1024);
        const bScore = (ipcPidSet.has(b.pid) ? 40 : 0) + b.cpuPct * 2 + b.memoryBytes / (256 * 1024 * 1024);
        return bScore - aScore;
      })
      .slice(0, 26);

    const included = new Map<number, ProcessEntry>();
    for (const p of ranked) included.set(p.pid, p);

    // Ensure direct parents of selected nodes are included so parent-child edges render cleanly
    for (const p of ranked) {
      if (p.ppid && !included.has(p.ppid)) {
        const parent = snapshot.processes.find((x) => x.pid === p.ppid);
        if (parent && included.size < 30) {
          included.set(parent.pid, parent);
        }
      }
    }

    const allNodes = Array.from(included.values());

    // Compute tree depth tier (0 = root/launchd, 1 = primary app/service, 2 = helper/worker, 3 = sub-worker)
    const depthOf = (p: ProcessEntry, guard = 0): number => {
      if (guard > 4 || p.ppid === null || !included.has(p.ppid) || p.ppid === p.pid) {
        return 0;
      }
      return 1 + depthOf(included.get(p.ppid)!, guard + 1);
    };

    const tiers = new Map<number, ProcessEntry[]>();
    for (const p of allNodes) {
      const tier = Math.min(3, depthOf(p));
      const list = tiers.get(tier) ?? [];
      list.push(p);
      tiers.set(tier, list);
    }

    const W = 1120;
    const H = 520;
    const tierKeys = Array.from(tiers.keys()).sort((a, b) => a - b);
    const colCount = Math.max(1, tierKeys.length);
    const xPadLeft = 72;
    const xPadRight = 196;
    const colGap = colCount > 1 ? (W - xPadLeft - xPadRight) / (colCount - 1) : 0;

    const positioned = new Map<number, GraphNode>();
    tierKeys.forEach((tier, colIdx) => {
      const list = (tiers.get(tier) ?? []).sort((a, b) => {
        const pa = a.ppid ?? 0;
        const pb = b.ppid ?? 0;
        if (pa !== pb) return pa - pb;
        return b.cpuPct - a.cpuPct;
      });
      const yPad = 52;
      const stepY = list.length > 1 ? (H - yPad * 2) / (list.length - 1) : 0;
      list.forEach((proc, rowIdx) => {
        const x = colCount === 1 ? W / 2 : xPadLeft + colIdx * colGap;
        const y = list.length === 1 ? H / 2 : yPad + rowIdx * stepY;
        const radius = Math.min(18, Math.max(7, 7 + Math.sqrt(proc.cpuPct) * 0.9));
        positioned.set(proc.pid, { process: proc, x, y, tier, radius });
      });
    });

    const parentEdges: Array<{ from: GraphNode; to: GraphNode }> = [];
    for (const node of positioned.values()) {
      const ppid = node.process.ppid;
      if (ppid !== null && positioned.has(ppid) && ppid !== node.process.pid) {
        parentEdges.push({ from: positioned.get(ppid)!, to: node });
      }
    }

    const ipcEdges: Array<{ from: GraphNode; to: GraphNode; channel: IpcChannel }> = [];
    for (const ch of snapshot.ipcChannels) {
      const from = positioned.get(ch.sourcePid);
      const to = positioned.get(ch.targetPid);
      if (from && to) {
        ipcEdges.push({ from, to, channel: ch });
      }
    }

    return {
      nodes: Array.from(positioned.values()),
      parentEdges,
      ipcEdges,
      byPid: positioned,
    };
  }, [snapshot.processes, snapshot.ipcChannels, filterIpcOnly]);

  const activePid = hoveredPid ?? selectedPid;
  const activeNode = activePid !== null ? layout.byPid.get(activePid) ?? null : null;

  const connectedSet = useMemo(() => {
    const set = new Set<number>();
    if (activePid === null) return set;
    set.add(activePid);
    for (const e of layout.parentEdges) {
      if (e.from.process.pid === activePid) set.add(e.to.process.pid);
      if (e.to.process.pid === activePid) set.add(e.from.process.pid);
    }
    for (const e of layout.ipcEdges) {
      if (e.from.process.pid === activePid) set.add(e.to.process.pid);
      if (e.to.process.pid === activePid) set.add(e.from.process.pid);
    }
    return set;
  }, [activePid, layout]);

  return (
    <section className="card" aria-label="Process relationship topology">
      <div className="card-header">
        <div>
          <h2 className="card-title">Process relationships and IPC topology</h2>
          <p className="card-subtitle">
            Solid links show parent-child lineage; dashed teal arcs show live sockets and pipes
          </p>
        </div>

        <div className="filter-group">
          <div className="segmented" role="group" aria-label="Graph scope">
            <button
              type="button"
              className="seg-btn"
              aria-pressed={!filterIpcOnly}
              onClick={() => setFilterIpcOnly(false)}
            >
              Active tree
            </button>
            <button
              type="button"
              className="seg-btn"
              aria-pressed={filterIpcOnly}
              onClick={() => setFilterIpcOnly(true)}
            >
              IPC peers only
            </button>
          </div>
          {activeNode && (
            <button
              type="button"
              className="btn"
              onClick={() => onInspectPid(activeNode.process.pid)}
            >
              Inspect {activeNode.process.name}
            </button>
          )}
        </div>
      </div>

      <div className="topology-frame">
        <svg
          className="topology-svg"
          viewBox="0 0 1120 520"
          role="img"
          aria-label="Interactive process hierarchy and IPC communication graph"
        >
          {/* Tier reference lines */}
          {[72, 356, 640, 924].map((x, idx) => (
            <g key={x}>
              <line
                x1={x}
                x2={x}
                y1={24}
                y2={496}
                stroke="var(--hairline)"
                strokeWidth={1}
                strokeDasharray="2 6"
              />
              <text
                x={x}
                y={18}
                textAnchor="middle"
                fill="var(--ink-muted)"
                fontFamily="var(--font-mono)"
                fontSize="11"
              >
                {['Root', 'Services & apps', 'Helpers & workers', 'Sub-processes'][idx]}
              </text>
            </g>
          ))}

          {/* Parent -> Child solid bezier links */}
          {layout.parentEdges.map(({ from, to }) => {
            const dim =
              activePid !== null &&
              from.process.pid !== activePid &&
              to.process.pid !== activePid;
            const midX = (from.x + to.x) / 2;
            const d = `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
            return (
              <path
                key={`p-${from.process.pid}-${to.process.pid}`}
                d={d}
                fill="none"
                stroke="var(--hairline-strong)"
                strokeWidth={dim ? 1 : 1.5}
                strokeOpacity={dim ? 0.25 : 0.9}
              />
            );
          })}

          {/* Live IPC dashed Borosilicate Teal arcs */}
          {layout.ipcEdges.map(({ from, to, channel }) => {
            const isHighlighted =
              activePid !== null &&
              (from.process.pid === activePid || to.process.pid === activePid);
            const dim = activePid !== null && !isHighlighted;
            const cx = (from.x + to.x) / 2;
            const cy = Math.min(from.y, to.y) - 34;
            const d = `M ${from.x} ${from.y} Q ${cx} ${cy} ${to.x} ${to.y}`;
            return (
              <path
                key={channel.id}
                d={d}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={isHighlighted ? 2.2 : 1.4}
                strokeDasharray="5 4"
                strokeOpacity={dim ? 0.15 : 0.85}
              />
            );
          })}

          {/* Process Nodes */}
          {layout.nodes.map((node) => {
            const p = node.process;
            const isSelected = activePid === p.pid;
            const dim = activePid !== null && !connectedSet.has(p.pid);
            const fill =
              p.anomalyScore >= 45
                ? 'var(--sig-crit)'
                : p.cpuPct >= 25
                  ? 'var(--accent)'
                  : 'var(--surface-raised)';
            const stroke = isSelected
              ? 'var(--ink-primary)'
              : p.anomalyScore >= 45
                ? 'var(--sig-crit)'
                : p.cpuPct >= 25
                  ? 'var(--accent)'
                  : 'var(--ink-muted)';
            const label = formatGraphLabel(p.name);
            const meta = `${formatPercent(p.cpuPct)} / ${formatBytes(p.memoryBytes)}`;
            const boxW = Math.max(label.length * 6.8, meta.length * 6.2) + 12;

            return (
              <g
                key={p.pid}
                transform={`translate(${node.x}, ${node.y})`}
                opacity={dim ? 0.42 : 1}
                onMouseEnter={() => setHoveredPid(p.pid)}
                onMouseLeave={() => setHoveredPid(null)}
                onClick={() => setSelectedPid(p.pid)}
                onDoubleClick={() => onInspectPid(p.pid)}
                className="graph-node"
              >
                <circle
                  r={node.radius}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isSelected ? 2.5 : 1.5}
                />
                <rect
                  x={node.radius + 4}
                  y={-11}
                  width={boxW}
                  height={31}
                  rx={4}
                  fill="var(--surface-rail)"
                  fillOpacity={0.88}
                />
                <text
                  x={node.radius + 9}
                  y={3}
                  fill="var(--ink-primary)"
                  fontFamily="var(--font-sans)"
                  fontSize="12"
                  fontWeight={isSelected ? 500 : 400}
                >
                  {label}
                </text>
                <text
                  x={node.radius + 9}
                  y={16}
                  fill="var(--ink-muted)"
                  fontFamily="var(--font-mono)"
                  fontSize="10"
                >
                  {meta}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="chart-readout">
        {activeNode ? (
          <div className="readout-group mono">
            <span>
              {activeNode.process.name} (PID {activeNode.process.pid})
            </span>
            <span>CPU {formatPercent(activeNode.process.cpuPct)}</span>
            <span>RAM {formatBytes(activeNode.process.memoryBytes)}</span>
            <span>
              {layout.ipcEdges
                .filter(
                  (e) =>
                    e.from.process.pid === activeNode.process.pid ||
                    e.to.process.pid === activeNode.process.pid,
                )
                .map((e) => formatChannelType(e.channel.channelType))
                .slice(0, 2)
                .join(', ') || 'Parent-child tree only'}
            </span>
          </div>
        ) : (
          <span>Hover a node to trace its parent, children, and IPC peers. Double-click to inspect</span>
        )}
        <span className="mono">
          {layout.nodes.length} nodes, {layout.parentEdges.length} tree links, {layout.ipcEdges.length} IPC arcs
        </span>
      </div>
    </section>
  );
}
