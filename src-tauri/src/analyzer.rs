use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::models::{
    AnomalyEvent, AppConsumer, CpuMetrics, DiskMetrics, IpcChannel, MemoryMetrics, ProcessEntry,
    SlowdownAssessment, SlowdownCulprit,
};

const WINDOW_CAP: usize = 60;
const ANOMALY_COOLDOWN_MS: i64 = 45_000;
const INV_MIB: f64 = 1.0 / (1024.0 * 1024.0);
const INV_GIB: f64 = 1.0 / (1024.0 * 1024.0 * 1024.0);

/// Zero-allocation O(1) sliding-window mean & standard deviation tracker.
///
/// Replaces per-tick `VecDeque` heap allocations and O(W) linear scans with
/// a fixed inline ring buffer plus running sum and sum-of-squares, periodically
/// resynchronizing accumulators to avoid floating-point cancellation drift.
#[derive(Debug, Clone)]
pub struct RingStats<const N: usize> {
    buf: [f64; N],
    head: usize,
    len: usize,
    sum: f64,
    sum_sq: f64,
    writes: u32,
}

impl<const N: usize> RingStats<N> {
    #[inline]
    pub fn new() -> Self {
        Self {
            buf: [0.0; N],
            head: 0,
            len: 0,
            sum: 0.0,
            sum_sq: 0.0,
            writes: 0,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    #[inline]
    pub fn oldest(&self) -> Option<f64> {
        if self.len == 0 {
            None
        } else if self.len < N {
            Some(self.buf[0])
        } else {
            Some(self.buf[self.head])
        }
    }

    #[inline]
    pub fn push(&mut self, value: f64) {
        if self.len == N {
            let evicted = self.buf[self.head];
            self.sum -= evicted;
            self.sum_sq -= evicted * evicted;
        } else {
            self.len += 1;
        }
        self.buf[self.head] = value;
        self.head = (self.head + 1) % N;
        self.sum += value;
        self.sum_sq += value * value;
        self.writes = self.writes.wrapping_add(1);

        // Resync every 256 writes to eliminate accumulated IEEE-754 subtraction drift
        if self.writes & 255 == 0 {
            self.recompute_exact();
        }
    }

    #[inline]
    pub fn mean_and_std(&self) -> (f64, f64) {
        if self.len == 0 {
            return (0.0, 0.0);
        }
        let n = self.len as f64;
        let mean = self.sum / n;
        let var = ((self.sum_sq / n) - (mean * mean)).max(0.0);
        (mean, var.sqrt())
    }

    #[cold]
    fn recompute_exact(&mut self) {
        let mut s = 0.0;
        let mut sq = 0.0;
        for &v in &self.buf[..self.len] {
            s += v;
            sq += v * v;
        }
        self.sum = s;
        self.sum_sq = sq;
    }
}

#[derive(Debug, Clone)]
struct PidBaseline {
    cpu: RingStats<WINDOW_CAP>,
    mem_mb: RingStats<WINDOW_CAP>,
    disk_mbps: RingStats<WINDOW_CAP>,
    high_load_ticks: u64,
    last_seen_ms: i64,
}

impl PidBaseline {
    #[inline]
    fn new(now_ms: i64) -> Self {
        Self {
            cpu: RingStats::new(),
            mem_mb: RingStats::new(),
            disk_mbps: RingStats::new(),
            high_load_ticks: 0,
            last_seen_ms: now_ms,
        }
    }

    #[inline]
    fn push(&mut self, cpu: f64, mem_mb: f64, disk_mbps: f64, now_ms: i64) {
        self.cpu.push(cpu);
        self.mem_mb.push(mem_mb);
        self.disk_mbps.push(disk_mbps);
        if cpu >= 35.0 || disk_mbps >= 25.0 {
            self.high_load_ticks = self.high_load_ticks.saturating_add(1);
        } else {
            self.high_load_ticks = self.high_load_ticks.saturating_sub(1);
        }
        self.last_seen_ms = now_ms;
    }
}

pub struct TelemetryAnalyzer {
    baselines: HashMap<u32, PidBaseline>,
    last_alert_ms: HashMap<(u32, &'static str), i64>,
    prev_child_counts: HashMap<u32, usize>,
    logical_cores: usize,
}

impl TelemetryAnalyzer {
    pub fn new(logical_cores: usize) -> Self {
        Self {
            baselines: HashMap::with_capacity(512),
            last_alert_ms: HashMap::with_capacity(64),
            prev_child_counts: HashMap::with_capacity(512),
            logical_cores: logical_cores.max(1),
        }
    }

    /// Analyze the current tick in O(P) time with zero per-process history allocations.
    #[allow(clippy::too_many_arguments)]
    pub fn analyze(
        &mut self,
        now_ms: i64,
        interval_ms: u64,
        cpu: &CpuMetrics,
        memory: &MemoryMetrics,
        disk: &DiskMetrics,
        processes: &mut [ProcessEntry],
        ipc_channels: &[IpcChannel],
    ) -> (Vec<AppConsumer>, Vec<AnomalyEvent>, SlowdownAssessment) {
        let mut new_anomalies = Vec::new();
        let active_pids: HashSet<u32> = processes.iter().map(|p| p.pid).collect();

        self.baselines.retain(|pid, _| active_pids.contains(pid));
        self.prev_child_counts
            .retain(|pid, _| active_pids.contains(pid));
        self.last_alert_ms
            .retain(|_, ts| now_ms.saturating_sub(*ts) < ANOMALY_COOLDOWN_MS * 4);

        let interval_secs = (interval_ms as f64 / 1000.0).max(0.5);

        for proc_entry in processes.iter_mut() {
            let pid = proc_entry.pid;
            let cpu_val = proc_entry.cpu_pct as f64;
            let mem_mb = proc_entry.memory_bytes as f64 * INV_MIB;
            let disk_mbps = proc_entry
                .disk_read_bps
                .saturating_add(proc_entry.disk_write_bps) as f64
                * INV_MIB;

            let baseline = self
                .baselines
                .entry(pid)
                .or_insert_with(|| PidBaseline::new(now_ms));

            let mut max_z = 0.0_f64;

            // 1) CPU spike detection via O(1) trailing baseline z-score
            if baseline.cpu.len() >= 6 {
                let (mean, std) = baseline.cpu.mean_and_std();
                let z = (cpu_val - mean) / std.max(4.0);
                if z > max_z {
                    max_z = z;
                }
                if ((z >= 2.8 && cpu_val >= 35.0)
                    || (cpu_val >= 85.0 && baseline.high_load_ticks >= 3))
                    && can_alert(&mut self.last_alert_ms, pid, "cpu_spike", now_ms)
                {
                    let severity = if cpu_val >= 85.0 || z >= 4.5 {
                        "critical"
                    } else {
                        "warning"
                    };
                    new_anomalies.push(AnomalyEvent {
                        id: Uuid::new_v4().to_string(),
                        timestamp_ms: now_ms,
                        severity: severity.to_string(),
                        category: "cpu_spike".to_string(),
                        pid: Some(pid),
                        process_name: proc_entry.name.clone(),
                        app_group: proc_entry.app_group.clone(),
                        metric_label: "CPU usage".to_string(),
                        baseline_value: round1(mean),
                        observed_value: round1(cpu_val),
                        z_score: round2(z.max(2.8)),
                        summary: format!(
                            "{} jumped to {:.1}% CPU (baseline {:.1}%)",
                            proc_entry.name, cpu_val, mean
                        ),
                        acknowledged: false,
                    });
                }
            }

            // 2) Rapid memory growth / leak trend detection in O(1)
            if baseline.mem_mb.len() >= 8 {
                let oldest_mb = baseline.mem_mb.oldest().unwrap_or(mem_mb);
                let delta_mb = (mem_mb - oldest_mb).max(0.0);
                if delta_mb >= 64.0 {
                    let (mean_mb, std_mb) = baseline.mem_mb.mean_and_std();
                    let z = (mem_mb - mean_mb) / std_mb.max(12.0);
                    if z > max_z {
                        max_z = z;
                    }
                    if z >= 2.6
                        && can_alert(&mut self.last_alert_ms, pid, "memory_growth", now_ms)
                    {
                        let severity = if delta_mb >= 200.0 {
                            "critical"
                        } else {
                            "warning"
                        };
                        new_anomalies.push(AnomalyEvent {
                            id: Uuid::new_v4().to_string(),
                            timestamp_ms: now_ms,
                            severity: severity.to_string(),
                            category: "memory_growth".to_string(),
                            pid: Some(pid),
                            process_name: proc_entry.name.clone(),
                            app_group: proc_entry.app_group.clone(),
                            metric_label: "Memory RSS (MB)".to_string(),
                            baseline_value: round1(mean_mb),
                            observed_value: round1(mem_mb),
                            z_score: round2(z),
                            summary: format!(
                                "{} allocated +{:.0} MB over trailing window (now {:.0} MB)",
                                proc_entry.name, delta_mb, mem_mb
                            ),
                            acknowledged: false,
                        });
                    }
                }
            }

            // 3) Disk I/O thrash detection in O(1)
            if baseline.disk_mbps.len() >= 6 && disk_mbps >= 25.0 {
                let (mean_mbps, std_mbps) = baseline.disk_mbps.mean_and_std();
                let z = (disk_mbps - mean_mbps) / std_mbps.max(5.0);
                if z > max_z {
                    max_z = z;
                }
                if (z >= 3.0 || disk_mbps >= 80.0)
                    && can_alert(&mut self.last_alert_ms, pid, "disk_thrash", now_ms)
                {
                    new_anomalies.push(AnomalyEvent {
                        id: Uuid::new_v4().to_string(),
                        timestamp_ms: now_ms,
                        severity: if disk_mbps >= 100.0 {
                            "critical".to_string()
                        } else {
                            "warning".to_string()
                        },
                        category: "disk_thrash".to_string(),
                        pid: Some(pid),
                        process_name: proc_entry.name.clone(),
                        app_group: proc_entry.app_group.clone(),
                        metric_label: "Disk I/O (MB/s)".to_string(),
                        baseline_value: round1(mean_mbps),
                        observed_value: round1(disk_mbps),
                        z_score: round2(z.max(3.0)),
                        summary: format!(
                            "{} sustained {:.1} MB/s disk I/O (baseline {:.1} MB/s)",
                            proc_entry.name, disk_mbps, mean_mbps
                        ),
                        acknowledged: false,
                    });
                }
            }

            // 4) Child process spawn burst detection
            let prev_children = self
                .prev_child_counts
                .insert(pid, proc_entry.children_count)
                .unwrap_or(proc_entry.children_count);
            let child_jump = proc_entry.children_count.saturating_sub(prev_children);
            if child_jump >= 6
                && can_alert(&mut self.last_alert_ms, pid, "process_burst", now_ms)
            {
                new_anomalies.push(AnomalyEvent {
                    id: Uuid::new_v4().to_string(),
                    timestamp_ms: now_ms,
                    severity: "warning".to_string(),
                    category: "process_burst".to_string(),
                    pid: Some(pid),
                    process_name: proc_entry.name.clone(),
                    app_group: proc_entry.app_group.clone(),
                    metric_label: "Child processes".to_string(),
                    baseline_value: prev_children as f64,
                    observed_value: proc_entry.children_count as f64,
                    z_score: round2(child_jump as f64),
                    summary: format!(
                        "{} spawned {} new child processes in {:.0}s",
                        proc_entry.name, child_jump, interval_secs
                    ),
                    acknowledged: false,
                });
            }

            proc_entry.anomaly_score = (max_z.clamp(0.0, 10.0) * 10.0) as f32;
            baseline.push(cpu_val, mem_mb, disk_mbps, now_ms);
        }

        let (apps, slowdown) =
            self.assess_slowdown(interval_ms, cpu, memory, disk, processes, ipc_channels);

        // 5) Global system contention anomaly
        if slowdown.contention_score >= 72.0
            && can_alert(&mut self.last_alert_ms, 0, "system_contention", now_ms)
        {
            let lead = slowdown
                .culprits
                .first()
                .map(|c| c.app_name.clone())
                .unwrap_or_else(|| "System".to_string());
            new_anomalies.push(AnomalyEvent {
                id: Uuid::new_v4().to_string(),
                timestamp_ms: now_ms,
                severity: "critical".to_string(),
                category: "system_contention".to_string(),
                pid: slowdown.culprits.first().map(|c| c.lead_pid),
                process_name: lead.clone(),
                app_group: lead,
                metric_label: "Contention score".to_string(),
                baseline_value: 25.0,
                observed_value: slowdown.contention_score as f64,
                z_score: 3.5,
                summary: slowdown.headline.clone(),
                acknowledged: false,
            });
        }

        (apps, new_anomalies, slowdown)
    }

    fn assess_slowdown(
        &self,
        interval_ms: u64,
        cpu: &CpuMetrics,
        memory: &MemoryMetrics,
        disk: &DiskMetrics,
        processes: &[ProcessEntry],
        ipc_channels: &[IpcChannel],
    ) -> (Vec<AppConsumer>, SlowdownAssessment) {
        let cores = self.logical_cores as f32;
        let load_ratio_pct = ((cpu.load_avg_1m as f32 / cores) * 100.0).clamp(0.0, 100.0);
        let cpu_pressure = (cpu.total_usage_pct * 0.65 + load_ratio_pct * 0.35).clamp(0.0, 100.0);

        let swap_factor = if memory.swap_total_bytes > 0 {
            (memory.swap_used_bytes as f32 / memory.swap_total_bytes as f32) * 20.0
        } else {
            0.0
        };
        let memory_pressure = (memory.pressure_pct * 0.85 + swap_factor).clamp(0.0, 100.0);

        let total_disk_mbps =
            (disk.read_bytes_per_sec + disk.write_bytes_per_sec) as f32 * (INV_MIB as f32);
        let io_pressure = ((total_disk_mbps / 250.0) * 100.0).clamp(0.0, 100.0);

        let contention_score =
            (cpu_pressure * 0.48 + memory_pressure * 0.34 + io_pressure * 0.18).clamp(0.0, 100.0);

        let mut ipc_counts: HashMap<u32, usize> = HashMap::with_capacity(ipc_channels.len() * 2);
        for ch in ipc_channels {
            *ipc_counts.entry(ch.source_pid).or_insert(0) += 1;
            *ipc_counts.entry(ch.target_pid).or_insert(0) += 1;
        }

        struct AppAccum<'a> {
            name: &'a str,
            lead_pid: u32,
            lead_cpu: f32,
            count: usize,
            total_cpu: f32,
            total_mem: u64,
            total_disk: u64,
            ipc_links: usize,
            max_sustained_ticks: u64,
        }

        // Borrow &str keys during aggregation to avoid cloning app_group strings per process
        let mut grouped: HashMap<&str, AppAccum<'_>> = HashMap::with_capacity(128);
        for p in processes {
            let sustained = self
                .baselines
                .get(&p.pid)
                .map(|b| b.high_load_ticks)
                .unwrap_or(0);
            let links = ipc_counts.get(&p.pid).copied().unwrap_or(0);
            let entry = grouped
                .entry(p.app_group.as_str())
                .or_insert_with(|| AppAccum {
                    name: p.app_group.as_str(),
                    lead_pid: p.pid,
                    lead_cpu: p.cpu_pct,
                    count: 0,
                    total_cpu: 0.0,
                    total_mem: 0,
                    total_disk: 0,
                    ipc_links: 0,
                    max_sustained_ticks: 0,
                });
            entry.count += 1;
            entry.total_cpu += p.cpu_pct;
            entry.total_mem = entry.total_mem.saturating_add(p.memory_bytes);
            entry.total_disk = entry
                .total_disk
                .saturating_add(p.disk_read_bps)
                .saturating_add(p.disk_write_bps);
            entry.ipc_links += links;
            entry.max_sustained_ticks = entry.max_sustained_ticks.max(sustained);
            if p.cpu_pct > entry.lead_cpu {
                entry.lead_cpu = p.cpu_pct;
                entry.lead_pid = p.pid;
            }
        }

        let total_mem_f = memory.total_bytes.max(1) as f32;
        let tick_secs = (interval_ms / 1000).max(1);
        let mut apps: Vec<AppConsumer> = Vec::with_capacity(grouped.len());
        let mut culprits: Vec<SlowdownCulprit> = Vec::new();

        for acc in grouped.into_values() {
            let norm_cpu = (acc.total_cpu / cores).clamp(0.0, 100.0);
            let mem_share = ((acc.total_mem as f32 / total_mem_f) * 100.0).clamp(0.0, 100.0);
            let disk_mbps = acc.total_disk as f32 * (INV_MIB as f32);
            let io_share = ((disk_mbps / 120.0) * 100.0).clamp(0.0, 100.0);
            let sustained_secs = acc.max_sustained_ticks * tick_secs;
            let duration_bonus = ((sustained_secs as f32 / 30.0) * 12.0).clamp(0.0, 12.0);

            let impact =
                (norm_cpu * 0.55 + mem_share * 0.30 + io_share * 0.15 + duration_bonus)
                    .clamp(0.0, 100.0);

            let explanation = build_culprit_reason(
                acc.total_cpu,
                acc.total_mem,
                mem_share,
                disk_mbps,
                acc.count,
                sustained_secs,
            );

            if impact >= 6.0 || acc.total_cpu >= 15.0 || mem_share >= 10.0 || disk_mbps >= 10.0 {
                culprits.push(SlowdownCulprit {
                    app_name: acc.name.to_string(),
                    lead_pid: acc.lead_pid,
                    process_count: acc.count,
                    impact_score: (impact * 10.0).round() / 10.0,
                    cpu_pct: (acc.total_cpu * 10.0).round() / 10.0,
                    memory_bytes: acc.total_mem,
                    disk_bps: acc.total_disk,
                    sustained_secs,
                    explanation: explanation.clone(),
                });
            }

            apps.push(AppConsumer {
                app_name: acc.name.to_string(),
                lead_pid: acc.lead_pid,
                process_count: acc.count,
                total_cpu_pct: (acc.total_cpu * 10.0).round() / 10.0,
                total_memory_bytes: acc.total_mem,
                total_disk_bps: acc.total_disk,
                ipc_link_count: acc.ipc_links,
                slowdown_impact_score: (impact * 10.0).round() / 10.0,
                primary_reason: if impact >= 8.0 { Some(explanation) } else { None },
            });
        }

        apps.sort_by(|a, b| {
            b.slowdown_impact_score
                .partial_cmp(&a.slowdown_impact_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        culprits.sort_by(|a, b| {
            b.impact_score
                .partial_cmp(&a.impact_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        culprits.truncate(8);

        let state = if contention_score >= 70.0 {
            "degraded"
        } else if contention_score >= 38.0 {
            "elevated"
        } else {
            "nominal"
        };

        let headline = match (state, culprits.first()) {
            ("degraded", Some(top)) => format!(
                "System under heavy contention led by {} ({:.0}% CPU, {:.1} GB RAM)",
                top.app_name,
                top.cpu_pct,
                top.memory_bytes as f64 * INV_GIB
            ),
            ("elevated", Some(top)) => format!(
                "Elevated load driven by {} across {} processes",
                top.app_name, top.process_count
            ),
            _ => "System responsive within normal operating headroom".to_string(),
        };

        (
            apps,
            SlowdownAssessment {
                contention_score: (contention_score * 10.0).round() / 10.0,
                state: state.to_string(),
                headline,
                cpu_pressure_pct: (cpu_pressure * 10.0).round() / 10.0,
                memory_pressure_pct: (memory_pressure * 10.0).round() / 10.0,
                io_pressure_pct: (io_pressure * 10.0).round() / 10.0,
                culprits,
            },
        )
    }
}

#[inline]
fn can_alert(
    map: &mut HashMap<(u32, &'static str), i64>,
    pid: u32,
    category: &'static str,
    now_ms: i64,
) -> bool {
    let key = (pid, category);
    if let Some(&last) = map.get(&key) {
        if now_ms.saturating_sub(last) < ANOMALY_COOLDOWN_MS {
            return false;
        }
    }
    map.insert(key, now_ms);
    true
}

fn build_culprit_reason(
    cpu_pct: f32,
    mem_bytes: u64,
    mem_share: f32,
    disk_mbps: f32,
    proc_count: usize,
    sustained_secs: u64,
) -> String {
    let proc_word = if proc_count == 1 { "process" } else { "processes" };
    if disk_mbps >= 25.0 {
        return format!(
            "Sustaining {:.1} MB/s disk I/O across {} {}",
            disk_mbps, proc_count, proc_word
        );
    }
    if cpu_pct >= 60.0 && sustained_secs >= 6 {
        return format!(
            "Holding {:.0}% CPU ({:.1} cores) for {}s",
            cpu_pct,
            cpu_pct / 100.0,
            sustained_secs
        );
    }
    if mem_share >= 14.0 {
        return format!(
            "Holding {:.1} GB RAM ({:.0}% of physical memory) across {} {}",
            mem_bytes as f64 * INV_GIB,
            mem_share,
            proc_count,
            proc_word
        );
    }
    if cpu_pct >= 20.0 {
        return format!(
            "Active CPU load at {:.1}% across {} {}",
            cpu_pct, proc_count, proc_word
        );
    }
    format!(
        "Using {:.0} MB RAM across {} {}",
        mem_bytes as f64 * INV_MIB,
        proc_count,
        proc_word
    )
}

#[inline]
fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

#[inline]
fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::time::Instant;

    #[test]
    fn ring_stats_matches_exact_mean_and_std() {
        let mut ring = RingStats::<60>::new();
        let mut deq = VecDeque::with_capacity(60);

        for i in 0..320 {
            let v = ((i * 37) % 100) as f64 * 1.13 + 2.5;
            ring.push(v);
            if deq.len() == 60 {
                deq.pop_front();
            }
            deq.push_back(v);

            let (rm, rs) = ring.mean_and_std();
            let n = deq.len() as f64;
            let dm = deq.iter().sum::<f64>() / n;
            let ds = (deq.iter().map(|x| (x - dm).powi(2)).sum::<f64>() / n).sqrt();
            assert!((rm - dm).abs() < 1e-6, "mean mismatch: {rm} vs {dm}");
            assert!((rs - ds).abs() < 1e-6, "std mismatch: {rs} vs {ds}");
            assert!((ring.oldest().unwrap() - *deq.front().unwrap()).abs() < 1e-9);
        }
    }

    #[test]
    fn detects_cpu_spike_over_baseline() {
        let mut analyzer = TelemetryAnalyzer::new(8);
        let mem = MemoryMetrics {
            used_bytes: 8 * 1024 * 1024 * 1024,
            available_bytes: 8 * 1024 * 1024 * 1024,
            total_bytes: 16 * 1024 * 1024 * 1024,
            swap_used_bytes: 0,
            swap_total_bytes: 0,
            pressure_pct: 50.0,
        };
        let disk = DiskMetrics {
            read_bytes_per_sec: 0,
            write_bytes_per_sec: 0,
            total_read_bytes: 0,
            total_write_bytes: 0,
            volumes: vec![],
        };
        let cpu = CpuMetrics {
            total_usage_pct: 12.0,
            per_core_pct: vec![12.0; 8],
            load_avg_1m: 1.0,
            load_avg_5m: 1.0,
            load_avg_15m: 1.0,
        };

        let make_proc = |cpu_pct: f32| ProcessEntry {
            pid: 4242,
            ppid: Some(1),
            name: "indexer".to_string(),
            app_group: "Indexer".to_string(),
            executable_path: "/usr/local/bin/indexer".to_string(),
            cmd_preview: "indexer --watch".to_string(),
            status: "Run".to_string(),
            cpu_pct,
            memory_bytes: 200 * 1024 * 1024,
            virtual_bytes: 400 * 1024 * 1024,
            disk_read_bps: 0,
            disk_write_bps: 0,
            run_time_secs: 120,
            children_count: 0,
            is_background: true,
            is_protected: false,
            anomaly_score: 0.0,
        };

        for i in 0..8 {
            let mut procs = vec![make_proc(5.0)];
            let (_, anomalies, _) =
                analyzer.analyze(1000 * (i + 1), 1000, &cpu, &mem, &disk, &mut procs, &[]);
            assert!(anomalies.is_empty());
        }

        let mut procs = vec![make_proc(94.0)];
        let (_, anomalies, _) = analyzer.analyze(10_000, 1000, &cpu, &mem, &disk, &mut procs, &[]);
        assert_eq!(anomalies.len(), 1);
        assert_eq!(anomalies[0].category, "cpu_spike");
    }

    #[test]
    fn bench_ring_stats_vs_naive_vecdeque() {
        const PROCS: usize = 500;
        const TICKS: usize = 120;

        // Baseline: O(W) VecDeque + per-tick Vec allocation
        let t0 = Instant::now();
        let mut naive: Vec<VecDeque<f64>> = (0..PROCS).map(|_| VecDeque::with_capacity(60)).collect();
        let mut naive_acc = 0.0_f64;
        for tick in 0..TICKS {
            for (p, deq) in naive.iter_mut().enumerate() {
                let v = ((p + tick * 7) % 100) as f64;
                if deq.len() >= 6 {
                    let copied: Vec<f64> = deq.iter().copied().collect();
                    let n = copied.len() as f64;
                    let m = copied.iter().sum::<f64>() / n;
                    let s = (copied.iter().map(|x| (x - m) * (x - m)).sum::<f64>() / n).sqrt();
                    naive_acc += m + s;
                }
                if deq.len() == 60 {
                    deq.pop_front();
                }
                deq.push_back(v);
            }
        }
        let naive_ms = t0.elapsed().as_secs_f64() * 1000.0;

        // Optimized: O(1) zero-allocation RingStats
        let t1 = Instant::now();
        let mut rings: Vec<RingStats<60>> = (0..PROCS).map(|_| RingStats::new()).collect();
        let mut opt_acc = 0.0_f64;
        for tick in 0..TICKS {
            for (p, ring) in rings.iter_mut().enumerate() {
                let v = ((p + tick * 7) % 100) as f64;
                if ring.len() >= 6 {
                    let (m, s) = ring.mean_and_std();
                    opt_acc += m + s;
                }
                ring.push(v);
            }
        }
        let opt_ms = t1.elapsed().as_secs_f64() * 1000.0;

        assert!((naive_acc - opt_acc).abs() < 1e-3);
        println!(
            "Sightglass RingStats bench ({PROCS} procs x {TICKS} ticks): naive={naive_ms:.2}ms, ring_stats={opt_ms:.2}ms, speedup={:.2}x",
            naive_ms / opt_ms.max(0.001)
        );
    }
}
