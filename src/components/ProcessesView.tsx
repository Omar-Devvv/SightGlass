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

    const byPid = new Map<number, ProcessEntry>();
    const childrenMap = new Map<number, ProcessEntry[]>();
    for (const p of filtered) byPid.set(p.pid, p);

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
        for (const k of kids) walk(k, Math.min(depth + 1, 4));
      }
    };
    for (const r of roots) walk(r, 0);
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
      <ArrowDown size={12} strokeWidth={1.75} />
    ) : (
      <ArrowUp size={12} strokeWidth={1.75} />
    );
  };

  const indentClass = (depth: number) => {
    if (depth === 1) return 'tree-d1';
    if (depth === 2) return 'tree-d2';
    if (depth === 3) return 'tree-d3';
    if (depth >= 4) return 'tree-d4';
    return '';
  };

  return (
    <>
      <div className="sub-toolbar">
        <div className="pane-bar-group">
          <div className="search-field">
            <Search size={13} strokeWidth={1.6} aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              placeholder="Filter processes or PID (/)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter processes or PID"
            />
            {query && (
              <button
                type="button"
                className="sort-hdr"
                onClick={() => setQuery('')}
                aria-label="Clear filter"
              >
                <X size={13} strokeWidth={1.6} />
              </button>
            )}
          </div>
          <span className="pane-bar-meta">
            {rows.length} of {snapshot.processes.length}
          </span>
        </div>

        <div className="inline-actions">
          <div className="cadence-strip" role="group" aria-label="Process category">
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
                className="cadence-btn"
                aria-pressed={filterMode === id}
                onClick={() => setFilterMode(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="cadence-strip" role="group" aria-label="View structure">
            <button
              type="button"
              className="cadence-btn"
              aria-pressed={viewMode === 'flat'}
              onClick={() => setViewMode('flat')}
            >
              Flat
            </button>
            <button
              type="button"
              className="cadence-btn"
              aria-pressed={viewMode === 'tree'}
              onClick={() => setViewMode('tree')}
            >
              Tree
            </button>
          </div>
        </div>
      </div>

      <div className={detail ? 'explorer-body explorer-body-split' : 'explorer-body'}>
        <div className="explorer-table-col">
          <table className="dense-table">
            <thead>
              <tr>
                <th>
                  <button
                    type="button"
                    className="sort-hdr"
                    data-active={sortKey === 'name'}
                    onClick={() => toggleSort('name')}
                  >
                    Process {renderSortIcon('name')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-hdr"
                    data-active={sortKey === 'pid'}
                    onClick={() => toggleSort('pid')}
                  >
                    PID {renderSortIcon('pid')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-hdr"
                    data-active={sortKey === 'cpuPct'}
                    onClick={() => toggleSort('cpuPct')}
                  >
                    CPU {renderSortIcon('cpuPct')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-hdr"
                    data-active={sortKey === 'memoryBytes'}
                    onClick={() => toggleSort('memoryBytes')}
                  >
                    Memory {renderSortIcon('memoryBytes')}
                  </button>
                </th>
                <th className="num">
                  <button
                    type="button"
                    className="sort-hdr"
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
                    className="sort-hdr"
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
                    <div className="empty-row">No processes match this filter</div>
                  </td>
                </tr>
              ) : (
                rows.slice(0, 140).map(({ process: p, depth }) => {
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
                        <div className={`name-cell ${indentClass(depth)}`}>
                          {depth > 0 && <span className="name-secondary mono">└</span>}
                          <span className="name-primary" title={p.name}>
                            {p.name}
                          </span>
                          {!detail && p.appGroup !== p.name && (
                            <span className="name-secondary">{p.appGroup}</span>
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
                          <span className="sev-crit">{p.anomalyScore.toFixed(0)}</span>
                        ) : p.anomalyScore >= 25 ? (
                          <span className="sev-warn">{p.anomalyScore.toFixed(0)}</span>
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

        {detail && (
          <aside className="inspector-col" aria-label="Process inspector">
            <div className="rail-head">
              <div className="pane-bar-group">
                <span className="rail-title">{detail.process.name}</span>
                <span className="pane-bar-meta">PID {detail.process.pid}</span>
              </div>
              <button
                type="button"
                className="sort-hdr"
                onClick={() => onSelectPid(null)}
                aria-label="Close inspector"
              >
                <X size={14} strokeWidth={1.6} />
              </button>
            </div>

            <div className="inspector-kv">
              <div className="inspector-kv-cell">
                <div className="kv-k">CPU</div>
                <div className="kv-v">{formatPercent(detail.process.cpuPct)}</div>
              </div>
              <div className="inspector-kv-cell">
                <div className="kv-k">Resident memory</div>
                <div className="kv-v">{formatBytes(detail.process.memoryBytes)}</div>
              </div>
              <div className="inspector-kv-cell">
                <div className="kv-k">Disk I/O</div>
                <div className="kv-v">
                  {formatRate(detail.process.diskReadBps + detail.process.diskWriteBps)}
                </div>
              </div>
              <div className="inspector-kv-cell">
                <div className="kv-k">Uptime</div>
                <div className="kv-v">{formatDuration(detail.process.runTimeSecs)}</div>
              </div>
            </div>

            {detail.history.length > 1 && (
              <section className="rail-section">
                <div className="rail-head">
                  <span className="rail-title">CPU trajectory</span>
                  <span className="pane-bar-meta">{detail.history.length} ticks</span>
                </div>
                <div className="rail-body">
                  <svg width="100%" height="58" viewBox="0 0 304 58" aria-label="Process CPU history">
                    <line x1="0" x2="304" y1="29" y2="29" stroke="var(--rule)" strokeWidth="1" />
                    <polyline
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="1.5"
                      points={detail.history
                        .map((s, idx) => {
                          const maxCpu = Math.max(20, ...detail.history.map((h) => h.cpuPct));
                          const x = 4 + (idx / (detail.history.length - 1)) * 296;
                          const y = 52 - (Math.min(maxCpu, s.cpuPct) / maxCpu) * 44;
                          return `${x.toFixed(1)},${y.toFixed(1)}`;
                        })
                        .join(' ')}
                    />
                  </svg>
                </div>
              </section>
            )}

            <section className="rail-section">
              <div className="rail-head">
                <span className="rail-title">Command line</span>
                <span className="pane-bar-meta">secrets redacted</span>
              </div>
              <div className="rail-body">
                <div className="cmd-box">{detail.process.cmdPreview}</div>
              </div>
            </section>

            <section className="rail-section">
              <div className="rail-head">
                <span className="rail-title">Lineage</span>
                <span className="pane-bar-meta">{detail.children.length} children</span>
              </div>
              <div className="ruled-list">
                {detail.parent ? (
                  <button
                    type="button"
                    className="ruled-item"
                    onClick={() => onSelectPid(detail.parent!.pid)}
                  >
                    <div className="ruled-top">
                      <span className="ruled-name">Parent: {detail.parent.name}</span>
                      <span className="ruled-stat">PID {detail.parent.pid}</span>
                    </div>
                  </button>
                ) : (
                  <div className="rail-body">
                    <span className="pane-bar-meta">Root process</span>
                  </div>
                )}
                {detail.children.slice(0, 6).map((child) => (
                  <button
                    key={child.pid}
                    type="button"
                    className="ruled-item"
                    onClick={() => onSelectPid(child.pid)}
                  >
                    <div className="ruled-top">
                      <span className="ruled-name">Child: {child.name}</span>
                      <span className="ruled-stat">
                        {formatPercent(child.cpuPct)} / PID {child.pid}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {detail.ipcChannels.length > 0 && (
              <section className="rail-section">
                <div className="rail-head">
                  <span className="rail-title">IPC channels</span>
                  <span className="pane-bar-meta">{detail.ipcChannels.length}</span>
                </div>
                <div className="ruled-list">
                  {detail.ipcChannels.slice(0, 6).map((ch) => {
                    const peerPid =
                      ch.sourcePid === detail.process.pid ? ch.targetPid : ch.sourcePid;
                    const peerName =
                      ch.sourcePid === detail.process.pid ? ch.targetName : ch.sourceName;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        className="ruled-item"
                        onClick={() => onSelectPid(peerPid)}
                      >
                        <div className="ruled-top">
                          <span className="ruled-name">{peerName}</span>
                          <span className="mono-badge">{formatChannelType(ch.channelType)}</span>
                        </div>
                        <span className="ruled-sub mono">{ch.endpoint}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            <section className="rail-section">
              <div className="rail-body">
                {detail.process.isProtected ? (
                  <span className="pane-bar-meta">
                    Protected system process cannot be terminated
                  </span>
                ) : confirmKillPid === detail.process.pid ? (
                  <div className="inline-actions">
                    <span className="pane-bar-meta">End PID {detail.process.pid}?</span>
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => setConfirmKillPid(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="tool-btn tool-btn-danger"
                      onClick={async () => {
                        await onTerminatePid(detail.process.pid);
                        setConfirmKillPid(null);
                        onSelectPid(null);
                      }}
                    >
                      Confirm end
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="tool-btn tool-btn-danger"
                    onClick={() => setConfirmKillPid(detail.process.pid)}
                  >
                    End process
                  </button>
                )}
              </div>
            </section>
          </aside>
        )}
      </div>
    </>
  );
}
