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

  return (
    <>
      <div className="sub-toolbar">
        <div className="pane-bar-group">
          <div className="search-field">
            <Search size={13} strokeWidth={1.6} aria-hidden="true" />
            <input
              type="text"
              placeholder="Filter process, PID, or socket path"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter IPC channels"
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
          <span className="pane-bar-meta">{filtered.length} channels</span>
        </div>

        <div className="inline-actions">
          <div className="cadence-strip" role="group" aria-label="Transport filter">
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
                className="cadence-btn"
                aria-pressed={typeFilter === id}
                onClick={() => setTypeFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="tool-btn"
            aria-pressed={backgroundOnly}
            onClick={() => setBackgroundOnly((v) => !v)}
          >
            {backgroundOnly ? 'Background only: on' : 'Background only'}
          </button>
        </div>
      </div>

      <div className="pane-scroll">
        <table className="dense-table">
          <thead>
            <tr>
              <th>Source</th>
              <th>Peer</th>
              <th>Transport</th>
              <th>Endpoint</th>
              <th className="num">Sockets</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5}>
                  <div className="empty-row">No matching inter-process channels</div>
                </td>
              </tr>
            ) : (
              filtered.map((ch) => (
                <tr key={ch.id} onClick={() => onInspectPid(ch.sourcePid)}>
                  <td>
                    <button
                      type="button"
                      className="text-action"
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectPid(ch.sourcePid);
                      }}
                    >
                      {ch.sourceName}
                    </button>
                    <span className="name-secondary mono"> {ch.sourcePid}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="text-action"
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectPid(ch.targetPid);
                      }}
                    >
                      {ch.targetName}
                    </button>
                    <span className="name-secondary mono"> {ch.targetPid}</span>
                  </td>
                  <td>
                    <span className="mono-badge">{formatChannelType(ch.channelType)}</span>
                  </td>
                  <td className="mono">{ch.endpoint}</td>
                  <td className="num">{ch.connectionCount}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
