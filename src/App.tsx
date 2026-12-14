import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavSection, SystemSnapshot, TimelinePoint } from './types/telemetry';
import {
  acknowledgeAnomalyById,
  detectRuntimeSource,
  exportDiagnosticsSnapshot,
  fetchLiveSnapshot,
  fetchTimeline,
  subscribeTelemetry,
  terminateProcessByPid,
  updateSamplingInterval,
} from './lib/tauriBridge';
import { TopBar } from './components/TopBar';
import { HardwareStrip } from './components/HardwareStrip';
import { StatusBar } from './components/StatusBar';
import { OverviewView } from './components/OverviewView';
import { ProcessesView } from './components/ProcessesView';
import { TopologyView } from './components/TopologyView';
import { ChannelsView } from './components/ChannelsView';
import { TimelineView } from './components/TimelineView';
import { AnomaliesView } from './components/AnomaliesView';

const NAV_SHORTCUTS: Record<string, NavSection> = {
  '1': 'overview',
  '2': 'processes',
  '3': 'topology',
  '4': 'channels',
  '5': 'timeline',
  '6': 'anomalies',
};

function snapshotToPoint(s: SystemSnapshot): TimelinePoint {
  const topApp = s.apps[0];
  return {
    timestampMs: s.timestampMs,
    cpuPct: s.cpu.totalUsagePct,
    memoryPct: s.memory.pressurePct,
    memoryUsedBytes: s.memory.usedBytes,
    diskBps: s.disk.readBytesPerSec + s.disk.writeBytesPerSec,
    netBps: s.network.rxBytesPerSec + s.network.txBytesPerSec,
    contentionScore: s.slowdown.contentionScore,
    processCount: s.processes.length,
    topAppName: topApp?.appName ?? 'Idle',
    topAppCpuPct: topApp?.totalCpuPct ?? 0,
  };
}

export function App() {
  const runtimeSource = detectRuntimeSource();
  const [section, setSection] = useState<NavSection>('overview');
  const [snapshot, setSnapshot] = useState<SystemSnapshot | null>(null);
  const [liveHistory, setLiveHistory] = useState<TimelinePoint[]>([]);
  const [selectedPid, setSelectedPid] = useState<number | null>(null);
  const [samplingIntervalMs, setSamplingIntervalMs] = useState<number>(1000);
  const [paused, setPaused] = useState<boolean>(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('light');
  const [toast, setToast] = useState<string | null>(null);
  const [timelineTick, setTimelineTick] = useState<number>(0);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((current) => (current === message ? null : current));
    }, 3200);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const mapped = NAV_SHORTCUTS[e.key];
      if (mapped) {
        e.preventDefault();
        setSection(mapped);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    const applySnap = (next: SystemSnapshot) => {
      if (!active || pausedRef.current) return;
      setSnapshot(next);
      setLiveHistory((prev) => {
        const updated = [...prev, snapshotToPoint(next)];
        return updated.length > 90 ? updated.slice(updated.length - 90) : updated;
      });
      setTimelineTick((n) => n + 1);
    };

    Promise.all([fetchLiveSnapshot(), fetchTimeline(5).catch(() => null)])
      .then(([initial, hist]) => {
        if (!active) return;
        setSnapshot(initial);
        const seeded = hist && hist.points.length > 0 ? hist.points.slice(-60) : [];
        const latestPt = snapshotToPoint(initial);
        const combined =
          seeded.length > 0 && seeded[seeded.length - 1]!.timestampMs === latestPt.timestampMs
            ? seeded
            : [...seeded, latestPt];
        setLiveHistory(combined.slice(-90));
      })
      .catch(() => {
        if (active) showToast('Could not connect to monitoring engine');
      });

    subscribeTelemetry(samplingIntervalMs, applySnap)
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        if (active) showToast('Telemetry stream subscription failed');
      });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [samplingIntervalMs, showToast]);

  const handleIntervalChange = async (ms: number) => {
    try {
      const applied = await updateSamplingInterval(ms);
      setSamplingIntervalMs(applied);
    } catch {
      showToast('Sampling interval outside allowed bounds');
    }
  };

  const handleInspectPid = (pid: number) => {
    setSelectedPid(pid);
    setSection('processes');
  };

  const handleAcknowledge = async (id: string) => {
    try {
      await acknowledgeAnomalyById(id);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              anomalies: prev.anomalies.map((a) =>
                a.id === id ? { ...a, acknowledged: true } : a,
              ),
            }
          : prev,
      );
      showToast('Anomaly marked as reviewed');
    } catch {
      showToast('Failed to update anomaly record');
    }
  };

  const handleTerminatePid = async (pid: number) => {
    try {
      const msg = await terminateProcessByPid(pid);
      showToast(msg);
      const refreshed = await fetchLiveSnapshot();
      setSnapshot(refreshed);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = async () => {
    if (!snapshot) return;
    try {
      const json = await exportDiagnosticsSnapshot(snapshot);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `sightglass-${snapshot.host.hostname}-${snapshot.timestampMs}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showToast('Diagnostics JSON exported');
    } catch {
      showToast('Failed to export diagnostics snapshot');
    }
  };

  if (!snapshot) {
    return <div className="empty-row">Connecting to Sightglass telemetry engine</div>;
  }

  const unackAnomalies = snapshot.anomalies.filter((a) => !a.acknowledged).length;

  return (
    <div className="window-frame">
      <TopBar
        section={section}
        onSelect={setSection}
        processCount={snapshot.processes.length}
        ipcCount={snapshot.ipcChannels.length}
        unackAnomalies={unackAnomalies}
        samplingIntervalMs={samplingIntervalMs}
        paused={paused}
        theme={theme}
        onIntervalChange={handleIntervalChange}
        onTogglePause={() => setPaused((v) => !v)}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        onExport={handleExport}
      />

      <HardwareStrip snapshot={snapshot} />

      <main className="workbench">
        {section === 'overview' && (
          <OverviewView
            snapshot={snapshot}
            liveHistory={liveHistory}
            onInspectPid={handleInspectPid}
            onNavigate={setSection}
          />
        )}
        {section === 'processes' && (
          <ProcessesView
            snapshot={snapshot}
            selectedPid={selectedPid}
            onSelectPid={setSelectedPid}
            onTerminatePid={handleTerminatePid}
          />
        )}
        {section === 'topology' && (
          <TopologyView snapshot={snapshot} onInspectPid={handleInspectPid} />
        )}
        {section === 'channels' && (
          <ChannelsView channels={snapshot.ipcChannels} onInspectPid={handleInspectPid} />
        )}
        {section === 'timeline' && (
          <TimelineView onInspectPid={handleInspectPid} refreshTrigger={timelineTick} />
        )}
        {section === 'anomalies' && (
          <AnomaliesView
            anomalies={snapshot.anomalies}
            nowMs={snapshot.timestampMs}
            onAcknowledge={handleAcknowledge}
            onInspectPid={handleInspectPid}
          />
        )}
      </main>

      <StatusBar
        host={snapshot.host}
        processCount={snapshot.processes.length}
        ipcCount={snapshot.ipcChannels.length}
        lastUpdatedMs={snapshot.timestampMs}
        paused={paused}
        runtimeSource={runtimeSource}
      />

      {toast && (
        <div className="toast-notice" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
