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

function MeterBar({ value, tone }: { value: number; tone: 'accent' | 'mem' | 'warn' | 'crit' }) {
  const clamped = Math.min(100, Math.max(0, value));
  const fill =
    tone === 'crit'
      ? 'var(--sig-crit)'
      : tone === 'warn'
        ? 'var(--sig-warn)'
        : tone === 'accent'
          ? 'var(--accent)'
          : 'var(--trace-mem)';
  return (
    <svg width="100%" height="5" viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true">
      <rect x="0" y="0" width="100" height="5" rx="1" fill="var(--bg-well)" />
      <rect x="0" y="0" width={clamped} height="5" rx="1" fill={fill} />
    </svg>
  );
}

export function OverviewView({
  snapshot,
  liveHistory,
  onInspectPid,
  onNavigate,
}: OverviewViewProps) {
  const { slowdown, apps, anomalies, ipcChannels } = snapshot;

  const toneClass =
    slowdown.state === 'degraded'
      ? 'tone-degraded'
      : slowdown.state === 'elevated'
        ? 'tone-elevated'
        : 'tone-nominal';

  const stateLabel =
    slowdown.state === 'degraded'
      ? 'Degraded'
      : slowdown.state === 'elevated'
        ? 'Elevated'
        : 'Nominal';

  const handleAnomalySelect = (ev: AnomalyEvent) => {
    if (ev.pid !== null) {
      onInspectPid(ev.pid);
    } else {
      onNavigate('anomalies');
    }
  };

  return (
    <div className="overview-split">
      {/* Left main workbench column: Live Trace over Dense Application Table */}
      <div className="overview-left">
        <section className="overview-chart-pane" aria-label="Live performance trace">
          <TelemetryChart
            points={liveHistory}
            anomalies={anomalies}
            title="Performance trace"
            onSelectAnomaly={handleAnomalySelect}
          />
        </section>

        <section className="overview-table-pane" aria-label="Applications by resource usage">
          <div className="pane-bar">
            <div className="pane-bar-group">
              <span className="pane-bar-title">Applications</span>
              <span className="pane-bar-meta">{apps.length} groups</span>
            </div>
            <button
              type="button"
              className="text-action"
              onClick={() => onNavigate('processes')}
            >
              Inspect all processes
            </button>
          </div>

          <div className="pane-scroll">
            <table className="dense-table">
              <thead>
                <tr>
                  <th>Application</th>
                  <th className="num">Procs</th>
                  <th className="num">CPU</th>
                  <th className="num">Memory</th>
                  <th className="num">Disk I/O</th>
                  <th className="num">IPC</th>
                  <th className="num">Impact</th>
                </tr>
              </thead>
              <tbody>
                {apps.map((app) => {
                  const barPct = Math.min(100, app.totalCpuPct / Math.max(1, snapshot.host.logicalCores / 2));
                  return (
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
                        <div className="name-cell">
                          <span className="name-primary">{app.appName}</span>
                        </div>
                      </td>
                      <td className="num">{app.processCount}</td>
                      <td className="num">
                        <span className="cpu-cell">
                          <svg width="34" height="5" viewBox="0 0 34 5" aria-hidden="true">
                            <rect x="0" y="0" width="34" height="5" rx="1" fill="var(--bg-well)" />
                            <rect
                              x="0"
                              y="0"
                              width={Math.min(34, (barPct / 100) * 34)}
                              height="5"
                              rx="1"
                              fill={app.totalCpuPct >= 80 ? 'var(--sig-crit)' : 'var(--accent)'}
                            />
                          </svg>
                          <span>{formatPercent(app.totalCpuPct)}</span>
                        </span>
                      </td>
                      <td className="num">{formatBytes(app.totalMemoryBytes)}</td>
                      <td className="num">{formatRate(app.totalDiskBps)}</td>
                      <td className="num">{app.ipcLinkCount > 0 ? app.ipcLinkCount : '-'}</td>
                      <td className="num">{app.slowdownImpactScore.toFixed(0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Right flush bench rail: Slowdown attribution + Anomalies + Background IPC */}
      <aside className="overview-right" aria-label="Diagnostics inspector">
        <section className="rail-section">
          <div className="rail-head">
            <span className="rail-title">Slowdown inspector</span>
            <span className={`score-state ${toneClass}`}>{stateLabel}</span>
          </div>
          <div className="rail-body">
            <div className="score-row">
              <span className={`score-num ${toneClass}`}>
                {Math.round(slowdown.contentionScore)}
                <span className="pane-bar-meta"> / 100</span>
              </span>
              <span className="pane-bar-meta">Contention score</span>
            </div>
            <p className="rail-summary">{slowdown.headline}</p>
            <div className="pressure-stack">
              <div className="pressure-line">
                <span>CPU</span>
                <MeterBar
                  value={slowdown.cpuPressurePct}
                  tone={slowdown.cpuPressurePct >= 75 ? 'crit' : slowdown.cpuPressurePct >= 45 ? 'warn' : 'accent'}
                />
                <span className="mono">{formatPercent(slowdown.cpuPressurePct)}</span>
              </div>
              <div className="pressure-line">
                <span>Memory</span>
                <MeterBar
                  value={slowdown.memoryPressurePct}
                  tone={slowdown.memoryPressurePct >= 82 ? 'crit' : slowdown.memoryPressurePct >= 65 ? 'warn' : 'mem'}
                />
                <span className="mono">{formatPercent(slowdown.memoryPressurePct)}</span>
              </div>
              <div className="pressure-line">
                <span>Disk I/O</span>
                <MeterBar
                  value={slowdown.ioPressurePct}
                  tone={slowdown.ioPressurePct >= 70 ? 'crit' : slowdown.ioPressurePct >= 40 ? 'warn' : 'mem'}
                />
                <span className="mono">{formatPercent(slowdown.ioPressurePct)}</span>
              </div>
            </div>
          </div>

          <div className="ruled-list">
            {slowdown.culprits.slice(0, 4).map((culprit) => (
              <button
                key={`${culprit.appName}-${culprit.leadPid}`}
                type="button"
                className="ruled-item"
                onClick={() => onInspectPid(culprit.leadPid)}
              >
                <div className="ruled-top">
                  <span className="ruled-name">{culprit.appName}</span>
                  <span className="ruled-stat">
                    {formatPercent(culprit.cpuPct)} / {formatBytes(culprit.memoryBytes)}
                  </span>
                </div>
                <span className="ruled-sub">{culprit.explanation}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="rail-section">
          <div className="rail-head">
            <span className="rail-title">Recent anomalies</span>
            <button type="button" className="text-action" onClick={() => onNavigate('anomalies')}>
              Log
            </button>
          </div>
          <div className="ruled-list">
            {anomalies.length === 0 ? (
              <div className="empty-row">No unusual consumption detected</div>
            ) : (
              anomalies.slice(0, 3).map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  className="ruled-item"
                  onClick={() => handleAnomalySelect(ev)}
                >
                  <div className="ruled-top">
                    <span className="name-cell">
                      <span
                        className={ev.severity === 'critical' ? 'dot dot-crit' : 'dot dot-warn'}
                      />
                      <span className="ruled-name">{ev.processName}</span>
                    </span>
                    <span className="ruled-stat">
                      z={ev.zScore.toFixed(1)} {formatRelativeTime(ev.timestampMs, snapshot.timestampMs)}
                    </span>
                  </div>
                  <span className="ruled-sub">{ev.summary}</span>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="rail-section">
          <div className="rail-head">
            <span className="rail-title">Background IPC</span>
            <button type="button" className="text-action" onClick={() => onNavigate('channels')}>
              All {ipcChannels.length}
            </button>
          </div>
          <div className="ruled-list">
            {ipcChannels.slice(0, 4).map((ch) => (
              <button
                key={ch.id}
                type="button"
                className="ruled-item"
                onClick={() => onInspectPid(ch.sourcePid)}
              >
                <div className="ruled-top">
                  <span className="ruled-name">
                    {ch.sourceName} → {ch.targetName}
                  </span>
                  <span className="mono-badge">{formatChannelType(ch.channelType)}</span>
                </div>
                <span className="ruled-sub mono">{ch.endpoint}</span>
              </button>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
