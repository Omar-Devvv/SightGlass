import type { AnomalyEvent, NavSection, SystemSnapshot, TimelinePoint } from '../types/telemetry';
import {
  formatBytes,
  formatChannelType,
  formatPercent,
  formatRate,
  formatRelativeTime,
} from '../lib/format';
import { TelemetryChart } from './TelemetryChart';

interface OverviewViewProps {
  snapshot: SystemSnapshot;
  liveHistory: TimelinePoint[];
  onInspectPid: (pid: number) => void;
  onNavigate: (section: NavSection) => void;
}

function PressureBar({ value, tone }: { value: number; tone: 'accent' | 'neutral' | 'warn' | 'crit' }) {
  const clamped = Math.min(100, Math.max(0, value));
  const fill =
    tone === 'crit'
      ? 'var(--sig-crit)'
      : tone === 'warn'
        ? 'var(--sig-warn)'
        : tone === 'accent'
          ? 'var(--accent)'
          : 'var(--series-mem)';
  return (
    <svg width="100%" height="6" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
      <rect x="0" y="0" width="100" height="6" rx="3" fill="var(--surface-raised)" />
      <rect x="0" y="0" width={clamped} height="6" rx="3" fill={fill} />
    </svg>
  );
}

export function OverviewView({
  snapshot,
  liveHistory,
  onInspectPid,
  onNavigate,
}: OverviewViewProps) {
  const { cpu, memory, disk, network, slowdown, apps, anomalies, ipcChannels } = snapshot;
  const totalDiskBps = disk.readBytesPerSec + disk.writeBytesPerSec;
  const totalNetBps = network.rxBytesPerSec + network.txBytesPerSec;

  const slowdownClass =
    slowdown.state === 'degraded'
      ? 'slowdown-score state-degraded'
      : slowdown.state === 'elevated'
        ? 'slowdown-score state-elevated'
        : 'slowdown-score state-nominal';

  const recentAnomalies = anomalies.slice(0, 4);
  const topIpc = ipcChannels.slice(0, 4);

  const handleAnomalyJump = (anomaly: AnomalyEvent) => {
    if (anomaly.pid) {
      onInspectPid(anomaly.pid);
    } else {
      onNavigate('anomalies');
    }
  };

  return (
    <>
      {/* Top compact numeric strip — numbers + context comparison only */}
      <section className="stat-grid" aria-label="Primary system metrics">
        <div className="stat-card">
          <div className="stat-label-row">
            <span>CPU usage</span>
            <span className="mono">{snapshot.host.logicalCores} cores</span>
          </div>
          <div className="stat-figure stat-figure-accent">{formatPercent(cpu.totalUsagePct)}</div>
          <div className="stat-detail mono">
            Load average {cpu.loadAvg1m.toFixed(2)} (1m) vs {cpu.loadAvg5m.toFixed(2)} (5m)
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Memory</span>
            <span className="mono">{formatPercent(memory.pressurePct)}</span>
          </div>
          <div className="stat-figure">{formatBytes(memory.usedBytes)}</div>
          <div className="stat-detail mono">
            of {formatBytes(memory.totalBytes)} physical, {formatBytes(memory.swapUsedBytes)} swap
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Disk throughput</span>
            <span className="mono">{disk.volumes.length} vol</span>
          </div>
          <div className="stat-figure">{formatRate(totalDiskBps)}</div>
          <div className="stat-detail mono">
            {formatRate(disk.readBytesPerSec)} read, {formatRate(disk.writeBytesPerSec)} write
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Network</span>
            <span className="mono">{network.activeInterfaces[0]?.name ?? 'none'}</span>
          </div>
          <div className="stat-figure">{formatRate(totalNetBps)}</div>
          <div className="stat-detail mono">
            {formatRate(network.rxBytesPerSec)} down, {formatRate(network.txBytesPerSec)} up
          </div>
        </div>
      </section>

      {/* Primary asymmetric band: 2/3 live telemetry trace + 1/3 slowdown attribution */}
      <section className="row-primary">
        <TelemetryChart
          points={liveHistory}
          anomalies={anomalies}
          title="Live system performance"
          subtitle="Trailing telemetry with anomaly markers"
          onSelectAnomaly={handleAnomalyJump}
        />

        <section className="card" aria-label="Slowdown attribution">
          <div className="card-header">
            <div>
              <h2 className="card-title">Slowdown attribution</h2>
              <p className="card-subtitle">Real-time contention index</p>
            </div>
            <span className={slowdownClass}>{Math.round(slowdown.contentionScore)}</span>
          </div>

          <p className="slowdown-headline">{slowdown.headline}</p>

          <div className="pressure-rows">
            <div className="pressure-row">
              <span>CPU</span>
              <PressureBar
                value={slowdown.cpuPressurePct}
                tone={slowdown.cpuPressurePct >= 75 ? 'crit' : slowdown.cpuPressurePct >= 45 ? 'warn' : 'accent'}
              />
              <span className="mono">{formatPercent(slowdown.cpuPressurePct)}</span>
            </div>
            <div className="pressure-row">
              <span>Memory</span>
              <PressureBar
                value={slowdown.memoryPressurePct}
                tone={slowdown.memoryPressurePct >= 82 ? 'crit' : slowdown.memoryPressurePct >= 65 ? 'warn' : 'neutral'}
              />
              <span className="mono">{formatPercent(slowdown.memoryPressurePct)}</span>
            </div>
            <div className="pressure-row">
              <span>Disk I/O</span>
              <PressureBar
                value={slowdown.ioPressurePct}
                tone={slowdown.ioPressurePct >= 70 ? 'crit' : slowdown.ioPressurePct >= 40 ? 'warn' : 'neutral'}
              />
              <span className="mono">{formatPercent(slowdown.ioPressurePct)}</span>
            </div>
          </div>

          <div className="culprit-list">
            {slowdown.culprits.length === 0 ? (
              <div className="empty-state">No applications causing measurable contention</div>
            ) : (
              slowdown.culprits.slice(0, 4).map((culprit) => (
                <button
                  key={`${culprit.appName}-${culprit.leadPid}`}
                  type="button"
                  className="culprit-item"
                  onClick={() => onInspectPid(culprit.leadPid)}
                >
                  <div className="culprit-top">
                    <span className="culprit-name">{culprit.appName}</span>
                    <span className="culprit-metrics">
                      {formatPercent(culprit.cpuPct)} / {formatBytes(culprit.memoryBytes)}
                    </span>
                  </div>
                  <span className="culprit-reason">{culprit.explanation}</span>
                </button>
              ))
            )}
          </div>
        </section>
      </section>

      {/* Secondary asymmetric band: grouped application consumers + anomalies & IPC */}
      <section className="row-secondary">
        <section className="card" aria-label="Application resource consumers">
          <div className="card-header">
            <div>
              <h2 className="card-title">Applications by resource load</h2>
              <p className="card-subtitle">Multi-process bundles rolled up by application</p>
            </div>
            <button type="button" className="link-btn" onClick={() => onNavigate('processes')}>
              Open process explorer
            </button>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Application</th>
                  <th className="num">Procs</th>
                  <th className="num">CPU</th>
                  <th className="num">Memory</th>
                  <th className="num">Disk I/O</th>
                  <th className="num">Impact</th>
                </tr>
              </thead>
              <tbody>
                {apps.slice(0, 8).map((app) => (
                  <tr
                    key={app.appName}
                    onClick={() => onInspectPid(app.leadPid)}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onInspectPid(app.leadPid);
                      }
                    }}
                  >
                    <td>
                      <div className="proc-cell">
                        <span className="proc-name">{app.appName}</span>
                      </div>
                    </td>
                    <td className="num">{app.processCount}</td>
                    <td className="num">{formatPercent(app.totalCpuPct)}</td>
                    <td className="num">{formatBytes(app.totalMemoryBytes)}</td>
                    <td className="num">{formatRate(app.totalDiskBps)}</td>
                    <td className="num">{app.slowdownImpactScore.toFixed(0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card" aria-label="Anomalies and active IPC channels">
          <div className="card-header">
            <div>
              <h2 className="card-title">Recent anomalies</h2>
              <p className="card-subtitle">Statistical spikes above rolling process baseline</p>
            </div>
            <button type="button" className="link-btn" onClick={() => onNavigate('anomalies')}>
              View all
            </button>
          </div>

          <div className="feed-list">
            {recentAnomalies.length === 0 ? (
              <div className="empty-state">No unusual consumption detected in this session</div>
            ) : (
              recentAnomalies.map((ev) => (
                <div key={ev.id} className="feed-row">
                  <div className="feed-main">
                    <div className="feed-title">
                      <span
                        className={
                          ev.severity === 'critical'
                            ? 'datum-dot datum-dot-crit'
                            : 'datum-dot datum-dot-warn'
                        }
                      />
                      <span>{ev.processName}</span>
                      <span className="quiet-tag">z={ev.zScore.toFixed(1)}</span>
                    </div>
                    <div className="feed-desc">{ev.summary}</div>
                  </div>
                  <div className="feed-meta">{formatRelativeTime(ev.timestampMs, snapshot.timestampMs)}</div>
                </div>
              ))
            )}
          </div>

          <div className="card-header spacing-top-20">
            <div>
              <h2 className="card-title">Active background IPC</h2>
              <p className="card-subtitle">Processes communicating over sockets or pipes</p>
            </div>
            <button type="button" className="link-btn" onClick={() => onNavigate('channels')}>
              Inspect channels
            </button>
          </div>

          <div className="feed-list">
            {topIpc.length === 0 ? (
              <div className="empty-state">No inter-process sockets observed yet</div>
            ) : (
              topIpc.map((ch) => (
                <div key={ch.id} className="feed-row">
                  <div className="feed-main">
                    <div className="feed-title">
                      <span>{ch.sourceName}</span>
                      <span className="proc-group">to</span>
                      <span>{ch.targetName}</span>
                    </div>
                    <div className="feed-desc mono">{ch.endpoint}</div>
                  </div>
                  <span className="quiet-tag">{formatChannelType(ch.channelType)}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </section>
    </>
  );
}
