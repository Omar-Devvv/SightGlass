import { useEffect, useState } from 'react';
import type { TimelineResponse } from '../types/telemetry';
import { formatClock, formatPercent, formatRate } from '../lib/format';
import { fetchTimeline } from '../lib/tauriBridge';
import { TelemetryChart } from './TelemetryChart';

interface TimelineViewProps {
  onInspectPid: (pid: number) => void;
  refreshTrigger: number;
}

const RANGES = [
  { label: '5m', minutes: 5 },
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
  { label: '24h', minutes: 1440 },
];

export function TimelineView({ onInspectPid, refreshTrigger }: TimelineViewProps) {
  const [rangeMinutes, setRangeMinutes] = useState(30);
  const [data, setData] = useState<TimelineResponse | null>(null);

  useEffect(() => {
    let active = true;
    fetchTimeline(rangeMinutes)
      .then((res) => {
        if (active) setData(res);
      })
      .catch(() => {
        // Keep previous data on transient read error
      });
    return () => {
      active = false;
    };
  }, [rangeMinutes, refreshTrigger]);

  const points = data?.points ?? [];
  const incidents = data?.incidents ?? [];
  const anomalies = data?.anomalies ?? [];

  const peakCpu = points.reduce((m, p) => Math.max(m, p.cpuPct), 0);
  const avgCpu =
    points.length > 0 ? points.reduce((s, p) => s + p.cpuPct, 0) / points.length : 0;
  const peakMem = points.reduce((m, p) => Math.max(m, p.memoryPct), 0);
  const peakDisk = points.reduce((m, p) => Math.max(m, p.diskBps), 0);

  return (
    <>
      <div className="toolbar-row">
        <div>
          <h2 className="card-title">Historical performance stored in SQLite</h2>
          <p className="card-subtitle">
            Scrub across recorded ticks to inspect peak utilization and slowdown episodes
          </p>
        </div>

        <div className="segmented" role="group" aria-label="Timeline window">
          {RANGES.map((r) => (
            <button
              key={r.minutes}
              type="button"
              className="seg-btn"
              aria-pressed={rangeMinutes === r.minutes}
              onClick={() => setRangeMinutes(r.minutes)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <section className="stat-grid" aria-label="Timeline window aggregates">
        <div className="stat-card">
          <div className="stat-label-row">
            <span>Peak CPU</span>
            <span className="mono">{rangeMinutes}m window</span>
          </div>
          <div className="stat-figure stat-figure-accent">{formatPercent(peakCpu)}</div>
          <div className="stat-detail mono">Mean {formatPercent(avgCpu)} across {points.length} samples</div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Peak memory</span>
          </div>
          <div className="stat-figure">{formatPercent(peakMem)}</div>
          <div className="stat-detail">Highest resident ratio in range</div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Peak disk I/O</span>
          </div>
          <div className="stat-figure">{formatRate(peakDisk)}</div>
          <div className="stat-detail">Combined read and write ceiling</div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Slowdown incidents</span>
          </div>
          <div className="stat-figure">{incidents.length}</div>
          <div className="stat-detail mono">{anomalies.length} anomaly markers in range</div>
        </div>
      </section>

      <TelemetryChart
        points={points}
        anomalies={anomalies}
        title="Performance history"
        subtitle="Hover to inspect exact CPU, memory, disk, network, and top consumer at each sample"
        onSelectAnomaly={(a) => {
          if (a.pid) onInspectPid(a.pid);
        }}
      />

      <section className="card" aria-label="Recorded slowdown incidents">
        <div className="card-header">
          <div>
            <h2 className="card-title">Recorded slowdown episodes</h2>
            <p className="card-subtitle">
              Contention periods persisted to SQLite when system load crossed pressure thresholds
            </p>
          </div>
        </div>

        {incidents.length === 0 ? (
          <div className="empty-state">
            No slowdown incidents recorded in the last {rangeMinutes} minutes
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Peak time</th>
                  <th>Lead application</th>
                  <th>Cause</th>
                  <th className="num">Peak score</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => (
                  <tr key={inc.id} onClick={() => onInspectPid(inc.leadPid)}>
                    <td className="mono">{formatClock(inc.startedAtMs)}</td>
                    <td className="mono">{formatClock(inc.peakAtMs)}</td>
                    <td className="proc-name">{inc.leadApp}</td>
                    <td>{inc.explanation}</td>
                    <td className="num">
                      <span
                        className={
                          inc.peakScore >= 70 ? 'sev-text-critical' : 'sev-text-warning'
                        }
                      >
                        {Math.round(inc.peakScore)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
