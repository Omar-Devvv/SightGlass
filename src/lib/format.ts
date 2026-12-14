const KIB = 1024;
const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;

export function formatPercent(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  return `${safe.toFixed(1)}%`;
}

export function formatBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safe >= GIB) return `${(safe / GIB).toFixed(1)} GB`;
  if (safe >= MIB) return `${(safe / MIB).toFixed(1)} MB`;
  if (safe >= KIB) return `${(safe / KIB).toFixed(0)} KB`;
  return `${Math.round(safe)} B`;
}

export function formatRate(bytesPerSec: number): string {
  const safe = Number.isFinite(bytesPerSec) ? Math.max(0, bytesPerSec) : 0;
  if (safe >= GIB) return `${(safe / GIB).toFixed(1)} GB/s`;
  if (safe >= MIB) return `${(safe / MIB).toFixed(1)} MB/s`;
  if (safe >= KIB) return `${(safe / KIB).toFixed(0)} KB/s`;
  return `${Math.round(safe)} B/s`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatClock(timestampMs: number): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatRelativeTime(timestampMs: number, nowMs: number): string {
  const delta = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (delta < 5) return 'Just now';
  if (delta < 60) return `${delta}s ago`;
  const mins = Math.floor(delta / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ago`;
}

export function formatChannelType(type: string): string {
  switch (type) {
    case 'unix_socket':
      return 'Unix socket';
    case 'loopback_tcp':
      return 'Loopback TCP';
    case 'pipe':
      return 'Pipe';
    case 'parent_ipc':
      return 'Parent IPC';
    default:
      return type;
  }
}

export function formatCategoryLabel(category: string): string {
  switch (category) {
    case 'cpu_spike':
      return 'CPU spike';
    case 'memory_growth':
      return 'Memory growth';
    case 'disk_thrash':
      return 'Disk thrash';
    case 'process_burst':
      return 'Process burst';
    case 'system_contention':
      return 'System contention';
    default:
      return category;
  }
}
