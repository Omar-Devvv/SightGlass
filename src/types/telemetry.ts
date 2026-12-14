export interface HostSummary {
  hostname: string;
  osName: string;
  osVersion: string;
  kernelVersion: string;
  arch: string;
  physicalCores: number;
  logicalCores: number;
  totalMemoryBytes: number;
  totalSwapBytes: number;
  uptimeSecs: number;
}

export interface CpuMetrics {
  totalUsagePct: number;
  perCorePct: number[];
  loadAvg1m: number;
  loadAvg5m: number;
  loadAvg15m: number;
}

export interface MemoryMetrics {
  usedBytes: number;
  availableBytes: number;
  totalBytes: number;
  swapUsedBytes: number;
  swapTotalBytes: number;
  pressurePct: number;
}

export interface VolumeInfo {
  name: string;
  mountPoint: string;
  fsType: string;
  availableBytes: number;
  totalBytes: number;
}

export interface DiskMetrics {
  readBytesPerSec: number;
  writeBytesPerSec: number;
  totalReadBytes: number;
  totalWriteBytes: number;
  volumes: VolumeInfo[];
}

export interface InterfaceTraffic {
  name: string;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  totalRxBytes: number;
  totalTxBytes: number;
}

export interface NetworkMetrics {
  rxBytesPerSec: number;
  txBytesPerSec: number;
  totalRxBytes: number;
  totalTxBytes: number;
  activeInterfaces: InterfaceTraffic[];
}

export interface ProcessEntry {
  pid: number;
  ppid: number | null;
  name: string;
  appGroup: string;
  executablePath: string;
  cmdPreview: string;
  status: string;
  cpuPct: number;
  memoryBytes: number;
  virtualBytes: number;
  diskReadBps: number;
  diskWriteBps: number;
  runTimeSecs: number;
  childrenCount: number;
  isBackground: boolean;
  isProtected: boolean;
  anomalyScore: number;
}

export interface AppConsumer {
  appName: string;
  leadPid: number;
  processCount: number;
  totalCpuPct: number;
  totalMemoryBytes: number;
  totalDiskBps: number;
  ipcLinkCount: number;
  slowdownImpactScore: number;
  primaryReason: string | null;
}

export interface IpcChannel {
  id: string;
  sourcePid: number;
  sourceName: string;
  targetPid: number;
  targetName: string;
  channelType: 'unix_socket' | 'loopback_tcp' | 'pipe' | 'parent_ipc' | string;
  endpoint: string;
  connectionCount: number;
  isBackgroundPair: boolean;
}

export interface AnomalyEvent {
  id: string;
  timestampMs: number;
  severity: 'warning' | 'critical' | string;
  category:
    | 'cpu_spike'
    | 'memory_growth'
    | 'disk_thrash'
    | 'process_burst'
    | 'system_contention'
    | string;
  pid: number | null;
  processName: string;
  appGroup: string;
  metricLabel: string;
  baselineValue: number;
  observedValue: number;
  zScore: number;
  summary: string;
  acknowledged: boolean;
}

export interface SlowdownCulprit {
  appName: string;
  leadPid: number;
  processCount: number;
  impactScore: number;
  cpuPct: number;
  memoryBytes: number;
  diskBps: number;
  sustainedSecs: number;
  explanation: string;
}

export interface SlowdownAssessment {
  contentionScore: number;
  state: 'nominal' | 'elevated' | 'degraded' | string;
  headline: string;
  cpuPressurePct: number;
  memoryPressurePct: number;
  ioPressurePct: number;
  culprits: SlowdownCulprit[];
}

export interface SlowdownIncident {
  id: string;
  startedAtMs: number;
  peakAtMs: number;
  peakScore: number;
  leadApp: string;
  leadPid: number;
  explanation: string;
}

export interface TimelinePoint {
  timestampMs: number;
  cpuPct: number;
  memoryPct: number;
  memoryUsedBytes: number;
  diskBps: number;
  netBps: number;
  contentionScore: number;
  processCount: number;
  topAppName: string;
  topAppCpuPct: number;
}

export interface TimelineResponse {
  rangeMinutes: number;
  points: TimelinePoint[];
  anomalies: AnomalyEvent[];
  incidents: SlowdownIncident[];
}

export interface ProcessMetricSample {
  timestampMs: number;
  cpuPct: number;
  memoryBytes: number;
  diskBps: number;
}

export interface ProcessSummary {
  pid: number;
  name: string;
  appGroup: string;
  cpuPct: number;
  memoryBytes: number;
}

export interface ProcessDetail {
  process: ProcessEntry;
  parent: ProcessSummary | null;
  children: ProcessSummary[];
  ipcChannels: IpcChannel[];
  recentAnomalies: AnomalyEvent[];
  history: ProcessMetricSample[];
}

export interface SystemSnapshot {
  timestampMs: number;
  samplingIntervalMs: number;
  host: HostSummary;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  disk: DiskMetrics;
  network: NetworkMetrics;
  processes: ProcessEntry[];
  apps: AppConsumer[];
  ipcChannels: IpcChannel[];
  anomalies: AnomalyEvent[];
  slowdown: SlowdownAssessment;
}

export type NavSection =
  | 'overview'
  | 'processes'
  | 'topology'
  | 'channels'
  | 'timeline'
  | 'anomalies';

export type RuntimeSource = 'tauri' | 'preview';
