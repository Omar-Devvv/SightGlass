import { Download, Moon, Pause, Play, Sun } from 'lucide-react';
import type { NavSection, RuntimeSource } from '../types/telemetry';
import { formatClock } from '../lib/format';

interface TopBarProps {
  section: NavSection;
  lastUpdatedMs: number;
  samplingIntervalMs: number;
  paused: boolean;
  theme: 'dark' | 'light';
  runtimeSource: RuntimeSource;
  onIntervalChange: (ms: number) => void;
  onTogglePause: () => void;
  onToggleTheme: () => void;
  onExport: () => void;
}

const SECTION_TITLES: Record<NavSection, string> = {
  overview: 'Overview',
  processes: 'Processes',
  topology: 'Process graph',
  channels: 'IPC channels',
  timeline: 'Timeline',
  anomalies: 'Anomalies',
};

const INTERVALS = [
  { label: '0.5s', ms: 500 },
  { label: '1s', ms: 1000 },
  { label: '2s', ms: 2000 },
  { label: '5s', ms: 5000 },
];

export function TopBar({
  section,
  lastUpdatedMs,
  samplingIntervalMs,
  paused,
  theme,
  runtimeSource,
  onIntervalChange,
  onTogglePause,
  onToggleTheme,
  onExport,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <h1 className="page-title">{SECTION_TITLES[section]}</h1>
        <span className="status-inline">
          <span className={paused ? 'datum-dot datum-dot-paused' : 'datum-dot'} />
          <span>
            {paused
              ? 'Paused'
              : runtimeSource === 'tauri'
                ? 'Live stream'
                : 'Preview sample'}
          </span>
          <span className="mono">{formatClock(lastUpdatedMs)}</span>
        </span>
      </div>

      <div className="topbar-controls">
        <div className="segmented" role="group" aria-label="Sampling interval">
          {INTERVALS.map((opt) => (
            <button
              key={opt.ms}
              type="button"
              className="seg-btn"
              aria-pressed={samplingIntervalMs === opt.ms}
              onClick={() => onIntervalChange(opt.ms)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn"
          onClick={onTogglePause}
          aria-pressed={paused}
        >
          {paused ? <Play size={15} strokeWidth={1.5} /> : <Pause size={15} strokeWidth={1.5} />}
          <span>{paused ? 'Resume' : 'Pause'}</span>
        </button>

        <button
          type="button"
          className="btn"
          onClick={onExport}
          title="Export current diagnostics snapshot as JSON"
        >
          <Download size={15} strokeWidth={1.5} />
          <span>Export JSON</span>
        </button>

        <button
          type="button"
          className="btn btn-icon"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? (
            <Sun size={16} strokeWidth={1.5} />
          ) : (
            <Moon size={16} strokeWidth={1.5} />
          )}
        </button>
      </div>
    </header>
  );
}
