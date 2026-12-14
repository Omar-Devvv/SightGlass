use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use chrono::Utc;
use parking_lot::Mutex;
use tauri::State;
use uuid::Uuid;

use crate::models::{
    AnomalyEvent, IpcChannel, ProcessDetail, SystemSnapshot, TimelineResponse,
};
use crate::monitor::MonitoringEngine;
use crate::storage::MetricsStore;

pub struct AppState {
    pub engine: Arc<Mutex<MonitoringEngine>>,
    pub store: Arc<MetricsStore>,
    pub latest_snapshot: Arc<Mutex<SystemSnapshot>>,
    pub sampling_interval_ms: Arc<AtomicU64>,
}

#[tauri::command]
pub fn get_live_snapshot(state: State<'_, AppState>) -> Result<SystemSnapshot, String> {
    Ok(state.latest_snapshot.lock().clone())
}

#[tauri::command]
pub fn get_timeline(
    range_minutes: u32,
    state: State<'_, AppState>,
) -> Result<TimelineResponse, String> {
    // Security: strict allowlist of time ranges to prevent unbounded SQLite scans
    let safe_range = match range_minutes {
        5 | 15 | 30 | 60 | 120 | 360 | 1440 => range_minutes,
        _ => return Err("Unsupported range. Allowed values: 5, 15, 30, 60, 120, 360, 1440 minutes.".into()),
    };

    state
        .store
        .query_timeline(safe_range, Utc::now().timestamp_millis())
        .map_err(|_| "Failed to read historical metrics from local database.".to_string())
}

#[tauri::command]
pub fn get_process_detail(
    pid: u32,
    state: State<'_, AppState>,
) -> Result<ProcessDetail, String> {
    if pid == 0 {
        return Err("Invalid PID.".to_string());
    }
    let latest = state.latest_snapshot.lock().clone();
    let engine = state.engine.lock();
    engine
        .build_process_detail(pid, &latest, &state.store)
        .ok_or_else(|| format!("Process {pid} not found in current snapshot."))
}

#[tauri::command]
pub fn get_anomalies(
    limit: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<AnomalyEvent>, String> {
    let bounded = limit.unwrap_or(50).clamp(1, 200) as usize;
    state
        .store
        .query_recent_anomalies(bounded)
        .map_err(|_| "Failed to query anomaly log.".to_string())
}

#[tauri::command]
pub fn get_ipc_channels(state: State<'_, AppState>) -> Result<Vec<IpcChannel>, String> {
    Ok(state.latest_snapshot.lock().ipc_channels.clone())
}

#[tauri::command]
pub fn acknowledge_anomaly(
    anomaly_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    // Security: validate UUID format before hitting SQLite
    if Uuid::parse_str(&anomaly_id).is_err() {
        return Err("Invalid anomaly identifier format.".to_string());
    }
    state
        .store
        .acknowledge_anomaly(&anomaly_id)
        .map_err(|_| "Failed to update anomaly state.".to_string())
}

#[tauri::command]
pub fn set_sampling_interval(
    interval_ms: u64,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    if !(500..=10_000).contains(&interval_ms) {
        return Err("Sampling interval must be between 500 ms and 10000 ms.".to_string());
    }
    state.sampling_interval_ms.store(interval_ms, Ordering::Relaxed);
    Ok(interval_ms)
}

#[tauri::command]
pub fn terminate_process(
    pid: u32,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let mut engine = state.engine.lock();
    engine.terminate_process(pid)
}

#[tauri::command]
pub fn export_diagnostics_json(state: State<'_, AppState>) -> Result<String, String> {
    let snapshot = state.latest_snapshot.lock().clone();
    serde_json::to_string_pretty(&snapshot)
        .map_err(|_| "Failed to serialize diagnostics snapshot.".to_string())
}
