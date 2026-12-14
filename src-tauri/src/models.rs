use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSummary {
    pub hostname: String,
    pub os_name: String,
    pub os_version: String,
    pub kernel_version: String,
    pub arch: String,
    pub physical_cores: usize,
    pub logical_cores: usize,
    pub total_memory_bytes: u64,
    pub total_swap_bytes: u64,
    pub uptime_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuMetrics {
    pub total_usage_pct: f32,
    pub per_core_pct: Vec<f32>,
    pub load_avg_1m: f64,
    pub load_avg_5m: f64,
    pub load_avg_15m: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMetrics {
    pub used_bytes: u64,
    pub available_bytes: u64,
    pub total_bytes: u64,
    pub swap_used_bytes: u64,
    pub swap_total_bytes: u64,
    pub pressure_pct: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeInfo {
    pub name: String,
    pub mount_point: String,
    pub fs_type: String,
    pub available_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskMetrics {
    pub read_bytes_per_sec: u64,
    pub write_bytes_per_sec: u64,
    pub total_read_bytes: u64,
    pub total_write_bytes: u64,
    pub volumes: Vec<VolumeInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceTraffic {
    pub name: String,
    pub rx_bytes_per_sec: u64,
    pub tx_bytes_per_sec: u64,
    pub total_rx_bytes: u64,
    pub total_tx_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMetrics {
    pub rx_bytes_per_sec: u64,
    pub tx_bytes_per_sec: u64,
    pub total_rx_bytes: u64,
    pub total_tx_bytes: u64,
    pub active_interfaces: Vec<InterfaceTraffic>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessEntry {
    pub pid: u32,
    pub ppid: Option<u32>,
    pub name: String,
    pub app_group: String,
    pub executable_path: String,
    pub cmd_preview: String,
    pub status: String,
    pub cpu_pct: f32,
    pub memory_bytes: u64,
    pub virtual_bytes: u64,
    pub disk_read_bps: u64,
    pub disk_write_bps: u64,
    pub run_time_secs: u64,
    pub children_count: usize,
    pub is_background: bool,
    pub is_protected: bool,
    pub anomaly_score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConsumer {
    pub app_name: String,
    pub lead_pid: u32,
    pub process_count: usize,
    pub total_cpu_pct: f32,
    pub total_memory_bytes: u64,
    pub total_disk_bps: u64,
    pub ipc_link_count: usize,
    pub slowdown_impact_score: f32,
    pub primary_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcChannel {
    pub id: String,
    pub source_pid: u32,
    pub source_name: String,
    pub target_pid: u32,
    pub target_name: String,
    pub channel_type: String,
    pub endpoint: String,
    pub connection_count: u32,
    pub is_background_pair: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnomalyEvent {
    pub id: String,
    pub timestamp_ms: i64,
    pub severity: String,
    pub category: String,
    pub pid: Option<u32>,
    pub process_name: String,
    pub app_group: String,
    pub metric_label: String,
    pub baseline_value: f64,
    pub observed_value: f64,
    pub z_score: f64,
    pub summary: String,
    pub acknowledged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlowdownCulprit {
    pub app_name: String,
    pub lead_pid: u32,
    pub process_count: usize,
    pub impact_score: f32,
    pub cpu_pct: f32,
    pub memory_bytes: u64,
    pub disk_bps: u64,
    pub sustained_secs: u64,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlowdownAssessment {
    pub contention_score: f32,
    pub state: String,
    pub headline: String,
    pub cpu_pressure_pct: f32,
    pub memory_pressure_pct: f32,
    pub io_pressure_pct: f32,
    pub culprits: Vec<SlowdownCulprit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlowdownIncident {
    pub id: String,
    pub started_at_ms: i64,
    pub peak_at_ms: i64,
    pub peak_score: f32,
    pub lead_app: String,
    pub lead_pid: u32,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelinePoint {
    pub timestamp_ms: i64,
    pub cpu_pct: f32,
    pub memory_pct: f32,
    pub memory_used_bytes: u64,
    pub disk_bps: u64,
    pub net_bps: u64,
    pub contention_score: f32,
    pub process_count: u32,
    pub top_app_name: String,
    pub top_app_cpu_pct: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineResponse {
    pub range_minutes: u32,
    pub points: Vec<TimelinePoint>,
    pub anomalies: Vec<AnomalyEvent>,
    pub incidents: Vec<SlowdownIncident>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMetricSample {
    pub timestamp_ms: i64,
    pub cpu_pct: f32,
    pub memory_bytes: u64,
    pub disk_bps: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessSummary {
    pub pid: u32,
    pub name: String,
    pub app_group: String,
    pub cpu_pct: f32,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDetail {
    pub process: ProcessEntry,
    pub parent: Option<ProcessSummary>,
    pub children: Vec<ProcessSummary>,
    pub ipc_channels: Vec<IpcChannel>,
    pub recent_anomalies: Vec<AnomalyEvent>,
    pub history: Vec<ProcessMetricSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSnapshot {
    pub timestamp_ms: i64,
    pub sampling_interval_ms: u64,
    pub host: HostSummary,
    pub cpu: CpuMetrics,
    pub memory: MemoryMetrics,
    pub disk: DiskMetrics,
    pub network: NetworkMetrics,
    pub processes: Vec<ProcessEntry>,
    pub apps: Vec<AppConsumer>,
    pub ipc_channels: Vec<IpcChannel>,
    pub anomalies: Vec<AnomalyEvent>,
    pub slowdown: SlowdownAssessment,
}
