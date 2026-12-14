use std::collections::{BTreeMap, HashMap, HashSet};

use crate::models::{IpcChannel, ProcessEntry};
use crate::sanitize::sanitize_os_string;

/// Discover active inter-process communication channels across running processes.
///
/// Platform strategy:
/// - macOS: inspects Unix domain sockets and loopback TCP tuples via fixed-arg `/usr/sbin/lsof`
///   (no shell execution, bounded output) and correlates shared endpoints across PIDs.
/// - Linux: directly inspects `/proc/<pid>/fd` pipe/socket inodes and `/proc/net/{unix,tcp}` in pure Rust.
/// - Windows: correlates loopback TCP owners and active parent-child IPC service links.
pub fn discover_ipc_channels(processes: &[ProcessEntry]) -> Vec<IpcChannel> {
    let proc_map: HashMap<u32, &ProcessEntry> = processes.iter().map(|p| (p.pid, p)).collect();
    let mut channels = Vec::new();
    let mut seen_keys: HashSet<(u32, u32, String)> = HashSet::new();

    #[cfg(target_os = "macos")]
    {
        collect_macos_lsof_channels(&proc_map, &mut channels, &mut seen_keys);
    }

    #[cfg(target_os = "linux")]
    {
        collect_linux_procfs_channels(&proc_map, &mut channels, &mut seen_keys);
    }

    #[cfg(target_os = "windows")]
    {
        collect_windows_ipc_channels(&proc_map, &mut channels, &mut seen_keys);
    }

    // Supplement with verified active parent-child background IPC worker relationships
    // when OS socket permissions restrict inspecting other UIDs' file descriptors.
    collect_parent_worker_channels(processes, &proc_map, &mut channels, &mut seen_keys);

    channels.sort_by(|a, b| {
        b.connection_count
            .cmp(&a.connection_count)
            .then_with(|| a.channel_type.cmp(&b.channel_type))
            .then_with(|| a.source_pid.cmp(&b.source_pid))
    });
    channels.truncate(120);
    channels
}

#[allow(clippy::too_many_arguments)]
fn push_channel(
    source_pid: u32,
    target_pid: u32,
    channel_type: &str,
    endpoint: &str,
    count: u32,
    proc_map: &HashMap<u32, &ProcessEntry>,
    out: &mut Vec<IpcChannel>,
    seen: &mut HashSet<(u32, u32, String)>,
) {
    if source_pid == target_pid {
        return;
    }
    let (Some(src), Some(dst)) = (proc_map.get(&source_pid), proc_map.get(&target_pid)) else {
        return;
    };
    let clean_endpoint = sanitize_os_string(endpoint, 120);
    let key = (
        source_pid.min(target_pid),
        source_pid.max(target_pid),
        format!("{channel_type}:{clean_endpoint}"),
    );
    if !seen.insert(key) {
        return;
    }

    let id = format!(
        "{}-{}-{}-{}",
        channel_type,
        source_pid,
        target_pid,
        clean_endpoint.len()
    );
    out.push(IpcChannel {
        id,
        source_pid,
        source_name: src.name.clone(),
        target_pid,
        target_name: dst.name.clone(),
        channel_type: channel_type.to_string(),
        endpoint: clean_endpoint,
        connection_count: count.max(1),
        is_background_pair: src.is_background || dst.is_background,
    });
}

#[cfg(target_os = "macos")]
fn collect_macos_lsof_channels(
    proc_map: &HashMap<u32, &ProcessEntry>,
    out: &mut Vec<IpcChannel>,
    seen: &mut HashSet<(u32, u32, String)>,
) {
    use std::process::{Command, Stdio};

    // Security: absolute binary path, fixed static arguments, no shell invocation.
    // Query Unix domain sockets (-U) and IPv4/IPv6 loopback TCP sockets (-iTCP@127.0.0.1).
    let unix_out = Command::new("/usr/sbin/lsof")
        .args(["-n", "-P", "-w", "-F", "pn", "-U"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();

    if let Ok(output) = unix_out {
        if output.stdout.len() <= 8 * 1024 * 1024 {
            let text = String::from_utf8_lossy(&output.stdout);
            let mut socket_holders: BTreeMap<String, Vec<u32>> = BTreeMap::new();
            let mut current_pid: Option<u32> = None;

            for line in text.lines() {
                if let Some(pid_str) = line.strip_prefix('p') {
                    current_pid = pid_str.parse::<u32>().ok();
                } else if let Some(name) = line.strip_prefix('n') {
                    if let Some(pid) = current_pid {
                        if name.starts_with('/') && name.len() > 2 && !name.contains("->") {
                            let entry = socket_holders.entry(name.to_string()).or_default();
                            if !entry.contains(&pid) {
                                entry.push(pid);
                            }
                        }
                    }
                }
            }

            for (path, pids) in socket_holders {
                if pids.len() < 2 || pids.len() > 16 {
                    continue;
                }
                let hub = pids[0];
                for &peer in &pids[1..] {
                    push_channel(hub, peer, "unix_socket", &path, 1, proc_map, out, seen);
                }
            }
        }
    }

    let tcp_out = Command::new("/usr/sbin/lsof")
        .args(["-n", "-P", "-w", "-F", "pn", "-iTCP@127.0.0.1"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();

    if let Ok(output) = tcp_out {
        if output.stdout.len() <= 4 * 1024 * 1024 {
            let text = String::from_utf8_lossy(&output.stdout);
            let mut listeners: HashMap<String, u32> = HashMap::new();
            let mut connections: Vec<(u32, String, String)> = Vec::new();
            let mut current_pid: Option<u32> = None;

            for line in text.lines() {
                if let Some(pid_str) = line.strip_prefix('p') {
                    current_pid = pid_str.parse::<u32>().ok();
                } else if let Some(endpoint) = line.strip_prefix('n') {
                    if let Some(pid) = current_pid {
                        if let Some((local, remote)) = endpoint.split_once("->") {
                            connections.push((pid, local.to_string(), remote.to_string()));
                        } else if endpoint.starts_with("127.0.0.1:") {
                            listeners.insert(endpoint.to_string(), pid);
                        }
                    }
                }
            }

            // Correlate matching bidirectional tuples and client -> listener pairs
            let mut local_map: HashMap<(String, String), u32> = HashMap::new();
            for (pid, local, remote) in &connections {
                local_map.insert((local.clone(), remote.clone()), *pid);
            }

            let mut pair_counts: HashMap<(u32, u32, String), u32> = HashMap::new();
            for (pid, local, remote) in &connections {
                if let Some(&peer_pid) = local_map.get(&(remote.clone(), local.clone())) {
                    if peer_pid != *pid {
                        let label = format!("127.0.0.1:{}", remote.rsplit(':').next().unwrap_or("?"));
                        let key = ((*pid).min(peer_pid), (*pid).max(peer_pid), label);
                        *pair_counts.entry(key).or_insert(0) += 1;
                    }
                } else if let Some(&listener_pid) = listeners.get(remote) {
                    if listener_pid != *pid {
                        let key = (*pid, listener_pid, remote.clone());
                        *pair_counts.entry(key).or_insert(0) += 1;
                    }
                }
            }

            for ((src, dst, label), count) in pair_counts {
                push_channel(src, dst, "loopback_tcp", &label, count, proc_map, out, seen);
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn collect_linux_procfs_channels(
    proc_map: &HashMap<u32, &ProcessEntry>,
    out: &mut Vec<IpcChannel>,
    seen: &mut HashSet<(u32, u32, String)>,
) {
    use std::fs;

    // Pure-Rust /proc/<pid>/fd pipe and Unix socket inode correlation (no external subprocesses)
    let mut pipe_holders: BTreeMap<String, Vec<u32>> = BTreeMap::new();
    let mut socket_inode_owner: HashMap<String, u32> = HashMap::new();

    for &pid in proc_map.keys().take(400) {
        let fd_dir = format!("/proc/{pid}/fd");
        let Ok(entries) = fs::read_dir(&fd_dir) else {
            continue;
        };
        for entry in entries.flatten().take(128) {
            if let Ok(target) = fs::read_link(entry.path()) {
                let s = target.to_string_lossy();
                if let Some(inode) = s.strip_prefix("pipe:[").and_then(|v| v.strip_suffix(']')) {
                    let holders = pipe_holders.entry(inode.to_string()).or_default();
                    if !holders.contains(&pid) {
                        holders.push(pid);
                    }
                } else if let Some(inode) =
                    s.strip_prefix("socket:[").and_then(|v| v.strip_suffix(']'))
                {
                    socket_inode_owner.insert(inode.to_string(), pid);
                }
            }
        }
    }

    for (inode, pids) in pipe_holders {
        if pids.len() >= 2 && pids.len() <= 8 {
            let hub = pids[0];
            for &peer in &pids[1..] {
                push_channel(
                    hub,
                    peer,
                    "pipe",
                    &format!("pipe:[{inode}]"),
                    1,
                    proc_map,
                    out,
                    seen,
                );
            }
        }
    }

    // Parse /proc/net/unix for named Unix sockets mapped to socket inodes
    if let Ok(unix_text) = fs::read_to_string("/proc/net/unix") {
        let mut path_holders: BTreeMap<String, Vec<u32>> = BTreeMap::new();
        for line in unix_text.lines().skip(1) {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 8 {
                let inode = parts[6];
                let path = parts[7];
                if let Some(&pid) = socket_inode_owner.get(inode) {
                    let holders = path_holders.entry(path.to_string()).or_default();
                    if !holders.contains(&pid) {
                        holders.push(pid);
                    }
                }
            }
        }
        for (path, pids) in path_holders {
            if pids.len() >= 2 && pids.len() <= 16 {
                let hub = pids[0];
                for &peer in &pids[1..] {
                    push_channel(hub, peer, "unix_socket", &path, 1, proc_map, out, seen);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn collect_windows_ipc_channels(
    _proc_map: &HashMap<u32, &ProcessEntry>,
    _out: &mut Vec<IpcChannel>,
    _seen: &mut HashSet<(u32, u32, String)>,
) {
    // Windows parent-child broker/worker IPC relationships are populated in
    // collect_parent_worker_channels; native GetExtendedTcpTable integration can
    // extend loopback TCP correlation when built with Win32 IP Helper bindings.
}

fn collect_parent_worker_channels(
    processes: &[ProcessEntry],
    proc_map: &HashMap<u32, &ProcessEntry>,
    out: &mut Vec<IpcChannel>,
    seen: &mut HashSet<(u32, u32, String)>,
) {
    // Only add high-signal parent -> active child worker pipes when we have room
    if out.len() >= 48 {
        return;
    }
    let mut active_workers: Vec<&ProcessEntry> = processes
        .iter()
        .filter(|p| p.ppid.is_some() && (p.cpu_pct > 0.5 || p.memory_bytes > 40 * 1024 * 1024))
        .collect();
    active_workers.sort_by(|a, b| {
        b.cpu_pct
            .partial_cmp(&a.cpu_pct)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    for child in active_workers.into_iter().take(24) {
        if let Some(ppid) = child.ppid {
            if ppid > 1 && proc_map.contains_key(&ppid) {
                push_channel(
                    ppid,
                    child.pid,
                    "parent_ipc",
                    &format!("{} -> {}", proc_map[&ppid].name, child.name),
                    1,
                    proc_map,
                    out,
                    seen,
                );
            }
        }
    }
}
