use std::collections::{HashMap, HashSet};
use std::time::Instant;

use chrono::Utc;
use sysinfo::{
    CpuRefreshKind, DiskRefreshKind, Disks, MemoryRefreshKind, Networks, Pid, ProcessRefreshKind,
    ProcessesToUpdate, RefreshKind, System, UpdateKind,
};

use crate::analyzer::TelemetryAnalyzer;
use crate::models::{
    CpuMetrics, DiskMetrics, HostSummary, InterfaceTraffic, IpcChannel, MemoryMetrics,
    NetworkMetrics, ProcessDetail, ProcessEntry, ProcessSummary, SystemSnapshot, TimelinePoint,
    VolumeInfo,
};
use crate::os_ipc::discover_ipc_channels;
use crate::sanitize::{derive_app_group, is_protected_system_process, redact_cmdline, sanitize_os_string};
use crate::storage::MetricsStore;

/// Cached immutable metadata per (pid, start_time) to avoid repeated syscalls,
/// argv redaction, and bundle path parsing on every 1s telemetry tick.
#[derive(Debug, Clone)]
struct CachedProcMeta {
    start_time: u64,
    name: String,
    app_group: String,
    executable_path: String,
    cmd_preview: String,
    is_protected: bool,
    is_background: bool,
}

pub struct MonitoringEngine {
    sys: System,
    networks: Networks,
    disks: Disks,
    analyzer: TelemetryAnalyzer,
    proc_meta_cache: HashMap<u32, CachedProcMeta>,
    prev_disk_totals: HashMap<u32, (u64, u64)>,
    last_sample_at: Instant,
    last_ipc_scan_at: Option<Instant>,
    cached_ipc_channels: Vec<IpcChannel>,
    host: HostSummary,
}

impl MonitoringEngine {
    pub fn new() -> Self {
        let mut sys = System::new_with_specifics(
            RefreshKind::nothing()
                .with_cpu(CpuRefreshKind::everything())
                .with_memory(MemoryRefreshKind::everything())
                .with_processes(ProcessRefreshKind::everything()),
        );
        sys.refresh_all();

        let networks = Networks::new_with_refreshed_list();
        let disks = Disks::new_with_refreshed_list_specifics(DiskRefreshKind::everything());

        let logical_cores = sys.cpus().len().max(1);
        let physical_cores = sys.physical_core_count().unwrap_or(logical_cores);

        let host = HostSummary {
            hostname: sanitize_os_string(&System::host_name().unwrap_or_else(|| "local-host".into()), 64),
            os_name: sanitize_os_string(&System::name().unwrap_or_else(|| std::env::consts::OS.into()), 48),
            os_version: sanitize_os_string(&System::os_version().unwrap_or_default(), 48),
            kernel_version: sanitize_os_string(&System::kernel_version().unwrap_or_default(), 64),
            arch: std::env::consts::ARCH.to_string(),
            physical_cores,
            logical_cores,
            total_memory_bytes: sys.total_memory(),
            total_swap_bytes: sys.total_swap(),
            uptime_secs: System::uptime(),
        };

        let mut engine = Self {
            sys,
            networks,
            disks,
            analyzer: TelemetryAnalyzer::new(logical_cores),
            proc_meta_cache: HashMap::with_capacity(512),
            prev_disk_totals: HashMap::with_capacity(512),
            last_sample_at: Instant::now(),
            last_ipc_scan_at: None,
            cached_ipc_channels: Vec::new(),
            host,
        };

        // Prime baseline disk counters on first creation
        for (pid, process) in engine.sys.processes() {
            let du = process.disk_usage();
            engine
                .prev_disk_totals
                .insert(pid.as_u32(), (du.total_read_bytes, du.total_written_bytes));
        }

        engine
    }

    pub fn sample(
        &mut self,
        sampling_interval_ms: u64,
        store: &MetricsStore,
    ) -> (SystemSnapshot, Vec<crate::models::AnomalyEvent>) {
        let now_instant = Instant::now();
        let elapsed_secs = now_instant
            .duration_since(self.last_sample_at)
            .as_secs_f64()
            .max(0.25);
        self.last_sample_at = now_instant;

        // Fast-path targeted refresh: only fetch dynamic metrics (CPU, memory, disk usage)
        // for existing PIDs and resolve immutable cmd/exe only when a PID is newly spawned.
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_cpu()
                .with_memory()
                .with_disk_usage()
                .with_exe(UpdateKind::OnlyIfNotSet)
                .with_cmd(UpdateKind::OnlyIfNotSet),
        );
        self.networks.refresh(false);
        self.disks.refresh_specifics(false, DiskRefreshKind::everything());

        let now_ms = Utc::now().timestamp_millis();
        self.host.uptime_secs = System::uptime();

        // CPU metrics
        let per_core_pct: Vec<f32> = self
            .sys
            .cpus()
            .iter()
            .map(|c| (c.cpu_usage() * 10.0).round() / 10.0)
            .collect();
        let total_usage_pct = ((self.sys.global_cpu_usage() * 10.0).round() / 10.0).clamp(0.0, 100.0);
        let load = System::load_average();
        let cpu = CpuMetrics {
            total_usage_pct,
            per_core_pct,
            load_avg_1m: (load.one * 100.0).round() / 100.0,
            load_avg_5m: (load.five * 100.0).round() / 100.0,
            load_avg_15m: (load.fifteen * 100.0).round() / 100.0,
        };

        // Memory metrics
        let total_mem = self.sys.total_memory().max(1);
        let used_mem = self.sys.used_memory();
        let avail_mem = self.sys.available_memory();
        let swap_total = self.sys.total_swap();
        let swap_used = self.sys.used_swap();
        let pressure_pct = (((used_mem as f64 / total_mem as f64) * 100.0) as f32 * 10.0).round() / 10.0;
        let memory = MemoryMetrics {
            used_bytes: used_mem,
            available_bytes: avail_mem,
            total_bytes: total_mem,
            swap_used_bytes: swap_used,
            swap_total_bytes: swap_total,
            pressure_pct: pressure_pct.clamp(0.0, 100.0),
        };

        // Network metrics
        let mut rx_bps: u64 = 0;
        let mut tx_bps: u64 = 0;
        let mut total_rx: u64 = 0;
        let mut total_tx: u64 = 0;
        let mut active_interfaces = Vec::new();

        for (iface_name, data) in &self.networks {
            let r = (data.received() as f64 / elapsed_secs) as u64;
            let t = (data.transmitted() as f64 / elapsed_secs) as u64;
            rx_bps = rx_bps.saturating_add(r);
            tx_bps = tx_bps.saturating_add(t);
            total_rx = total_rx.saturating_add(data.total_received());
            total_tx = total_tx.saturating_add(data.total_transmitted());

            if r > 0 || t > 0 || data.total_received() > 0 || data.total_transmitted() > 0 {
                active_interfaces.push(InterfaceTraffic {
                    name: sanitize_os_string(iface_name, 32),
                    rx_bytes_per_sec: r,
                    tx_bytes_per_sec: t,
                    total_rx_bytes: data.total_received(),
                    total_tx_bytes: data.total_transmitted(),
                });
            }
        }
        active_interfaces.sort_by(|a, b| {
            (b.rx_bytes_per_sec + b.tx_bytes_per_sec)
                .cmp(&(a.rx_bytes_per_sec + a.tx_bytes_per_sec))
        });
        active_interfaces.truncate(8);

        let network = NetworkMetrics {
            rx_bytes_per_sec: rx_bps,
            tx_bytes_per_sec: tx_bps,
            total_rx_bytes: total_rx,
            total_tx_bytes: total_tx,
            active_interfaces,
        };

        // Pre-count direct children per parent PID in O(N)
        let mut child_counts: HashMap<u32, usize> = HashMap::with_capacity(self.sys.processes().len());
        let mut live_pids: HashSet<u32> = HashSet::with_capacity(self.sys.processes().len());
        for (pid, proc_ref) in self.sys.processes() {
            let p_u32 = pid.as_u32();
            live_pids.insert(p_u32);
            if let Some(ppid) = proc_ref.parent() {
                *child_counts.entry(ppid.as_u32()).or_insert(0) += 1;
            }
        }

        // Prune exited PIDs from caches
        self.proc_meta_cache.retain(|pid, _| live_pids.contains(pid));
        self.prev_disk_totals.retain(|pid, _| live_pids.contains(pid));

        let mut processes = Vec::with_capacity(live_pids.len());
        let mut agg_read_bps: u64 = 0;
        let mut agg_write_bps: u64 = 0;
        let mut agg_total_read: u64 = 0;
        let mut agg_total_write: u64 = 0;

        for (pid_obj, p) in self.sys.processes() {
            let pid = pid_obj.as_u32();
            let ppid = p.parent().map(|v| v.as_u32());
            let start_time = p.start_time();

            let meta = match self.proc_meta_cache.get(&pid) {
                Some(cached) if cached.start_time == start_time => cached,
                _ => {
                    let raw_name = p.name().to_string_lossy();
                    let name = sanitize_os_string(&raw_name, 72);
                    let exe_raw = p
                        .exe()
                        .map(|path| path.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let executable_path = sanitize_os_string(&exe_raw, 220);
                    let app_group = derive_app_group(&name, &executable_path);
                    let raw_cmd: Vec<String> = p
                        .cmd()
                        .iter()
                        .map(|s| s.to_string_lossy().to_string())
                        .collect();
                    let cmd_preview = if raw_cmd.is_empty() {
                        name.clone()
                    } else {
                        redact_cmdline(&raw_cmd, 180)
                    };
                    let is_protected = is_protected_system_process(pid, &name);
                    let is_background = classify_background(ppid, &name, &executable_path);

                    self.proc_meta_cache.insert(
                        pid,
                        CachedProcMeta {
                            start_time,
                            name,
                            app_group,
                            executable_path,
                            cmd_preview,
                            is_protected,
                            is_background,
                        },
                    );
                    &self.proc_meta_cache[&pid]
                }
            };

            let du = p.disk_usage();
            let (prev_r, prev_w) = self
                .prev_disk_totals
                .insert(pid, (du.total_read_bytes, du.total_written_bytes))
                .unwrap_or((du.total_read_bytes, du.total_written_bytes));
            let delta_r = du.total_read_bytes.saturating_sub(prev_r);
            let delta_w = du.total_written_bytes.saturating_sub(prev_w);
            let read_bps = (delta_r as f64 / elapsed_secs) as u64;
            let write_bps = (delta_w as f64 / elapsed_secs) as u64;

            agg_read_bps = agg_read_bps.saturating_add(read_bps);
            agg_write_bps = agg_write_bps.saturating_add(write_bps);
            agg_total_read = agg_total_read.saturating_add(du.total_read_bytes);
            agg_total_write = agg_total_write.saturating_add(du.total_written_bytes);

            processes.push(ProcessEntry {
                pid,
                ppid,
                name: meta.name.clone(),
                app_group: meta.app_group.clone(),
                executable_path: meta.executable_path.clone(),
                cmd_preview: meta.cmd_preview.clone(),
                status: format!("{:?}", p.status()),
                cpu_pct: (p.cpu_usage() * 10.0).round() / 10.0,
                memory_bytes: p.memory(),
                virtual_bytes: p.virtual_memory(),
                disk_read_bps: read_bps,
                disk_write_bps: write_bps,
                run_time_secs: p.run_time(),
                children_count: child_counts.get(&pid).copied().unwrap_or(0),
                is_background: meta.is_background,
                is_protected: meta.is_protected,
                anomaly_score: 0.0,
            });
        }

        // Volumes
        let volumes: Vec<VolumeInfo> = self
            .disks
            .iter()
            .take(8)
            .map(|d| VolumeInfo {
                name: sanitize_os_string(&d.name().to_string_lossy(), 48),
                mount_point: sanitize_os_string(&d.mount_point().to_string_lossy(), 96),
                fs_type: sanitize_os_string(&d.file_system().to_string_lossy(), 24),
                available_bytes: d.available_space(),
                total_bytes: d.total_space(),
            })
            .collect();

        let disk = DiskMetrics {
            read_bytes_per_sec: agg_read_bps,
            write_bytes_per_sec: agg_write_bps,
            total_read_bytes: agg_total_read,
            total_write_bytes: agg_total_write,
            volumes,
        };

        // Throttled OS IPC discovery (every 4 seconds) so 1s telemetry loop stays ultra-fast
        let should_scan_ipc = match self.last_ipc_scan_at {
            None => true,
            Some(prev) => now_instant.duration_since(prev).as_secs() >= 4,
        };
        if should_scan_ipc {
            self.cached_ipc_channels = discover_ipc_channels(&processes);
            self.last_ipc_scan_at = Some(now_instant);
        }

        // Analyze anomalies, group apps, and score slowdowns
        let (apps, new_anomalies, slowdown) = self.analyzer.analyze(
            now_ms,
            sampling_interval_ms,
            &cpu,
            &memory,
            &disk,
            &mut processes,
            &self.cached_ipc_channels,
        );

        // Sort processes by resource relevance (CPU desc, then memory desc)
        processes.sort_by(|a, b| {
            b.cpu_pct
                .partial_cmp(&a.cpu_pct)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.memory_bytes.cmp(&a.memory_bytes))
        });

        let top_app_name = apps
            .first()
            .map(|a| a.app_name.clone())
            .unwrap_or_else(|| "Idle".to_string());
        let top_app_cpu_pct = apps.first().map(|a| a.total_cpu_pct).unwrap_or(0.0);

        let timeline_point = TimelinePoint {
            timestamp_ms: now_ms,
            cpu_pct: cpu.total_usage_pct,
            memory_pct: memory.pressure_pct,
            memory_used_bytes: memory.used_bytes,
            disk_bps: disk.read_bytes_per_sec.saturating_add(disk.write_bytes_per_sec),
            net_bps: network.rx_bytes_per_sec.saturating_add(network.tx_bytes_per_sec),
            contention_score: slowdown.contention_score,
            process_count: processes.len() as u32,
            top_app_name,
            top_app_cpu_pct,
        };

        let _ = store.record_tick(&timeline_point, &processes, &new_anomalies, &slowdown);

        let recent_anomalies = store.query_recent_anomalies(50).unwrap_or_default();

        let snapshot = SystemSnapshot {
            timestamp_ms: now_ms,
            sampling_interval_ms,
            host: self.host.clone(),
            cpu,
            memory,
            disk,
            network,
            processes,
            apps,
            ipc_channels: self.cached_ipc_channels.clone(),
            anomalies: recent_anomalies,
            slowdown,
        };

        (snapshot, new_anomalies)
    }

    pub fn build_process_detail(
        &self,
        pid: u32,
        latest: &SystemSnapshot,
        store: &MetricsStore,
    ) -> Option<ProcessDetail> {
        let proc_entry = latest.processes.iter().find(|p| p.pid == pid)?.clone();

        let parent = proc_entry.ppid.and_then(|ppid| {
            latest.processes.iter().find(|p| p.pid == ppid).map(|p| ProcessSummary {
                pid: p.pid,
                name: p.name.clone(),
                app_group: p.app_group.clone(),
                cpu_pct: p.cpu_pct,
                memory_bytes: p.memory_bytes,
            })
        });

        let mut children: Vec<ProcessSummary> = latest
            .processes
            .iter()
            .filter(|p| p.ppid == Some(pid))
            .map(|p| ProcessSummary {
                pid: p.pid,
                name: p.name.clone(),
                app_group: p.app_group.clone(),
                cpu_pct: p.cpu_pct,
                memory_bytes: p.memory_bytes,
            })
            .collect();
        children.sort_by(|a, b| {
            b.cpu_pct
                .partial_cmp(&a.cpu_pct)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        let ipc_channels = latest
            .ipc_channels
            .iter()
            .filter(|ch| ch.source_pid == pid || ch.target_pid == pid)
            .cloned()
            .collect();

        let recent_anomalies = store.query_process_anomalies(pid, 20).unwrap_or_default();
        let history = store.query_process_history(pid, 120).unwrap_or_default();

        Some(ProcessDetail {
            process: proc_entry,
            parent,
            children,
            ipc_channels,
            recent_anomalies,
            history,
        })
    }

    /// Safely terminate a user-owned, non-protected process.
    pub fn terminate_process(&mut self, pid: u32) -> Result<String, String> {
        if pid <= 1 || pid == std::process::id() {
            return Err("Refusing to terminate kernel, init, or Sightglass itself.".to_string());
        }

        let target_pid = Pid::from_u32(pid);
        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[target_pid]),
            true,
            ProcessRefreshKind::nothing().with_user(UpdateKind::Always),
        );

        let Some(process) = self.sys.process(target_pid) else {
            return Err(format!("Process {pid} is no longer running."));
        };

        let name = sanitize_os_string(&process.name().to_string_lossy(), 72);
        if is_protected_system_process(pid, &name) {
            return Err(format!("Refusing to terminate protected system process '{name}'."));
        }

        // Security: verify current user owns target process on Unix before sending signal
        #[cfg(unix)]
        {
            if let Some(uid) = process.user_id() {
                let current_uid = unsafe { libc::geteuid() };
                if **uid != current_uid {
                    return Err(format!(
                        "Permission denied: process '{name}' (PID {pid}) belongs to another user."
                    ));
                }
            }
        }

        if process.kill() {
            Ok(format!("Sent termination signal to {name} (PID {pid})."))
        } else {
            Err(format!("OS denied termination signal for {name} (PID {pid})."))
        }
    }
}

fn classify_background(ppid: Option<u32>, name: &str, exe_path: &str) -> bool {
    let lower_name = name.to_ascii_lowercase();
    let lower_path = exe_path.to_ascii_lowercase();

    if lower_path.contains("/system/library/")
        || lower_path.contains("/usr/libexec/")
        || lower_path.contains("/usr/sbin/")
        || lower_path.contains("/sbin/")
        || lower_path.contains("systemd")
        || lower_name.ends_with('d') && ppid == Some(1)
        || lower_name.contains("helper")
        || lower_name.contains("daemon")
        || lower_name.contains("agent")
        || lower_name.contains("worker")
        || lower_name.contains("service")
    {
        return true;
    }

    !lower_path.contains(".app/contents/macos/") && ppid == Some(1)
}
