import { useMemo, useState } from 'react';
import type { AnomalyEvent } from '../types/telemetry';
import { formatCategoryLabel, formatClock, formatRelativeTime } from '../lib/format';

interface AnomaliesViewProps {
  anomalies: AnomalyEvent[];
  nowMs: number;
  onAcknowledge: (id: string) => Promise<void>;
  onInspectPid: (pid: number) => void;
}

type StatusFilter = 'all' | 'unack' | 'critical';

export function AnomaliesView({
  anomalies,
  nowMs,
  onAcknowledge,
  onInspectPid,
}: AnomaliesViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const filtered = useMemo(() => {
    return anomalies.filter((ev) => {
      if (statusFilter === 'unack' && ev.acknowledged) return false;
      if (statusFilter === 'critical' && ev.severity !== 'critical') return false;
      if (categoryFilter !== 'all' && ev.category !== categoryFilter) return false;
      return true;
    });
  }, [anomalies, statusFilter, categoryFilter]);

  const unackCount = anomalies.filter((a) => !a.acknowledged).length;

  return (
    <>
      <div className="sub-toolbar">
        <div className="pane-bar-group">
          <span className="pane-bar-title">Anomaly log</span>
          <span className="pane-bar-meta">
            {unackCount} unreviewed / 2.8σ rolling threshold
          </span>
        </div>

        <div className="inline-actions">
          <div className="cadence-strip" role="group" aria-label="Status filter">
            {(
              [
                ['all', 'All'],
                ['unack', 'Unreviewed'],
                ['critical', 'Critical'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="cadence-btn"
                aria-pressed={statusFilter === id}
                onClick={() => setStatusFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="cadence-strip" role="group" aria-label="Category filter">
            {(
              [
                ['all', 'All types'],
                ['cpu_spike', 'CPU'],
                ['memory_growth', 'Memory'],
                ['disk_thrash', 'Disk'],
                ['process_burst', 'Spawn'],
                ['system_contention', 'Contention'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="cadence-btn"
                aria-pressed={categoryFilter === id}
                onClick={() => setCategoryFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="pane-scroll">
        <table className="dense-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Severity</th>
              <th>Process & detail</th>
              <th>Type</th>
              <th className="num">Observed / baseline</th>
              <th className="num">Z</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7}>
                  <div className="empty-row">No anomalies match the selected filters</div>
                </td>
              </tr>
            ) : (
              filtered.map((ev) => (
                <tr key={ev.id}>
                  <td className="mono">
                    {formatClock(ev.timestampMs)}{' '}
                    <span className="name-secondary">
                      {formatRelativeTime(ev.timestampMs, nowMs)}
                    </span>
                  </td>
                  <td>
                    <span className={ev.severity === 'critical' ? 'sev-crit' : 'sev-warn'}>
                      {ev.severity === 'critical' ? 'Critical' : 'Warning'}
                    </span>
                  </td>
                  <td>
                    <span className="name-primary">{ev.processName}</span>{' '}
                    <span className="name-secondary">{ev.summary}</span>
                  </td>
                  <td>
                    <span className="mono-badge">{formatCategoryLabel(ev.category)}</span>
                  </td>
                  <td className="num">
                    {ev.observedValue.toFixed(1)} / {ev.baselineValue.toFixed(1)}
                  </td>
                  <td className="num">{ev.zScore.toFixed(2)}</td>
                  <td>
                    <div className="inline-actions">
                      {ev.pid !== null && (
                        <button
                          type="button"
                          className="text-action"
                          onClick={() => onInspectPid(ev.pid!)}
                        >
                          Inspect
                        </button>
                      )}
                      {!ev.acknowledged ? (
                        <button
                          type="button"
                          className="tool-btn"
                          onClick={() => onAcknowledge(ev.id)}
                        >
                          Acknowledge
                        </button>
                      ) : (
                        <span className="pane-bar-meta">Reviewed</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
