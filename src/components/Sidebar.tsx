import {
  Activity,
  AlertTriangle,
  Clock,
  Cpu,
  GitFork,
  Share2,
} from 'lucide-react';
import type { HostSummary, NavSection, RuntimeSource } from '../types/telemetry';
import { formatBytes, formatDuration } from '../lib/format';
import { BrandMark } from './BrandMark';

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  processCount: number;
  ipcCount: number;
  unackAnomalies: number;
  host: HostSummary;
  paused: boolean;
  runtimeSource: RuntimeSource;
}

interface NavItemDef {
  id: NavSection;
  label: string;
  shortcut: string;
  icon: typeof Activity;
  group: 'monitor' | 'diagnostics';
}

const NAV_ITEMS: NavItemDef[] = [
  { id: 'overview', label: 'Overview', shortcut: '1', icon: Activity, group: 'monitor' },
  { id: 'processes', label: 'Processes', shortcut: '2', icon: Cpu, group: 'monitor' },
  { id: 'topology', label: 'Process graph', shortcut: '3', icon: GitFork, group: 'monitor' },
  { id: 'channels', label: 'IPC channels', shortcut: '4', icon: Share2, group: 'diagnostics' },
  { id: 'timeline', label: 'Timeline', shortcut: '5', icon: Clock, group: 'diagnostics' },
  { id: 'anomalies', label: 'Anomalies', shortcut: '6', icon: AlertTriangle, group: 'diagnostics' },
];

export function Sidebar({
  active,
  onSelect,
  processCount,
  ipcCount,
  unackAnomalies,
  host,
  paused,
  runtimeSource,
}: SidebarProps) {
  const renderItem = (item: NavItemDef) => {
    const Icon = item.icon;
    const isActive = active === item.id;

    let countLabel: string | null = null;
    let isAlertCount = false;
    if (item.id === 'processes') countLabel = String(processCount);
    if (item.id === 'channels') countLabel = String(ipcCount);
    if (item.id === 'anomalies' && unackAnomalies > 0) {
      countLabel = String(unackAnomalies);
      isAlertCount = true;
    }

    return (
      <button
        key={item.id}
        type="button"
        className="nav-item"
        aria-current={isActive ? 'page' : undefined}
        onClick={() => onSelect(item.id)}
      >
        <span className="nav-icon" aria-hidden="true">
          <Icon size={16} strokeWidth={1.5} />
        </span>
        <span>{item.label}</span>
        <span className="nav-meta">
          {countLabel !== null && (
            <span className={isAlertCount ? 'nav-count nav-count-alert' : 'nav-count'}>
              {countLabel}
            </span>
          )}
          <kbd className="keycap">{item.shortcut}</kbd>
        </span>
      </button>
    );
  };

  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="brand-row">
        <BrandMark size={22} />
        <span className="brand-wordmark">Sightglass</span>
        <span className="brand-badge">
          {runtimeSource === 'tauri' ? '0.1' : 'Preview'}
        </span>
      </div>

      <div className="nav-section-label">System</div>
      <nav className="nav-list" aria-label="System views">
        {NAV_ITEMS.filter((i) => i.group === 'monitor').map(renderItem)}
      </nav>

      <div className="nav-section-label">Diagnostics</div>
      <nav className="nav-list" aria-label="Diagnostic views">
        {NAV_ITEMS.filter((i) => i.group === 'diagnostics').map(renderItem)}
      </nav>

      <div className="sidebar-footer">
        <div className="host-card">
          <div className="host-name-row">
            <span className="host-name" title={host.hostname}>
              {host.hostname}
            </span>
            <span
              className={paused ? 'datum-dot datum-dot-paused' : 'datum-dot'}
              title={paused ? 'Sampling paused' : 'Live telemetry stream'}
            />
          </div>
          <div className="host-sub">
            <span>
              {host.osName} {host.osVersion}
            </span>
            <span className="mono">{host.arch}</span>
          </div>
          <div className="host-sub mono">
            <span>{host.logicalCores} cores</span>
            <span>{formatBytes(host.totalMemoryBytes)}</span>
          </div>
          <div className="host-sub">
            <span>Uptime</span>
            <span className="mono">{formatDuration(host.uptimeSecs)}</span>
          </div>
        </div>
      </div>
    </aside>
  );
}
