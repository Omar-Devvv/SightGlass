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
  radius: number;
}

function formatGraphLabel(name: string): string {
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

    const candidates = snapshot.processes.filter((p) =>
      filterIpcOnly ? ipcPidSet.has(p.pid) : true,
    );

    const ranked = [...candidates]
      .sort((a, b) => {
        const aScore =
          (ipcPidSet.has(a.pid) ? 40 : 0) +
          a.cpuPct * 2 +
          a.memoryBytes / (256 * 1024 * 1024);
        const bScore =
          (ipcPidSet.has(b.pid) ? 40 : 0) +
          b.cpuPct * 2 +
          b.memoryBytes / (256 * 1024 * 1024);
        return bScore - aScore;
      })
      .slice(0, 26);

    const included = new Map<number, ProcessEntry>();
    for (const p of ranked) included.set(p.pid, p);

    for (const p of ranked) {
      if (p.ppid && !included.has(p.ppid)) {
        const parent = snapshot.processes.find((x) => x.pid === p.ppid);
        if (parent && included.size < 30) included.set(parent.pid, parent);
      }
    }

    const allNodes = Array.from(included.values());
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

    const W = 1240;
    const H = 600;
    const tierKeys = Array.from(tiers.keys()).sort((a, b) => a - b);
    const colCount = Math.max(1, tierKeys.length);
    const xPadLeft = 72;
    const xPadRight = 210;
    const colGap = colCount > 1 ? (W - xPadLeft - xPadRight) / (colCount - 1) : 0;

    const positioned = new Map<number, GraphNode>();
    tierKeys.forEach((tier, colIdx) => {
      const list = (tiers.get(tier) ?? []).sort((a, b) => {
        const pa = a.ppid ?? 0;
        const pb = b.ppid ?? 0;
        if (pa !== pb) return pa - pb;
        return b.cpuPct - a.cpuPct;
      });
      const yPad = 60;
      const stepY = list.length > 1 ? (H - yPad * 2) / (list.length - 1) : 0;
      list.forEach((proc, rowIdx) => {
        const x = colCount === 1 ? W / 2 : xPadLeft + colIdx * colGap;
        const y = list.length === 1 ? H / 2 : yPad + rowIdx * stepY;
        const radius = Math.min(14, Math.max(6, 6 + Math.sqrt(proc.cpuPct) * 0.7));
        positioned.set(proc.pid, { process: proc, x, y, radius });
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
      if (from && to) ipcEdges.push({ from, to, channel: ch });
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
    <div className="graph-workspace">
      <div className="sub-toolbar">
        <div className="pane-bar-group">
          <span className="pane-bar-title">Process & IPC schematic</span>
          <span className="pane-bar-meta">
            Solid = parent lineage, dashed teal = live socket/pipe
          </span>
        </div>

        <div className="inline-actions">
          <div className="cadence-strip" role="group" aria-label="Graph scope">
            <button
              type="button"
              className="cadence-btn"
              aria-pressed={!filterIpcOnly}
              onClick={() => setFilterIpcOnly(false)}
            >
              Active tree
            </button>
            <button
              type="button"
              className="cadence-btn"
              aria-pressed={filterIpcOnly}
              onClick={() => setFilterIpcOnly(true)}
            >
              IPC peers only
            </button>
          </div>
          {activeNode && (
            <button
              type="button"
              className="tool-btn"
              onClick={() => onInspectPid(activeNode.process.pid)}
            >
              Inspect {activeNode.process.name}
            </button>
          )}
        </div>
      </div>

      <div className="graph-stage">
        <svg
          className="graph-svg"
          viewBox="0 0 1240 600"
          role="img"
          aria-label="Interactive process hierarchy and IPC schematic"
        >
          <defs>
            <pattern id="sg-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="0.8" fill="var(--rule)" />
            </pattern>
          </defs>
          <rect x="0" y="0" width="1240" height="600" fill="url(#sg-grid)" />

          {[72, 391, 710, 1030].map((x, idx) => (
            <g key={x}>
              <line
                x1={x}
                x2={x}
                y1={28}
                y2={580}
                stroke="var(--rule)"
                strokeWidth={1}
                strokeDasharray="2 5"
              />
              <text
                x={x}
                y={18}
                textAnchor="middle"
                fill="var(--ink-3)"
                fontFamily="var(--font-mono)"
                fontSize="10.5"
              >
                {['Root', 'Services & apps', 'Helpers & workers', 'Sub-processes'][idx]}
              </text>
            </g>
          ))}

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
                stroke="var(--rule-strong)"
                strokeWidth={dim ? 1 : 1.4}
                strokeOpacity={dim ? 0.35 : 0.9}
              />
            );
          })}

          {layout.ipcEdges.map(({ from, to, channel }) => {
            const highlighted =
              activePid !== null &&
              (from.process.pid === activePid || to.process.pid === activePid);
            const dim = activePid !== null && !highlighted;
            const cx = (from.x + to.x) / 2;
            const cy = Math.min(from.y, to.y) - 36;
            const d = `M ${from.x} ${from.y} Q ${cx} ${cy} ${to.x} ${to.y}`;
            return (
              <path
                key={channel.id}
                d={d}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={highlighted ? 2.2 : 1.35}
                strokeDasharray="5 4"
                strokeOpacity={dim ? 0.2 : 0.9}
              />
            );
          })}

          {layout.nodes.map((node) => {
            const p = node.process;
            const isSelected = activePid === p.pid;
            const dim = activePid !== null && !connectedSet.has(p.pid);
            const fill =
              p.anomalyScore >= 45
                ? 'var(--sig-crit)'
                : p.cpuPct >= 25
                  ? 'var(--accent)'
                  : 'var(--bg-pane)';
            const stroke = isSelected
              ? 'var(--ink-1)'
              : p.anomalyScore >= 45
                ? 'var(--sig-crit)'
                : p.cpuPct >= 25
                  ? 'var(--accent)'
                  : 'var(--ink-2)';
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
                  strokeWidth={isSelected ? 2.2 : 1.5}
                />
                <rect
                  x={node.radius + 5}
                  y={-12}
                  width={boxW}
                  height={30}
                  rx={3}
                  fill="var(--bg-pane)"
                  fillOpacity={0.92}
                  stroke={isSelected ? 'var(--rule-strong)' : 'none'}
                />
                <text
                  x={node.radius + 10}
                  y={1}
                  fill="var(--ink-1)"
                  fontFamily="var(--font-sans)"
                  fontSize="12"
                  fontWeight={isSelected ? 600 : 500}
                >
                  {label}
                </text>
                <text
                  x={node.radius + 10}
                  y={14}
                  fill="var(--ink-3)"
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

      <div className="chart-footer-bar">
        {activeNode ? (
          <div className="chart-footer-vals">
            <span>
              {activeNode.process.name} (PID {activeNode.process.pid})
            </span>
            <span>CPU {formatPercent(activeNode.process.cpuPct)}</span>
            <span>MEM {formatBytes(activeNode.process.memoryBytes)}</span>
            <span>
              {layout.ipcEdges
                .filter(
                  (e) =>
                    e.from.process.pid === activeNode.process.pid ||
                    e.to.process.pid === activeNode.process.pid,
                )
                .map((e) => formatChannelType(e.channel.channelType))
                .slice(0, 2)
                .join(', ') || 'Parent-child link'}
            </span>
          </div>
        ) : (
          <span>Hover a node to trace lineage and IPC peers; double-click to inspect</span>
        )}
        <span>
          {layout.nodes.length} nodes, {layout.parentEdges.length} links, {layout.ipcEdges.length}{' '}
          IPC arcs
        </span>
      </div>
    </div>
  );
}
