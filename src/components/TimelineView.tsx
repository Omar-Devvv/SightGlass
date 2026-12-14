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
        // Keep last timeline snapshot on transient read failure
      });
    return () => {
      active = false;
    };
  }, [rangeMinutes, refreshTrigger]);

  const points = data?.points ?? [];
  const incidents = data?.incidents ?? [];
  const anomalies = data?.anomalies ?? [];

  const peakCpu = points.reduce((m, p) => Math.max(m, p.cpuPct), 0);
  const peakMem = points.reduce((m, p) => Math.max(m, p.memoryPct), 0);
  const peakDisk = points.reduce((m, p) => Math.max(m, p.diskBps), 0);

  return (
    <>
      <div className="sub-toolbar">
        <div className="pane-bar-group">
          <span className="pane-bar-title">SQLite telemetry history</span>
          <span className="pane-bar-meta">
            Peak CPU {formatPercent(peakCpu)} / Peak Mem {formatPercent(peakMem)} / Peak Disk{' '}
            {formatRate(peakDisk)}
          </span>
        </div>

        <div className="cadence-strip" role="group" aria-label="Time window">
          {RANGES.map((r) => (
            <button
              key={r.minutes}
              type="button"
              className="cadence-btn"
              aria-pressed={rangeMinutes === r.minutes}
              onClick={() => setRangeMinutes(r.minutes)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div className="timeline-split">
        <section className="timeline-chart-zone" aria-label="Historical performance chart">
          <TelemetryChart
            points={points}
            anomalies={anomalies}
            title={`Performance history (${rangeMinutes}m)`}
            onSelectAnomaly={(a) => {
              if (a.pid !== null) onInspectPid(a.pid);
            }}
          />
        </section>

        <section className="timeline-bottom-zone" aria-label="Recorded slowdown incidents">
          <div className="pane-bar">
            <span className="pane-bar-title">Recorded slowdown episodes</span>
            <span className="pane-bar-meta">{incidents.length} incidents</span>
          </div>

          <div className="pane-scroll">
            <table className="dense-table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Peak</th>
                  <th>Lead application</th>
                  <th>Explanation</th>
                  <th className="num">Score</th>
                </tr>
              </thead>
              <tbody>
                {incidents.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <div className="empty-row">
                        No slowdown episodes recorded in the last {rangeMinutes} minutes
                      </div>
                    </td>
                  </tr>
                ) : (
                  incidents.map((inc) => (
                    <tr key={inc.id} onClick={() => onInspectPid(inc.leadPid)}>
                      <td className="mono">{formatClock(inc.startedAtMs)}</td>
                      <td className="mono">{formatClock(inc.peakAtMs)}</td>
                      <td className="name-primary">{inc.leadApp}</td>
                      <td>{inc.explanation}</td>
                      <td className="num">
                        <span className={inc.peakScore >= 70 ? 'sev-crit' : 'sev-warn'}>
                          {Math.round(inc.peakScore)}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
