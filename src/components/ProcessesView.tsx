import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import type { ProcessDetail, ProcessEntry, SystemSnapshot } from '../types/telemetry';
import {
  formatBytes,
  formatChannelType,
  formatDuration,
  formatPercent,
  formatRate,
} from '../lib/format';
import { fetchProcessDetail } from '../lib/tauriBridge';

interface ProcessesViewProps {
  snapshot: SystemSnapshot;
  selectedPid: number | null;
  onSelectPid: (pid: number | null) => void;
  onTerminatePid: (pid: number) => Promise<void>;
}

type SortKey = 'name' | 'pid' | 'cpuPct' | 'memoryBytes' | 'disk' | 'anomalyScore';
type FilterMode = 'all' | 'apps' | 'background' | 'anomalous';

interface TreeRow {
  process: ProcessEntry;
  depth: number;
}

export function ProcessesView({
  snapshot,
  selectedPid,
  onSelectPid,
  onTerminatePid,
}: ProcessesViewProps) {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [viewMode, setViewMode] = useState<'flat' | 'tree'>('flat');
  const [sortKey, setSortKey] = useState<SortKey>('cpuPct');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [detail, setDetail] = useState<ProcessDetail | null>(null);
  const [confirmKillPid, setConfirmKillPid] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Keyboard shortcut '/' focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'Escape' && selectedPid !== null) {
        onSelectPid(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedPid, onSelectPid]);

  // Fetch detailed lineage, IPC channels, and SQLite process history when selected
  useEffect(() => {
    let active = true;
    setConfirmKillPid(null);
    if (selectedPid === null) {
      setDetail(null);
      return;
    }
    fetchProcessDetail(selectedPid, snapshot)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [selectedPid, snapshot]);

  const ipcCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const ch of snapshot.ipcChannels) {
      map.set(ch.sourcePid, (map.get(ch.sourcePid) ?? 0) + 1);
      map.set(ch.targetPid, (map.get(ch.targetPid) ?? 0) + 1);
    }
    return map;
  }, [snapshot.ipcChannels]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.processes.filter((p) => {
      if (filterMode === 'apps' && p.isBackground) return false;
      if (filterMode === 'background' && !p.isBackground) return false;
      if (filterMode === 'anomalous' && p.anomalyScore < 25) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.appGroup.toLowerCase().includes(q) ||
        String(p.pid).includes(q) ||
        p.cmdPreview.toLowerCase().includes(q)
      );
    });
  }, [snapshot.processes, query, filterMode]);

  const rows: TreeRow[] = useMemo(() => {
    const compare = (a: ProcessEntry, b: ProcessEntry) => {
      const mul = sortDir === 'desc' ? -1 : 1;
      switch (sortKey) {
        case 'name':
          return mul * a.name.localeCompare(b.name);
        case 'pid':
          return mul * (a.pid - b.pid);
        case 'cpuPct':
          return mul * (a.cpuPct - b.cpuPct);
        case 'memoryBytes':
          return mul * (a.memoryBytes - b.memoryBytes);
        case 'disk':
          return mul * (a.diskReadBps + a.diskWriteBps - (b.diskReadBps + b.diskWriteBps));
        case 'anomalyScore':
          return mul * (a.anomalyScore - b.anomalyScore);
      }
    };

    if (viewMode === 'flat') {
      return [...filtered].sort(compare).map((process) => ({ process, depth: 0 }));
    }

    // Build parent -> children hierarchy tree cleanly
    const byPid = new Map<number, ProcessEntry>();
    const childrenMap = new Map<number, ProcessEntry[]>();
    for (const p of filtered) {
      byPid.set(p.pid, p);
    }
    const roots: ProcessEntry[] = [];
    for (const p of filtered) {
      if (p.ppid !== null && byPid.has(p.ppid) && p.ppid !== p.pid) {
        const list = childrenMap.get(p.ppid) ?? [];
        list.push(p);
        childrenMap.set(p.ppid, list);
      } else {
        roots.push(p);
      }
    }
    roots.sort(compare);

    const out: TreeRow[] = [];
    const visited = new Set<number>();
    const walk = (node: ProcessEntry, depth: number) => {
      if (visited.has(node.pid)) return;
      visited.add(node.pid);
      out.push({ process: node, depth });
      const kids = childrenMap.get(node.pid);
      if (kids) {
        kids.sort(compare);
        for (const k of kids) {
          walk(k, Math.min(depth + 1, 4));
        }
      }
    };
    for (const r of roots) {
      walk(r, 0);
    }
    return out;
  }, [filtered, viewMode, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'desc' ? (
      <ArrowDown size={13} strokeWidth={1.5} />
    ) : (
      <ArrowUp size={13} strokeWidth={1.5} />
    );
  };

  const indentClass = (depth: number) => {
    if (depth === 1) return 'tree-indent-1';
    if (depth === 2) return 'tree-indent-2';
    if (depth === 3) return 'tree-indent-3';
    if (depth >= 4) return 'tree-indent-4';
    return '';
  };

  return (
    <div className={detail ? 'explorer-split' : 'explorer-split-full'}>
      <section className="card" aria-label="Process list">
        <div className="toolbar-row spacing-bottom-16">
          <div className="search-box">
            <Search size={15} strokeWidth={1.5} aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              className="search-input"
              placeholder="Search processes or PID"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search processes or PID"
            />
            {query ? (
              <button
                type="button"
                className="sort-btn"
                onClick={() => setQuery('')}
                aria-label="Clear search"
              >
                <X size={14} strokeWidth={1.5} />
              </button>
            ) : (
              <kbd className="keycap">/</kbd>
            )}
          </div>

          <div className="filter-group">
            <div className="segmented" role="group" aria-label="Filter processes">
              {(
                [
                  ['all', 'All'],
                  ['apps', 'Apps'],
                  ['background', 'Background'],
                  ['anomalous', 'Unusual'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="seg-btn"
                  aria-pressed={filterMode === id}
                  onClick={() => setFilterMode(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="segmented" role="group" aria-label="Hierarchy layout">
              <button
                type="button"
                className="seg-btn"
                aria-pressed={viewMode === 'flat'}
                onClick={() => setViewMode('flat')}
              >
                Flat
              </button>
              <button
                type="button"
                className="seg-btn"
                aria-pressed={viewMode === 'tree'}
                onClick={() => setViewMode('tree')}
              >
                Tree
              </button>
            </div>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>
                  <button
                    type="button"
                    className="sort-btn"
                    data-active={sortKey === 'name'}
                    onClick={() => toggleSort('name')}
                  >
                    Process {renderSortIcon('name')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-btn"
                    data-active={sortKey === 'pid'}
                    onClick={() => toggleSort('pid')}
                  >
                    PID {renderSortIcon('pid')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-btn"
                    data-active={sortKey === 'cpuPct'}
                    onClick={() => toggleSort('cpuPct')}
                  >
                    CPU {renderSortIcon('cpuPct')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-btn"
                    data-active={sortKey === 'memoryBytes'}
                    onClick={() => toggleSort('memoryBytes')}
                  >
                    Memory {renderSortIcon('memoryBytes')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-btn"
                    data-active={sortKey === 'disk'}
                    onClick={() => toggleSort('disk')}
                  >
                    Disk I/O {renderSortIcon('disk')}
                  </button>
                </th>
                <th className="num">IPC</th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-btn"
                    data-active={sortKey === 'anomalyScore'}
                    onClick={() => toggleSort('anomalyScore')}
                  >
                    Drift {renderSortIcon('anomalyScore')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <div className="empty-state">No processes match the current filter</div>
                  </td>
                </tr>
              ) : (
                rows.slice(0, 120).map(({ process: p, depth }) => {
                  const totalDisk = p.diskReadBps + p.diskWriteBps;
                  const links = ipcCounts.get(p.pid) ?? 0;
                  return (
                    <tr
                      key={p.pid}
                      data-selected={selectedPid === p.pid}
                      onClick={() => onSelectPid(p.pid)}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectPid(p.pid);
                        }
                      }}
                    >
                      <td>
                        <div className={`proc-cell ${indentClass(depth)}`}>
                          {depth > 0 && <span className="proc-group mono">└</span>}
                          <span className="proc-name" title={p.name}>
                            {p.name}
                          </span>
                          {!detail && p.appGroup !== p.name && (
                            <span className="proc-group">{p.appGroup}</span>
                          )}
                        </div>
                      </td>
                      <td className="num">{p.pid}</td>
                      <td className="num">{formatPercent(p.cpuPct)}</td>
                      <td className="num">{formatBytes(p.memoryBytes)}</td>
                      <td className="num">{formatRate(totalDisk)}</td>
                      <td className="num">{links > 0 ? links : '-'}</td>
                      <td className="num">
                        {p.anomalyScore >= 45 ? (
                          <span className="sev-text-critical">{p.anomalyScore.toFixed(0)}</span>
                        ) : p.anomalyScore >= 25 ? (
                          <span className="sev-text-warning">{p.anomalyScore.toFixed(0)}</span>
                        ) : (
                          <span>{p.anomalyScore.toFixed(0)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Process Inspector Side Drawer */}
      {detail && (
        <aside className="inspector-panel" aria-label="Process inspector">
          <div className="card-header card-header-flush">
            <div>
              <h2 className="card-title">{detail.process.name}</h2>
              <p className="card-subtitle mono">
                PID {detail.process.pid} / {detail.process.appGroup}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-icon"
              onClick={() => onSelectPid(null)}
              aria-label="Close inspector"
            >
              <X size={15} strokeWidth={1.5} />
            </button>
          </div>

          <div className="kv-grid">
            <div className="kv-item">
              <div className="kv-label">CPU usage</div>
              <div className="kv-val">{formatPercent(detail.process.cpuPct)}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Resident memory</div>
              <div className="kv-val">{formatBytes(detail.process.memoryBytes)}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Disk read / write</div>
              <div className="kv-val">
                {formatRate(detail.process.diskReadBps + detail.process.diskWriteBps)}
              </div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Uptime</div>
              <div className="kv-val">{formatDuration(detail.process.runTimeSecs)}</div>
            </div>
          </div>

          {/* Per-process CPU trace from SQLite snapshots */}
          {detail.history.length > 1 && (
            <div>
              <div className="kv-label label-gap-6">
                Recent CPU trajectory
              </div>
              <svg width="100%" height="68" viewBox="0 0 320 68" aria-label="Process CPU history">
                <rect x="0" y="0" width="320" height="68" rx="6" fill="var(--surface-rail)" />
                <polyline
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.75"
                  points={detail.history
                    .map((s, idx) => {
                      const maxCpu = Math.max(
                        20,
                        ...detail.history.map((h) => h.cpuPct),
                      );
                      const x = 8 + (idx / (detail.history.length - 1)) * 304;
                      const y = 60 - (Math.min(maxCpu, s.cpuPct) / maxCpu) * 48;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')}
                />
              </svg>
            </div>
          )}

          <div>
            <div className="kv-label label-gap-6">
              Command line (secrets redacted)
            </div>
            <div className="code-line">{detail.process.cmdPreview}</div>
          </div>

          <div>
            <div className="kv-label label-gap-6">
              Lineage
            </div>
            <div className="feed-list">
              {detail.parent ? (
                <button
                  type="button"
                  className="culprit-item"
                  onClick={() => onSelectPid(detail.parent!.pid)}
                >
                  <div className="culprit-top">
                    <span className="culprit-name">Parent: {detail.parent.name}</span>
                    <span className="culprit-metrics">PID {detail.parent.pid}</span>
                  </div>
                </button>
              ) : (
                <div className="card-subtitle">Root process (no parent in user space)</div>
              )}

              {detail.children.slice(0, 6).map((child) => (
                <button
                  key={child.pid}
                  type="button"
                  className="culprit-item"
                  onClick={() => onSelectPid(child.pid)}
                >
                  <div className="culprit-top">
                    <span className="culprit-name">Child: {child.name}</span>
                    <span className="culprit-metrics">
                      {formatPercent(child.cpuPct)} / PID {child.pid}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {detail.ipcChannels.length > 0 && (
            <div>
              <div className="kv-label label-gap-6">
                IPC channels ({detail.ipcChannels.length})
              </div>
              <div className="feed-list">
                {detail.ipcChannels.slice(0, 5).map((ch) => {
                  const peerPid =
                    ch.sourcePid === detail.process.pid ? ch.targetPid : ch.sourcePid;
                  const peerName =
                    ch.sourcePid === detail.process.pid ? ch.targetName : ch.sourceName;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      className="culprit-item"
                      onClick={() => onSelectPid(peerPid)}
                    >
                      <div className="culprit-top">
                        <span className="culprit-name">{peerName}</span>
                        <span className="quiet-tag">{formatChannelType(ch.channelType)}</span>
                      </div>
                      <span className="culprit-reason mono">{ch.endpoint}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Safe two-step process termination control */}
          <div className="inspector-divider">
            {detail.process.isProtected ? (
              <p className="card-subtitle">
                Protected system process cannot be terminated from Sightglass
              </p>
            ) : confirmKillPid === detail.process.pid ? (
              <div className="toolbar-row">
                <span className="card-subtitle">Terminate PID {detail.process.pid}?</span>
                <div className="filter-group">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setConfirmKillPid(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={async () => {
                      await onTerminatePid(detail.process.pid);
                      setConfirmKillPid(null);
                      onSelectPid(null);
                    }}
                  >
                    Confirm end
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setConfirmKillPid(detail.process.pid)}
              >
                End process
              </button>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
