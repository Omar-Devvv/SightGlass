import type { SystemSnapshot } from '../types/telemetry';
import { formatBytes, formatPercent, formatRate } from '../lib/format';

interface HardwareStripProps {
  snapshot: SystemSnapshot;
}

export function HardwareStrip({ snapshot }: HardwareStripProps) {
  const { cpu, memory, disk, network } = snapshot;
  const cores = cpu.perCorePct.slice(0, 16);
  const coreBarW = 5;
  const coreGap = 3;
  const meterW = Math.max(40, cores.length * (coreBarW + coreGap) - coreGap);
  const swapPct =
    memory.swapTotalBytes > 0
      ? Math.min(100, (memory.swapUsedBytes / memory.swapTotalBytes) * 100)
      : 0;

  return (
    <section className="hw-strip" aria-label="Live hardware telemetry">
      {/* CPU + Per-core vertical micro-meter */}
      <div className="hw-cell">
        <div className="hw-metric">
          <div className="hw-label-line">
            <span>CPU</span>
            <span className="mono">
              load {cpu.loadAvg1m.toFixed(2)} / {cpu.loadAvg5m.toFixed(2)}
            </span>
          </div>
          <div className="hw-value-line">
            <span className="hw-val hw-val-lead">{formatPercent(cpu.totalUsagePct)}</span>
            <span className="hw-sub">{snapshot.host.logicalCores} cores</span>
          </div>
        </div>
        <svg
          className="core-meter"
          width={meterW}
          height={30}
          viewBox={`0 0 ${meterW} 30`}
          aria-label="Per-core CPU utilization"
        >
          {cores.map((pct, i) => {
            const clamped = Math.min(100, Math.max(4, pct));
            const h = Math.max(2, (clamped / 100) * 26);
            const x = i * (coreBarW + coreGap);
            const fill =
              pct >= 85
                ? 'var(--sig-crit)'
                : pct >= 60
                  ? 'var(--sig-warn)'
                  : 'var(--accent)';
            return (
              <g key={i}>
                <rect x={x} y={2} width={coreBarW} height={26} rx={1} fill="var(--bg-well)" />
                <rect x={x} y={28 - h} width={coreBarW} height={h} rx={1} fill={fill} />
              </g>
            );
          })}
        </svg>
      </div>

      {/* Physical Memory + Swap gauge */}
      <div className="hw-cell">
        <div className="hw-metric">
          <div className="hw-label-line">
            <span>Memory</span>
            <span className="mono">swap {formatBytes(memory.swapUsedBytes)}</span>
          </div>
          <div className="hw-value-line">
            <span className="hw-val">{formatBytes(memory.usedBytes)}</span>
            <span className="hw-sub">
              / {formatBytes(memory.totalBytes)} ({formatPercent(memory.pressurePct)})
            </span>
          </div>
        </div>
        <svg
          className="mem-meter"
          width="72"
          height="18"
          viewBox="0 0 72 18"
          aria-hidden="true"
        >
          <rect x="0" y="2" width="72" height="6" rx="1" fill="var(--bg-well)" />
          <rect
            x="0"
            y="2"
            width={Math.min(72, (memory.pressurePct / 100) * 72)}
            height="6"
            rx="1"
            fill={memory.pressurePct >= 82 ? 'var(--sig-crit)' : 'var(--trace-mem)'}
          />
          <rect x="0" y="11" width="72" height="4" rx="1" fill="var(--bg-well)" />
          <rect
            x="0"
            y="11"
            width={Math.min(72, (swapPct / 100) * 72)}
            height="4"
            rx="1"
            fill="var(--trace-disk)"
          />
        </svg>
      </div>

      {/* Disk R/W */}
      <div className="hw-cell">
        <div className="hw-metric">
          <div className="hw-label-line">
            <span>Disk I/O</span>
            <span className="mono">{disk.volumes[0]?.mountPoint ?? '/'}</span>
          </div>
          <div className="hw-value-line">
            <span className="hw-val">
              {formatRate(disk.readBytesPerSec + disk.writeBytesPerSec)}
            </span>
            <span className="hw-sub">
              R {formatRate(disk.readBytesPerSec)} W {formatRate(disk.writeBytesPerSec)}
            </span>
          </div>
        </div>
      </div>

      {/* Network Down/Up */}
      <div className="hw-cell">
        <div className="hw-metric">
          <div className="hw-label-line">
            <span>Network</span>
            <span className="mono">{network.activeInterfaces[0]?.name ?? 'lo0'}</span>
          </div>
          <div className="hw-value-line">
            <span className="hw-val">
              {formatRate(network.rxBytesPerSec + network.txBytesPerSec)}
            </span>
            <span className="hw-sub">
              ↓{formatRate(network.rxBytesPerSec)} ↑{formatRate(network.txBytesPerSec)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
