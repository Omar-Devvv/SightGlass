import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { IpcChannel } from '../types/telemetry';
import { formatChannelType } from '../lib/format';

interface ChannelsViewProps {
  channels: IpcChannel[];
  onInspectPid: (pid: number) => void;
}

type ChannelFilter = 'all' | 'unix_socket' | 'loopback_tcp' | 'pipe' | 'parent_ipc';

export function ChannelsView({ channels, onInspectPid }: ChannelsViewProps) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<ChannelFilter>('all');
  const [backgroundOnly, setBackgroundOnly] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return channels.filter((ch) => {
      if (typeFilter !== 'all' && ch.channelType !== typeFilter) return false;
      if (backgroundOnly && !ch.isBackgroundPair) return false;
      if (!q) return true;
      return (
        ch.sourceName.toLowerCase().includes(q) ||
        ch.targetName.toLowerCase().includes(q) ||
        ch.endpoint.toLowerCase().includes(q) ||
        String(ch.sourcePid).includes(q) ||
        String(ch.targetPid).includes(q)
      );
    });
  }, [channels, query, typeFilter, backgroundOnly]);

  const counts = useMemo(() => {
    const summary = { unix: 0, tcp: 0, pipe: 0, bg: 0 };
    for (const c of channels) {
      if (c.channelType === 'unix_socket') summary.unix += 1;
      if (c.channelType === 'loopback_tcp') summary.tcp += 1;
      if (c.channelType === 'pipe' || c.channelType === 'parent_ipc') summary.pipe += 1;
      if (c.isBackgroundPair) summary.bg += 1;
    }
    return summary;
  }, [channels]);

  return (
    <>
      <section className="stat-grid" aria-label="IPC summary">
        <div className="stat-card">
          <div className="stat-label-row">
            <span>Active channels</span>
          </div>
          <div className="stat-figure stat-figure-accent">{channels.length}</div>
          <div className="stat-detail mono">{counts.bg} between background daemons</div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Unix sockets</span>
          </div>
          <div className="stat-figure">{counts.unix}</div>
          <div className="stat-detail">Local domain socket peers</div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Loopback TCP</span>
          </div>
          <div className="stat-figure">{counts.tcp}</div>
          <div className="stat-detail">127.0.0.1 and local RPC ports</div>
        </div>

        <div className="stat-card">
          <div className="stat-label-row">
            <span>Pipes and IPC workers</span>
          </div>
          <div className="stat-figure">{counts.pipe}</div>
          <div className="stat-detail">Stdio pipes and worker jobservers</div>
        </div>
      </section>

      <section className="card" aria-label="Inter-process communication channels">
        <div className="toolbar-row spacing-bottom-16">
          <div className="search-box">
            <Search size={15} strokeWidth={1.5} aria-hidden="true" />
            <input
              type="text"
              className="search-input"
              placeholder="Filter by process, PID, or socket path"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter IPC channels"
            />
            {query && (
              <button
                type="button"
                className="sort-btn"
                onClick={() => setQuery('')}
                aria-label="Clear filter"
              >
                <X size={14} strokeWidth={1.5} />
              </button>
            )}
          </div>

          <div className="filter-group">
            <div className="segmented" role="group" aria-label="Channel transport">
              {(
                [
                  ['all', 'All'],
                  ['unix_socket', 'Unix'],
                  ['loopback_tcp', 'Loopback TCP'],
                  ['pipe', 'Pipe'],
                  ['parent_ipc', 'Parent IPC'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="seg-btn"
                  aria-pressed={typeFilter === id}
                  onClick={() => setTypeFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="btn"
              aria-pressed={backgroundOnly}
              onClick={() => setBackgroundOnly((v) => !v)}
            >
              {backgroundOnly ? 'Background only: on' : 'Background only'}
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Source process</th>
                <th>Peer process</th>
                <th>Transport</th>
                <th>Endpoint</th>
                <th className="num">Sockets</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5}>
                    <div className="empty-state">
                      No matching inter-process channels observed in the current scan
                    </div>
                  </td>
                </tr>
              ) : (
                filtered.map((ch) => (
                  <tr key={ch.id} onClick={() => onInspectPid(ch.sourcePid)}>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectPid(ch.sourcePid);
                        }}
                      >
                        {ch.sourceName}
                      </button>
                      <span className="proc-group mono"> PID {ch.sourcePid}</span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectPid(ch.targetPid);
                        }}
                      >
                        {ch.targetName}
                      </button>
                      <span className="proc-group mono"> PID {ch.targetPid}</span>
                    </td>
                    <td>
                      <span className="quiet-tag">{formatChannelType(ch.channelType)}</span>
                    </td>
                    <td className="mono">{ch.endpoint}</td>
                    <td className="num">{ch.connectionCount}</td>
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
