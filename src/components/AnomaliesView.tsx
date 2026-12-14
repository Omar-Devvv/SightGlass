import { useMemo, useState } from 'react';
import type { AnomalyEvent } from '../types/telemetry';
import { formatCategoryLabel, formatClock, formatRelativeTime } from '../lib/format';

interface AnomaliesViewProps {
  anomalies: AnomalyEvent[];
  nowMs: number;
  onAcknowledge: (id: string) => Promise<void>;
  onInspectPid: (pid: number) => void;
}

type StatusFilter = 'unack' | 'critical' | 'all';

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
  const critCount = anomalies.filter((a) => a.severity === 'critical').length;

  return (
    <>
      <section className="stat-grid" aria-label="Anomaly counters">
        <div className="stat-card">
          <div className="stat-label-row">
            <span>Unacknowledged</span>
          </div>
          <div className="stat-figure stat-figure-accent">{unackCount}</div>
          <div className="stat-detail">Events awaiting review</div>
        </div>
        <div className="stat-card">
          <div className="stat-label-row">
            <span>Critical</span>
          </div>
          <div className="stat-figure">{critCount}</div>
          <div className="stat-detail">Severe spikes or contention</div>
        </div>
        <div className="stat-card">
          <div className="stat-label-row">
            <span>Total logged</span>
          </div>
          <div className="stat-figure">{anomalies.length}</div>
          <div className="stat-detail">Retained in local SQLite</div>
        </div>
        <div className="stat-card">
          <div className="stat-label-row">
            <span>Detection threshold</span>
          </div>
          <div className="stat-figure">2.8σ</div>
          <div className="stat-detail">Rolling 60-sample z-score</div>
        </div>
      </section>

      <section className="card" aria-label="Anomaly event log">
        <div className="toolbar-row spacing-bottom-16">
          <div className="segmented" role="group" aria-label="Event status">
            {(
              [
                ['all', 'All'],
                ['unack', 'Unacknowledged'],
                ['critical', 'Critical'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="seg-btn"
                aria-pressed={statusFilter === id}
                onClick={() => setStatusFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="segmented" role="group" aria-label="Anomaly category">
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
                className="seg-btn"
                aria-pressed={categoryFilter === id}
                onClick={() => setCategoryFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Severity</th>
                <th>Process</th>
                <th>Category</th>
                <th>Observed vs baseline</th>
                <th className="num">Z-score</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <div className="empty-state">No anomalies match the selected filters</div>
                  </td>
                </tr>
              ) : (
                filtered.map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono">
                      <div>{formatClock(ev.timestampMs)}</div>
                      <div className="card-subtitle">
                        {formatRelativeTime(ev.timestampMs, nowMs)}
                      </div>
                    </td>
                    <td>
                      <span
                        className={
                          ev.severity === 'critical'
                            ? 'sev-text-critical'
                            : 'sev-text-warning'
                        }
                      >
                        {ev.severity === 'critical' ? 'Critical' : 'Warning'}
                      </span>
                    </td>
                    <td>
                      <div className="proc-name">{ev.processName}</div>
                      <div className="card-subtitle">{ev.summary}</div>
                    </td>
                    <td>
                      <span className="quiet-tag">{formatCategoryLabel(ev.category)}</span>
                    </td>
                    <td className="mono">
                      {ev.observedValue.toFixed(1)} vs {ev.baselineValue.toFixed(1)}
                    </td>
                    <td className="num">{ev.zScore.toFixed(2)}</td>
                    <td>
                      <div className="filter-group">
                        {ev.pid !== null && (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => onInspectPid(ev.pid!)}
                          >
                            Inspect
                          </button>
                        )}
                        {!ev.acknowledged ? (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => onAcknowledge(ev.id)}
                          >
                            Acknowledge
                          </button>
                        ) : (
                          <span className="card-subtitle">Reviewed</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
