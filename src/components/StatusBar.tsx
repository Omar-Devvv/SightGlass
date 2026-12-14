import type { HostSummary, RuntimeSource } from '../types/telemetry';
import { formatBytes, formatClock, formatDuration } from '../lib/format';

interface StatusBarProps {
  host: HostSummary;
  processCount: number;
  ipcCount: number;
  lastUpdatedMs: number;
  paused: boolean;
  runtimeSource: RuntimeSource;
}

export function StatusBar({
  host,
  processCount,
  ipcCount,
  lastUpdatedMs,
  paused,
  runtimeSource,
}: StatusBarProps) {
  return (
    <footer className="win-statusbar" aria-label="System status">
      <div className="status-group">
        <span className="status-pair">
          <span className={paused ? 'dot dot-paused' : 'dot dot-live'} />
          <span className="mono">{host.hostname}</span>
        </span>
        <span>
          {host.osName} {host.osVersion} ({host.arch})
        </span>
        <span className="mono">
          {host.logicalCores} cores, {formatBytes(host.totalMemoryBytes)}
        </span>
        <span className="mono">Uptime {formatDuration(host.uptimeSecs)}</span>
      </div>

      <div className="status-group mono">
        <span>{runtimeSource === 'tauri' ? 'SQLite WAL' : 'Browser preview'}</span>
        <span>{processCount} processes</span>
        <span>{ipcCount} IPC</span>
        <span>{formatClock(lastUpdatedMs)}</span>
      </div>
    </footer>
  );
}
