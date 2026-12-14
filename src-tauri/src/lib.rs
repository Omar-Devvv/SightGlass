mod analyzer;
mod commands;
mod models;
mod monitor;
mod os_ipc;
mod sanitize;
mod storage;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use tauri::{Emitter, Manager};

use crate::commands::AppState;
use crate::monitor::MonitoringEngine;
use crate::storage::MetricsStore;

const DEFAULT_INTERVAL_MS: u64 = 1_000;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            let db_path = data_dir.join("sightglass.db");
            let store = Arc::new(
                MetricsStore::open_at(&db_path)
                    .map_err(|e| std::io::Error::other(e.to_string()))?,
            );

            let mut engine = MonitoringEngine::new();
            let (initial_snapshot, _) = engine.sample(DEFAULT_INTERVAL_MS, &store);

            let engine = Arc::new(Mutex::new(engine));
            let latest_snapshot = Arc::new(Mutex::new(initial_snapshot));
            let sampling_interval_ms = Arc::new(AtomicU64::new(DEFAULT_INTERVAL_MS));

            app.manage(AppState {
                engine: Arc::clone(&engine),
                store: Arc::clone(&store),
                latest_snapshot: Arc::clone(&latest_snapshot),
                sampling_interval_ms: Arc::clone(&sampling_interval_ms),
            });

            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let interval_ms = sampling_interval_ms
                        .load(Ordering::Relaxed)
                        .clamp(500, 10_000);
                    tokio::time::sleep(Duration::from_millis(interval_ms)).await;

                    let engine_clone = Arc::clone(&engine);
                    let store_clone = Arc::clone(&store);
                    let tick_result = tokio::task::spawn_blocking(move || {
                        let mut guard = engine_clone.lock();
                        guard.sample(interval_ms, &store_clone)
                    })
                    .await;

                    if let Ok((snapshot, new_anomalies)) = tick_result {
                        *latest_snapshot.lock() = snapshot.clone();
                        let _ = app_handle.emit("sightglass://telemetry-tick", &snapshot);
                        for anomaly in new_anomalies {
                            let _ = app_handle.emit("sightglass://anomaly-detected", &anomaly);
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_live_snapshot,
            commands::get_timeline,
            commands::get_process_detail,
            commands::get_anomalies,
            commands::get_ipc_channels,
            commands::acknowledge_anomaly,
            commands::set_sampling_interval,
            commands::terminate_process,
            commands::export_diagnostics_json,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sightglass");
}
