import { Download, Moon, Pause, Play, Sun } from 'lucide-react';
import type { NavSection } from '../types/telemetry';
import { BrandMark } from './BrandMark';

interface TopBarProps {
  section: NavSection;
  onSelect: (section: NavSection) => void;
  processCount: number;
  ipcCount: number;
  unackAnomalies: number;
  samplingIntervalMs: number;
  paused: boolean;
  theme: 'dark' | 'light';
  onIntervalChange: (ms: number) => void;
  onTogglePause: () => void;
  onToggleTheme: () => void;
  onExport: () => void;
}

const TABS: Array<{ id: NavSection; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'processes', label: 'Processes' },
  { id: 'topology', label: 'Graph' },
  { id: 'channels', label: 'IPC' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'anomalies', label: 'Anomalies' },
];

const INTERVALS = [
  { label: '0.5s', ms: 500 },
  { label: '1s', ms: 1000 },
  { label: '2s', ms: 2000 },
  { label: '5s', ms: 5000 },
];

export function TopBar({
  section,
  onSelect,
  processCount,
  ipcCount,
  unackAnomalies,
  samplingIntervalMs,
  paused,
  theme,
  onIntervalChange,
  onTogglePause,
  onToggleTheme,
  onExport,
}: TopBarProps) {
  return (
    <header className="win-toolbar">
      <div className="win-toolbar-left">
        <div className="brand-lockup">
          <BrandMark size={19} />
          <span className="brand-name">Sightglass</span>
        </div>

        <nav className="win-tabs" aria-label="Workspace views">
          {TABS.map((tab) => {
            const isActive = section === tab.id;
            let count: string | null = null;
            let crit = false;
            if (tab.id === 'processes') count = String(processCount);
            if (tab.id === 'channels') count = String(ipcCount);
            if (tab.id === 'anomalies' && unackAnomalies > 0) {
              count = String(unackAnomalies);
              crit = true;
            }
            return (
              <button
                key={tab.id}
                type="button"
                className="win-tab"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelect(tab.id)}
              >
                <span>{tab.label}</span>
                {count !== null && (
                  <span className={crit ? 'tab-count tab-count-crit' : 'tab-count'}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="win-toolbar-right">
        <div className="cadence-strip" role="group" aria-label="Sampling cadence">
          {INTERVALS.map((opt) => (
            <button
              key={opt.ms}
              type="button"
              className="cadence-btn"
              aria-pressed={samplingIntervalMs === opt.ms}
              onClick={() => onIntervalChange(opt.ms)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="tool-btn"
          onClick={onTogglePause}
          aria-pressed={paused}
        >
          {paused ? <Play size={13} strokeWidth={1.75} /> : <Pause size={13} strokeWidth={1.75} />}
          <span>{paused ? 'Resume' : 'Pause'}</span>
        </button>

        <button
          type="button"
          className="tool-btn"
          onClick={onExport}
          title="Export diagnostics JSON"
        >
          <Download size={13} strokeWidth={1.75} />
          <span>Export</span>
        </button>

        <button
          type="button"
          className="tool-btn tool-btn-icon"
          onClick={onToggleTheme}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
        >
          {theme === 'light' ? (
            <Moon size={14} strokeWidth={1.6} />
          ) : (
            <Sun size={14} strokeWidth={1.6} />
          )}
        </button>
      </div>
    </header>
  );
}
