import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AnomalyEvent,
  IpcChannel,
  ProcessDetail,
  ProcessEntry,
  RuntimeSource,
  SystemSnapshot,
  TimelinePoint,
  TimelineResponse,
} from '../types/telemetry';

export function detectRuntimeSource(): RuntimeSource {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    return 'tauri';
  }
  return 'preview';
}

// ---------------------------------------------------------------------------
// Realistic browser-only preview telemetry engine (used ONLY when opened in a
// regular browser outside Tauri; desktop builds always read live Rust OS APIs).
// ---------------------------------------------------------------------------

class BrowserPreviewEngine {
  private tickCount = 0;
  private samplingIntervalMs = 1000;
  private history: TimelinePoint[] = [];
  private anomalies: AnomalyEvent[] = [];
  private killedPids = new Set<number>();

  constructor() {
    const now = Date.now();
    // Seed 90 realistic historical points so Timeline & charts are immediately inspectable
    for (let i = 90; i >= 1; i--) {
      const ts = now - i * 2000;
      const wave = Math.sin(i * 0.14) * 11 + Math.cos(i * 0.05) * 6;
      const spike = i >= 26 && i <= 34 ? 36 : 0;
      const cpu = Math.min(96, Math.max(8, 28 + wave + spike));
      const mem = Math.min(88, Math.max(48, 59 + Math.sin(i * 0.04) * 4 + (spike > 0 ? 7 : 0)));
      const disk = Math.round((12 + Math.abs(Math.sin(i * 0.21)) * 28 + (spike > 0 ? 62 : 0)) * 1024 * 1024);
      const net = Math.round((1.4 + Math.abs(Math.cos(i * 0.19)) * 6.8) * 1024 * 1024);
      const contention = Math.min(95, cpu * 0.55 + mem * 0.35 + (spike > 0 ? 18 : 0));
      this.history.push({
        timestampMs: ts,
        cpuPct: Number(cpu.toFixed(1)),
        memoryPct: Number(mem.toFixed(1)),
        memoryUsedBytes: Math.round((mem / 100) * 32 * 1024 * 1024 * 1024),
        diskBps: disk,
        netBps: net,
        contentionScore: Number(contention.toFixed(1)),
        processCount: 284 + (i % 7),
        topAppName: spike > 0 ? 'Rust Toolchain' : 'Google Chrome',
        topAppCpuPct: Number((spike > 0 ? 186.4 : 44.2).toFixed(1)),
      });
    }

    this.anomalies = [
      {
        id: '9f84b2c1-3d21-4d70-9c44-420e61c8c101',
        timestampMs: now - 58_000,
        severity: 'critical',
        category: 'cpu_spike',
        pid: 4821,
        processName: 'rustc',
        appGroup: 'Rust Toolchain',
        metricLabel: 'CPU usage',
        baselineValue: 14.2,
        observedValue: 184.6,
        zScore: 5.42,
        summary: 'rustc jumped to 184.6% CPU (baseline 14.2%)',
        acknowledged: false,
      },
      {
        id: '4a61e8b2-7e12-4091-81a0-52f8c7a89a02',
        timestampMs: now - 142_000,
        severity: 'warning',
        category: 'memory_growth',
        pid: 2418,
        processName: 'Google Chrome Helper (Renderer)',
        appGroup: 'Google Chrome',
        metricLabel: 'Memory RSS (MB)',
        baselineValue: 812.0,
        observedValue: 1148.4,
        zScore: 3.18,
        summary: 'Google Chrome Helper (Renderer) allocated +336 MB over trailing window (now 1148 MB)',
        acknowledged: false,
      },
      {
        id: 'c02f9417-b58a-4e8e-b39d-66f1be231003',
        timestampMs: now - 310_000,
        severity: 'warning',
        category: 'disk_thrash',
        pid: 912,
        processName: 'mds_stores',
        appGroup: 'Spotlight',
        metricLabel: 'Disk I/O (MB/s)',
        baselineValue: 4.8,
        observedValue: 74.2,
        zScore: 3.65,
        summary: 'mds_stores sustained 74.2 MB/s disk I/O (baseline 4.8 MB/s)',
        acknowledged: true,
      },
    ];
  }

  setIntervalMs(ms: number) {
    this.samplingIntervalMs = Math.max(500, Math.min(10000, ms));
    return this.samplingIntervalMs;
  }

  acknowledge(id: string): boolean {
    const item = this.anomalies.find((a) => a.id === id);
    if (!item) return false;
    item.acknowledged = true;
    return true;
  }

  terminate(pid: number): string {
    if (pid <= 1 || pid === 104) {
      throw new Error('Refusing to terminate protected system process.');
    }
    this.killedPids.add(pid);
    return `Sent termination signal to PID ${pid}.`;
  }

  sample(): SystemSnapshot {
    this.tickCount += 1;
    const now = Date.now();
    const t = this.tickCount;
    const jitter = (seed: number, amp: number) =>
      Number((Math.sin(t * 0.45 + seed) * amp + Math.cos(t * 0.23 + seed * 1.7) * (amp * 0.45)).toFixed(1));

    const totalMem = 32 * 1024 * 1024 * 1024;
    const usedMem = Math.round((19.2 + Math.sin(t * 0.08) * 0.45) * 1024 * 1024 * 1024);

    const baseProcesses: ProcessEntry[] = [
      {
        pid: 1,
        ppid: null,
        name: 'launchd',
        appGroup: 'System',
        executablePath: '/sbin/launchd',
        cmdPreview: '/sbin/launchd',
        status: 'Run',
        cpuPct: 0.4,
        memoryBytes: 38 * 1024 * 1024,
        virtualBytes: 410 * 1024 * 1024,
        diskReadBps: 120_000,
        diskWriteBps: 64_000,
        runTimeSecs: 382_400 + t,
        childrenCount: 11,
        isBackground: true,
        isProtected: true,
        anomalyScore: 0,
      },
      {
        pid: 104,
        ppid: 1,
        name: 'WindowServer',
        appGroup: 'WindowServer',
        executablePath: '/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer',
        cmdPreview: 'WindowServer -daemon',
        status: 'Run',
        cpuPct: Math.max(4, Number((14.8 + jitter(1, 3.2)).toFixed(1))),
        memoryBytes: 1_180 * 1024 * 1024,
        virtualBytes: 5_400 * 1024 * 1024,
        diskReadBps: 0,
        diskWriteBps: 210_000,
        runTimeSecs: 382_350 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: true,
        anomalyScore: 11,
      },
      {
        pid: 4102,
        ppid: 1,
        name: 'cargo',
        appGroup: 'Rust Toolchain',
        executablePath: '/opt/homebrew/bin/cargo',
        cmdPreview: 'cargo build --release --workspace',
        status: 'Run',
        cpuPct: Math.max(2, Number((11.4 + jitter(2, 4.1)).toFixed(1))),
        memoryBytes: 312 * 1024 * 1024,
        virtualBytes: 1_024 * 1024 * 1024,
        diskReadBps: 8_400_000,
        diskWriteBps: 4_200_000,
        runTimeSecs: 164 + t,
        childrenCount: 2,
        isBackground: false,
        isProtected: false,
        anomalyScore: 22,
      },
      {
        pid: 4821,
        ppid: 4102,
        name: 'rustc',
        appGroup: 'Rust Toolchain',
        executablePath: '/opt/homebrew/bin/rustc',
        cmdPreview: 'rustc --crate-name sightglass_lib --edition=2021 -C opt-level=s',
        status: 'Run',
        cpuPct: Math.max(18, Number((118.4 + jitter(3, 24.0)).toFixed(1))),
        memoryBytes: 2_340 * 1024 * 1024,
        virtualBytes: 6_100 * 1024 * 1024,
        diskReadBps: 18_200_000,
        diskWriteBps: 26_400_000,
        runTimeSecs: 88 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 76,
      },
      {
        pid: 4829,
        ppid: 4102,
        name: 'rust-analyzer',
        appGroup: 'Rust Toolchain',
        executablePath: '/opt/homebrew/bin/rust-analyzer',
        cmdPreview: 'rust-analyzer --log-file /tmp/ra.log',
        status: 'Run',
        cpuPct: Math.max(6, Number((28.6 + jitter(4, 7.5)).toFixed(1))),
        memoryBytes: 1_890 * 1024 * 1024,
        virtualBytes: 4_200 * 1024 * 1024,
        diskReadBps: 3_100_000,
        diskWriteBps: 820_000,
        runTimeSecs: 7_420 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 28,
      },
      {
        pid: 2100,
        ppid: 1,
        name: 'Google Chrome',
        appGroup: 'Google Chrome',
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        cmdPreview: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        status: 'Run',
        cpuPct: Math.max(3, Number((12.2 + jitter(5, 3.0)).toFixed(1))),
        memoryBytes: 764 * 1024 * 1024,
        virtualBytes: 4_120 * 1024 * 1024,
        diskReadBps: 1_600_000,
        diskWriteBps: 2_400_000,
        runTimeSecs: 28_400 + t,
        childrenCount: 3,
        isBackground: false,
        isProtected: false,
        anomalyScore: 14,
      },
      {
        pid: 2418,
        ppid: 2100,
        name: 'Google Chrome Helper (Renderer)',
        appGroup: 'Google Chrome',
        executablePath: '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper',
        cmdPreview: 'Google Chrome Helper --type=renderer --field-trial-handle=3',
        status: 'Run',
        cpuPct: Math.max(5, Number((34.2 + jitter(6, 9.2)).toFixed(1))),
        memoryBytes: 2_480 * 1024 * 1024,
        virtualBytes: 8_920 * 1024 * 1024,
        diskReadBps: 940_000,
        diskWriteBps: 1_240_000,
        runTimeSecs: 14_210 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 58,
      },
      {
        pid: 2425,
        ppid: 2100,
        name: 'Google Chrome Helper (GPU)',
        appGroup: 'Google Chrome',
        executablePath: '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper',
        cmdPreview: 'Google Chrome Helper --type=gpu-process',
        status: 'Run',
        cpuPct: Math.max(2, Number((16.1 + jitter(7, 4.4)).toFixed(1))),
        memoryBytes: 980 * 1024 * 1024,
        virtualBytes: 4_120 * 1024 * 1024,
        diskReadBps: 140_000,
        diskWriteBps: 310_000,
        runTimeSecs: 28_380 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 16,
      },
      {
        pid: 2431,
        ppid: 2100,
        name: 'Google Chrome Helper (Network)',
        appGroup: 'Google Chrome',
        executablePath: '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper',
        cmdPreview: 'Google Chrome Helper --type=utility --utility-sub-type=network.mojom.NetworkService',
        status: 'Run',
        cpuPct: Math.max(1, Number((5.8 + jitter(8, 2.0)).toFixed(1))),
        memoryBytes: 342 * 1024 * 1024,
        virtualBytes: 1_820 * 1024 * 1024,
        diskReadBps: 880_000,
        diskWriteBps: 1_450_000,
        runTimeSecs: 28_375 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 8,
      },
      {
        pid: 3180,
        ppid: 1,
        name: 'Code',
        appGroup: 'Visual Studio Code',
        executablePath: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
        cmdPreview: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
        status: 'Run',
        cpuPct: Math.max(2, Number((8.4 + jitter(9, 2.5)).toFixed(1))),
        memoryBytes: 640 * 1024 * 1024,
        virtualBytes: 3_210 * 1024 * 1024,
        diskReadBps: 510_000,
        diskWriteBps: 620_000,
        runTimeSecs: 41_900 + t,
        childrenCount: 2,
        isBackground: false,
        isProtected: false,
        anomalyScore: 5,
      },
      {
        pid: 3204,
        ppid: 3180,
        name: 'Code Helper (Plugin)',
        appGroup: 'Visual Studio Code',
        executablePath: '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)',
        cmdPreview: 'Code Helper --type=extensionHost --auth=[REDACTED]',
        status: 'Run',
        cpuPct: Math.max(2, Number((14.6 + jitter(10, 4.2)).toFixed(1))),
        memoryBytes: 1_240 * 1024 * 1024,
        virtualBytes: 4_850 * 1024 * 1024,
        diskReadBps: 1_120_000,
        diskWriteBps: 420_000,
        runTimeSecs: 41_820 + t,
        childrenCount: 1,
        isBackground: true,
        isProtected: false,
        anomalyScore: 19,
      },
      {
        pid: 3260,
        ppid: 3204,
        name: 'tsserver',
        appGroup: 'Node.js',
        executablePath: '/opt/homebrew/bin/node',
        cmdPreview: 'node tsserver.js --useInferredProjectPerProjectRoot',
        status: 'Run',
        cpuPct: Math.max(1, Number((9.2 + jitter(11, 3.1)).toFixed(1))),
        memoryBytes: 810 * 1024 * 1024,
        virtualBytes: 2_900 * 1024 * 1024,
        diskReadBps: 620_000,
        diskWriteBps: 180_000,
        runTimeSecs: 19_100 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 12,
      },
      {
        pid: 1620,
        ppid: 1,
        name: 'postgres',
        appGroup: 'PostgreSQL',
        executablePath: '/opt/homebrew/opt/postgresql@16/bin/postgres',
        cmdPreview: 'postgres -D /opt/homebrew/var/postgresql@16',
        status: 'Sleep',
        cpuPct: Math.max(0.4, Number((3.6 + jitter(12, 1.4)).toFixed(1))),
        memoryBytes: 486 * 1024 * 1024,
        virtualBytes: 1_420 * 1024 * 1024,
        diskReadBps: 2_100_000,
        diskWriteBps: 3_400_000,
        runTimeSecs: 142_800 + t,
        childrenCount: 1,
        isBackground: true,
        isProtected: false,
        anomalyScore: 4,
      },
      {
        pid: 1644,
        ppid: 1620,
        name: 'postgres (walwriter)',
        appGroup: 'PostgreSQL',
        executablePath: '/opt/homebrew/opt/postgresql@16/bin/postgres',
        cmdPreview: 'postgres: walwriter',
        status: 'Sleep',
        cpuPct: Math.max(0.2, Number((1.4 + jitter(13, 0.7)).toFixed(1))),
        memoryBytes: 148 * 1024 * 1024,
        virtualBytes: 640 * 1024 * 1024,
        diskReadBps: 420_000,
        diskWriteBps: 2_840_000,
        runTimeSecs: 142_795 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 2,
      },
      {
        pid: 912,
        ppid: 1,
        name: 'mds_stores',
        appGroup: 'Spotlight',
        executablePath: '/System/Library/Frameworks/CoreServices.framework/Frameworks/Metadata.framework/Versions/A/Support/mds_stores',
        cmdPreview: 'mds_stores',
        status: 'Run',
        cpuPct: Math.max(1, Number((8.1 + jitter(14, 3.8)).toFixed(1))),
        memoryBytes: 620 * 1024 * 1024,
        virtualBytes: 2_410 * 1024 * 1024,
        diskReadBps: 11_400_000,
        diskWriteBps: 6_800_000,
        runTimeSecs: 382_300 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 34,
      },
      {
        pid: 5110,
        ppid: 1,
        name: 'api-gateway',
        appGroup: 'Node.js',
        executablePath: '/opt/homebrew/bin/node',
        cmdPreview: 'node dist/server.js --port 8080 --db-url postgres://[REDACTED]@127.0.0.1:5432/dev',
        status: 'Run',
        cpuPct: Math.max(1, Number((6.4 + jitter(15, 2.2)).toFixed(1))),
        memoryBytes: 294 * 1024 * 1024,
        virtualBytes: 1_240 * 1024 * 1024,
        diskReadBps: 180_000,
        diskWriteBps: 240_000,
        runTimeSecs: 6_140 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 7,
      },
      {
        pid: 880,
        ppid: 1,
        name: 'dockerd',
        appGroup: 'Docker',
        executablePath: '/Applications/Docker.app/Contents/Resources/bin/com.docker.backend',
        cmdPreview: 'com.docker.backend --socket /var/run/docker.sock',
        status: 'Sleep',
        cpuPct: Math.max(1, Number((4.9 + jitter(16, 1.5)).toFixed(1))),
        memoryBytes: 1_420 * 1024 * 1024,
        virtualBytes: 5_100 * 1024 * 1024,
        diskReadBps: 1_850_000,
        diskWriteBps: 1_420_000,
        runTimeSecs: 118_400 + t,
        childrenCount: 0,
        isBackground: true,
        isProtected: false,
        anomalyScore: 9,
      },
    ].filter((p) => !this.killedPids.has(p.pid));

    const ipcChannels: IpcChannel[] = [
      {
        id: 'ipc-tcp-pg-api',
        sourcePid: 5110,
        sourceName: 'api-gateway',
        targetPid: 1620,
        targetName: 'postgres',
        channelType: 'loopback_tcp',
        endpoint: '127.0.0.1:5432',
        connectionCount: 6,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-code-ra',
        sourcePid: 3204,
        sourceName: 'Code Helper (Plugin)',
        targetPid: 4829,
        targetName: 'rust-analyzer',
        channelType: 'pipe',
        endpoint: 'stdio-lsp-rpc',
        connectionCount: 2,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-chrome-gpu',
        sourcePid: 2418,
        sourceName: 'Google Chrome Helper (Renderer)',
        targetPid: 2425,
        targetName: 'Google Chrome Helper (GPU)',
        channelType: 'unix_socket',
        endpoint: '/tmp/com.google.Chrome.mojo.gpu',
        connectionCount: 4,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-chrome-net',
        sourcePid: 2418,
        sourceName: 'Google Chrome Helper (Renderer)',
        targetPid: 2431,
        targetName: 'Google Chrome Helper (Network)',
        channelType: 'unix_socket',
        endpoint: '/tmp/com.google.Chrome.mojo.net',
        connectionCount: 3,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-ws-gpu',
        sourcePid: 2425,
        sourceName: 'Google Chrome Helper (GPU)',
        targetPid: 104,
        targetName: 'WindowServer',
        channelType: 'unix_socket',
        endpoint: '/private/var/run/com.apple.windowserver.active',
        connectionCount: 2,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-code-ts',
        sourcePid: 3204,
        sourceName: 'Code Helper (Plugin)',
        targetPid: 3260,
        targetName: 'tsserver',
        channelType: 'pipe',
        endpoint: 'pipe:[tsserver-ipc]',
        connectionCount: 2,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-pg-wal',
        sourcePid: 1620,
        sourceName: 'postgres',
        targetPid: 1644,
        targetName: 'postgres (walwriter)',
        channelType: 'unix_socket',
        endpoint: '/tmp/.s.PGSQL.5432',
        connectionCount: 2,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-unix-docker-api',
        sourcePid: 5110,
        sourceName: 'api-gateway',
        targetPid: 880,
        targetName: 'dockerd',
        channelType: 'unix_socket',
        endpoint: '/var/run/docker.sock',
        connectionCount: 1,
        isBackgroundPair: true,
      },
      {
        id: 'ipc-parent-cargo-rustc',
        sourcePid: 4102,
        sourceName: 'cargo',
        targetPid: 4821,
        targetName: 'rustc',
        channelType: 'parent_ipc',
        endpoint: 'cargo -> rustc (jobserver)',
        connectionCount: 4,
        isBackgroundPair: true,
      },
    ].filter((c) => !this.killedPids.has(c.sourcePid) && !this.killedPids.has(c.targetPid));

    const totalCpuSum = baseProcesses.reduce((acc, p) => acc + p.cpuPct, 0);
    const totalCpuPct = Number(Math.min(98, totalCpuSum / 10).toFixed(1));
    const perCorePct = Array.from({ length: 10 }, (_, idx) =>
      Number(Math.min(100, Math.max(4, totalCpuPct + jitter(idx + 20, 18))).toFixed(1)),
    );

    const diskReadBps = baseProcesses.reduce((a, p) => a + p.diskReadBps, 0);
    const diskWriteBps = baseProcesses.reduce((a, p) => a + p.diskWriteBps, 0);
    const rxBps = Math.round((2.6 + Math.abs(Math.sin(t * 0.35)) * 4.8) * 1024 * 1024);
    const txBps = Math.round((0.8 + Math.abs(Math.cos(t * 0.28)) * 1.9) * 1024 * 1024);
    const memPct = Number(((usedMem / totalMem) * 100).toFixed(1));

    // Group applications
    const groupMap = new Map<
      string,
      { leadPid: number; leadCpu: number; count: number; cpu: number; mem: number; disk: number; ipc: number }
    >();
    for (const p of baseProcesses) {
      const ipcCount = ipcChannels.filter((c) => c.sourcePid === p.pid || c.targetPid === p.pid).length;
      const cur = groupMap.get(p.appGroup);
      if (!cur) {
        groupMap.set(p.appGroup, {
          leadPid: p.pid,
          leadCpu: p.cpuPct,
          count: 1,
          cpu: p.cpuPct,
          mem: p.memoryBytes,
          disk: p.diskReadBps + p.diskWriteBps,
          ipc: ipcCount,
        });
      } else {
        cur.count += 1;
        cur.cpu += p.cpuPct;
        cur.mem += p.memoryBytes;
        cur.disk += p.diskReadBps + p.diskWriteBps;
        cur.ipc += ipcCount;
        if (p.cpuPct > cur.leadCpu) {
          cur.leadCpu = p.cpuPct;
          cur.leadPid = p.pid;
        }
      }
    }

    const apps = Array.from(groupMap.entries())
      .map(([appName, g]) => {
        const normCpu = Math.min(100, g.cpu / 10);
        const memShare = (g.mem / totalMem) * 100;
        const diskMbps = g.disk / (1024 * 1024);
        const impact = Number(
          Math.min(100, normCpu * 0.55 + memShare * 0.3 + Math.min(100, (diskMbps / 120) * 100) * 0.15 + (normCpu > 10 ? 8 : 0)).toFixed(1),
        );
        const procWord = g.count === 1 ? 'process' : 'processes';
        const reason =
          diskMbps >= 25
            ? `Sustaining ${diskMbps.toFixed(1)} MB/s disk I/O across ${g.count} ${procWord}`
            : g.cpu >= 60
              ? `Holding ${g.cpu.toFixed(0)}% CPU (${(g.cpu / 100).toFixed(1)} cores) across ${g.count} ${procWord}`
              : memShare >= 12
                ? `Holding ${(g.mem / (1024 ** 3)).toFixed(1)} GB RAM (${memShare.toFixed(0)}% of physical memory)`
                : `Active across ${g.count} ${procWord}`;
        return {
          appName,
          leadPid: g.leadPid,
          processCount: g.count,
          totalCpuPct: Number(g.cpu.toFixed(1)),
          totalMemoryBytes: g.mem,
          totalDiskBps: g.disk,
          ipcLinkCount: g.ipc,
          slowdownImpactScore: impact,
          primaryReason: impact >= 8 ? reason : null,
        };
      })
      .sort((a, b) => b.slowdownImpactScore - a.slowdownImpactScore);

    const cpuPressure = Number(Math.min(100, totalCpuPct * 0.8 + 18).toFixed(1));
    const ioPressure = Number(Math.min(100, ((diskReadBps + diskWriteBps) / (1024 * 1024) / 220) * 100).toFixed(1));
    const contentionScore = Number((cpuPressure * 0.48 + memPct * 0.34 + ioPressure * 0.18).toFixed(1));
    const state = contentionScore >= 70 ? 'degraded' : contentionScore >= 38 ? 'elevated' : 'nominal';

    const culprits = apps.slice(0, 5).map((a, idx) => ({
      appName: a.appName,
      leadPid: a.leadPid,
      processCount: a.processCount,
      impactScore: a.slowdownImpactScore,
      cpuPct: a.totalCpuPct,
      memoryBytes: a.totalMemoryBytes,
      diskBps: a.totalDiskBps,
      sustainedSecs: idx === 0 ? 48 + t : 18 + idx * 9,
      explanation:
        a.primaryReason ??
        `Active across ${a.processCount} ${a.processCount === 1 ? 'process' : 'processes'}`,
    }));

    const topApp = apps[0];
    this.history.push({
      timestampMs: now,
      cpuPct: totalCpuPct,
      memoryPct: memPct,
      memoryUsedBytes: usedMem,
      diskBps: diskReadBps + diskWriteBps,
      netBps: rxBps + txBps,
      contentionScore,
      processCount: baseProcesses.length + 268,
      topAppName: topApp?.appName ?? 'Idle',
      topAppCpuPct: topApp?.totalCpuPct ?? 0,
    });
    if (this.history.length > 240) {
      this.history.shift();
    }

    return {
      timestampMs: now,
      samplingIntervalMs: this.samplingIntervalMs,
      host: {
        hostname: 'workstation-arm64',
        osName: 'macOS',
        osVersion: '15.4',
        kernelVersion: '24.4.0',
        arch: 'aarch64',
        physicalCores: 10,
        logicalCores: 10,
        totalMemoryBytes: totalMem,
        totalSwapBytes: 4 * 1024 * 1024 * 1024,
        uptimeSecs: 382_400 + t,
      },
      cpu: {
        totalUsagePct: totalCpuPct,
        perCorePct,
        loadAvg1m: Number((2.4 + Math.sin(t * 0.2) * 0.6).toFixed(2)),
        loadAvg5m: 2.18,
        loadAvg15m: 1.94,
      },
      memory: {
        usedBytes: usedMem,
        availableBytes: totalMem - usedMem,
        totalBytes: totalMem,
        swapUsedBytes: 512 * 1024 * 1024,
        swapTotalBytes: 4 * 1024 * 1024 * 1024,
        pressurePct: memPct,
      },
      disk: {
        readBytesPerSec: diskReadBps,
        writeBytesPerSec: diskWriteBps,
        totalReadBytes: 482 * 1024 * 1024 * 1024,
        totalWriteBytes: 319 * 1024 * 1024 * 1024,
        volumes: [
          {
            name: 'Macintosh HD',
            mountPoint: '/',
            fsType: 'apfs',
            availableBytes: 348 * 1024 * 1024 * 1024,
            totalBytes: 1000 * 1024 * 1024 * 1024,
          },
        ],
      },
      network: {
        rxBytesPerSec: rxBps,
        txBytesPerSec: txBps,
        totalRxBytes: 14_800 * 1024 * 1024,
        totalTxBytes: 4_120 * 1024 * 1024,
        activeInterfaces: [
          {
            name: 'en0',
            rxBytesPerSec: rxBps,
            txBytesPerSec: txBps,
            totalRxBytes: 14_200 * 1024 * 1024,
            totalTxBytes: 3_980 * 1024 * 1024,
          },
          {
            name: 'lo0',
            rxBytesPerSec: 420_000,
            txBytesPerSec: 420_000,
            totalRxBytes: 600 * 1024 * 1024,
            totalTxBytes: 140 * 1024 * 1024,
          },
        ],
      },
      processes: baseProcesses.sort((a, b) => b.cpuPct - a.cpuPct),
      apps,
      ipcChannels,
      anomalies: [...this.anomalies],
      slowdown: {
        contentionScore,
        state,
        headline:
          state === 'nominal'
            ? 'System responsive within normal operating headroom'
            : `Elevated load driven by ${culprits[0]?.appName ?? 'System'} across ${culprits[0]?.processCount ?? 1} processes`,
        cpuPressurePct: cpuPressure,
        memoryPressurePct: memPct,
        ioPressurePct: ioPressure,
        culprits,
      },
    };
  }

  getTimeline(rangeMinutes: number): TimelineResponse {
    const now = Date.now();
    return {
      rangeMinutes,
      points: [...this.history],
      anomalies: [...this.anomalies],
      incidents: [
        {
          id: 'inc-7f22e90a-11ab-4d21-b711-00219c8e1101',
          startedAtMs: now - 74_000,
          peakAtMs: now - 58_000,
          peakScore: 71.4,
          leadApp: 'Rust Toolchain',
          leadPid: 4821,
          explanation: 'Holding 185% CPU (1.8 cores) while sustaining 44.6 MB/s disk I/O',
        },
        {
          id: 'inc-3a91c11b-8c20-41e4-a210-1129ef7c2202',
          startedAtMs: now - 332_000,
          peakAtMs: now - 310_000,
          peakScore: 54.2,
          leadApp: 'Spotlight',
          leadPid: 912,
          explanation: 'Sustaining 74.2 MB/s disk I/O during index rebuild',
        },
      ],
    };
  }

  getProcessDetail(pid: number, latest: SystemSnapshot): ProcessDetail | null {
    const process = latest.processes.find((p) => p.pid === pid);
    if (!process) return null;
    const parentRaw = process.ppid ? latest.processes.find((p) => p.pid === process.ppid) : undefined;
    const parent = parentRaw
      ? {
          pid: parentRaw.pid,
          name: parentRaw.name,
          appGroup: parentRaw.appGroup,
          cpuPct: parentRaw.cpuPct,
          memoryBytes: parentRaw.memoryBytes,
        }
      : null;
    const children = latest.processes
      .filter((p) => p.ppid === pid)
      .map((p) => ({
        pid: p.pid,
        name: p.name,
        appGroup: p.appGroup,
        cpuPct: p.cpuPct,
        memoryBytes: p.memoryBytes,
      }));
    const ipcChannels = latest.ipcChannels.filter((c) => c.sourcePid === pid || c.targetPid === pid);
    const recentAnomalies = this.anomalies.filter((a) => a.pid === pid);
    const now = Date.now();
    const history = Array.from({ length: 30 }, (_, i) => ({
      timestampMs: now - (29 - i) * 2000,
      cpuPct: Number(Math.max(0.2, process.cpuPct + Math.sin(i * 0.4) * (process.cpuPct * 0.18)).toFixed(1)),
      memoryBytes: Math.round(process.memoryBytes * (0.94 + i * 0.002)),
      diskBps: Math.round((process.diskReadBps + process.diskWriteBps) * (0.7 + Math.abs(Math.cos(i * 0.3)) * 0.5)),
    }));
    return { process, parent, children, ipcChannels, recentAnomalies, history };
  }
}

const previewEngine = new BrowserPreviewEngine();

export async function fetchLiveSnapshot(): Promise<SystemSnapshot> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<SystemSnapshot>('get_live_snapshot');
  }
  return previewEngine.sample();
}

export async function subscribeTelemetry(
  intervalMs: number,
  onTick: (snapshot: SystemSnapshot) => void,
): Promise<UnlistenFn> {
  if (detectRuntimeSource() === 'tauri') {
    return listen<SystemSnapshot>('sightglass://telemetry-tick', (event) => {
      onTick(event.payload);
    });
  }
  const timer = window.setInterval(() => {
    onTick(previewEngine.sample());
  }, intervalMs);
  return () => window.clearInterval(timer);
}

export async function fetchTimeline(rangeMinutes: number): Promise<TimelineResponse> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<TimelineResponse>('get_timeline', { rangeMinutes });
  }
  return previewEngine.getTimeline(rangeMinutes);
}

export async function fetchProcessDetail(
  pid: number,
  latest: SystemSnapshot,
): Promise<ProcessDetail | null> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<ProcessDetail>('get_process_detail', { pid });
  }
  return previewEngine.getProcessDetail(pid, latest);
}

export async function updateSamplingInterval(intervalMs: number): Promise<number> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<number>('set_sampling_interval', { intervalMs });
  }
  return previewEngine.setIntervalMs(intervalMs);
}

export async function acknowledgeAnomalyById(anomalyId: string): Promise<boolean> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<boolean>('acknowledge_anomaly', { anomalyId });
  }
  return previewEngine.acknowledge(anomalyId);
}

export async function terminateProcessByPid(pid: number): Promise<string> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<string>('terminate_process', { pid });
  }
  return previewEngine.terminate(pid);
}

export async function exportDiagnosticsSnapshot(latest: SystemSnapshot): Promise<string> {
  if (detectRuntimeSource() === 'tauri') {
    return invoke<string>('export_diagnostics_json');
  }
  return JSON.stringify(latest, null, 2);
}
