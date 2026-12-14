use std::path::Path;

use parking_lot::Mutex;
use rusqlite::{params, Connection};
use thiserror::Error;
use uuid::Uuid;

use crate::models::{
    AnomalyEvent, ProcessEntry, ProcessMetricSample, SlowdownAssessment, SlowdownIncident,
    TimelinePoint, TimelineResponse,
};

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("database error: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("filesystem error: {0}")]
    Io(#[from] std::io::Error),
}

pub struct MetricsStore {
    conn: Mutex<Connection>,
    active_incident_id: Mutex<Option<String>>,
    sample_counter: Mutex<u64>,
}

impl MetricsStore {
    pub fn open_at(db_path: &Path) -> Result<Self, StorageError> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
            }
        }

        let conn = Connection::open(db_path)?;

        // Security: restrict local SQLite telemetry DB to current user only (0600)
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(db_path, std::fs::Permissions::from_mode(0o600));
        }

        Self::init(conn)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, StorageError> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, StorageError> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA temp_store = MEMORY;

            CREATE TABLE IF NOT EXISTS metrics_samples (
                timestamp_ms     INTEGER PRIMARY KEY,
                cpu_pct          REAL NOT NULL,
                memory_pct       REAL NOT NULL,
                memory_used_bytes INTEGER NOT NULL,
                disk_bps         INTEGER NOT NULL,
                net_bps          INTEGER NOT NULL,
                contention_score REAL NOT NULL,
                process_count    INTEGER NOT NULL,
                top_app_name     TEXT NOT NULL,
                top_app_cpu_pct  REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS process_snapshots (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp_ms  INTEGER NOT NULL,
                pid           INTEGER NOT NULL,
                name          TEXT NOT NULL,
                app_group     TEXT NOT NULL,
                cpu_pct       REAL NOT NULL,
                memory_bytes  INTEGER NOT NULL,
                disk_bps      INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_proc_snap_pid_ts
                ON process_snapshots (pid, timestamp_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_proc_snap_ts
                ON process_snapshots (timestamp_ms DESC);

            CREATE TABLE IF NOT EXISTS anomaly_events (
                id              TEXT PRIMARY KEY,
                timestamp_ms    INTEGER NOT NULL,
                severity        TEXT NOT NULL,
                category        TEXT NOT NULL,
                pid             INTEGER,
                process_name    TEXT NOT NULL,
                app_group       TEXT NOT NULL,
                metric_label    TEXT NOT NULL,
                baseline_value  REAL NOT NULL,
                observed_value  REAL NOT NULL,
                z_score         REAL NOT NULL,
                summary         TEXT NOT NULL,
                acknowledged    INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_anomalies_ts
                ON anomaly_events (timestamp_ms DESC);

            CREATE TABLE IF NOT EXISTS slowdown_incidents (
                id             TEXT PRIMARY KEY,
                started_at_ms  INTEGER NOT NULL,
                peak_at_ms     INTEGER NOT NULL,
                peak_score     REAL NOT NULL,
                lead_app       TEXT NOT NULL,
                lead_pid       INTEGER NOT NULL,
                explanation    TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_incidents_ts
                ON slowdown_incidents (peak_at_ms DESC);
            ",
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
            active_incident_id: Mutex::new(None),
            sample_counter: Mutex::new(0),
        })
    }

    pub fn record_tick(
        &self,
        point: &TimelinePoint,
        top_processes: &[ProcessEntry],
        new_anomalies: &[AnomalyEvent],
        slowdown: &SlowdownAssessment,
    ) -> Result<(), StorageError> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;

        tx.execute(
            "INSERT OR REPLACE INTO metrics_samples
             (timestamp_ms, cpu_pct, memory_pct, memory_used_bytes, disk_bps, net_bps,
              contention_score, process_count, top_app_name, top_app_cpu_pct)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                point.timestamp_ms,
                point.cpu_pct,
                point.memory_pct,
                point.memory_used_bytes as i64,
                point.disk_bps as i64,
                point.net_bps as i64,
                point.contention_score,
                point.process_count as i64,
                point.top_app_name,
                point.top_app_cpu_pct,
            ],
        )?;

        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO process_snapshots
                 (timestamp_ms, pid, name, app_group, cpu_pct, memory_bytes, disk_bps)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            // Persist top 25 active processes per tick for responsive per-PID history
            for p in top_processes.iter().take(25) {
                stmt.execute(params![
                    point.timestamp_ms,
                    p.pid as i64,
                    p.name,
                    p.app_group,
                    p.cpu_pct,
                    p.memory_bytes as i64,
                    p.disk_read_bps.saturating_add(p.disk_write_bps) as i64,
                ])?;
            }
        }

        if !new_anomalies.is_empty() {
            let mut stmt = tx.prepare_cached(
                "INSERT OR IGNORE INTO anomaly_events
                 (id, timestamp_ms, severity, category, pid, process_name, app_group,
                  metric_label, baseline_value, observed_value, z_score, summary, acknowledged)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            )?;
            for ev in new_anomalies {
                stmt.execute(params![
                    ev.id,
                    ev.timestamp_ms,
                    ev.severity,
                    ev.category,
                    ev.pid.map(|v| v as i64),
                    ev.process_name,
                    ev.app_group,
                    ev.metric_label,
                    ev.baseline_value,
                    ev.observed_value,
                    ev.z_score,
                    ev.summary,
                    if ev.acknowledged { 1 } else { 0 },
                ])?;
            }
        }

        // Track sustained slowdown episodes
        let mut active_id = self.active_incident_id.lock();
        if slowdown.contention_score >= 45.0 {
            if let Some(lead) = slowdown.culprits.first() {
                if let Some(existing_id) = active_id.as_ref() {
                    tx.execute(
                        "UPDATE slowdown_incidents
                         SET peak_at_ms = CASE WHEN ?1 > peak_score THEN ?2 ELSE peak_at_ms END,
                             peak_score = MAX(peak_score, ?1),
                             lead_app = CASE WHEN ?1 > peak_score THEN ?3 ELSE lead_app END,
                             lead_pid = CASE WHEN ?1 > peak_score THEN ?4 ELSE lead_pid END,
                             explanation = CASE WHEN ?1 > peak_score THEN ?5 ELSE explanation END
                         WHERE id = ?6",
                        params![
                            slowdown.contention_score,
                            point.timestamp_ms,
                            lead.app_name,
                            lead.lead_pid as i64,
                            lead.explanation,
                            existing_id,
                        ],
                    )?;
                } else {
                    let id = Uuid::new_v4().to_string();
                    tx.execute(
                        "INSERT INTO slowdown_incidents
                         (id, started_at_ms, peak_at_ms, peak_score, lead_app, lead_pid, explanation)
                         VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6)",
                        params![
                            id,
                            point.timestamp_ms,
                            slowdown.contention_score,
                            lead.app_name,
                            lead.lead_pid as i64,
                            lead.explanation,
                        ],
                    )?;
                    *active_id = Some(id);
                }
            }
        } else if slowdown.contention_score < 32.0 {
            *active_id = None;
        }

        // Periodic retention pruning every 60 ticks
        let mut count = self.sample_counter.lock();
        *count = count.wrapping_add(1);
        if *count % 60 == 0 {
            let cutoff_24h = point.timestamp_ms - 24 * 60 * 60 * 1000;
            let cutoff_2h = point.timestamp_ms - 2 * 60 * 60 * 1000;
            let cutoff_7d = point.timestamp_ms - 7 * 24 * 60 * 60 * 1000;
            tx.execute(
                "DELETE FROM metrics_samples WHERE timestamp_ms < ?1",
                params![cutoff_24h],
            )?;
            tx.execute(
                "DELETE FROM process_snapshots WHERE timestamp_ms < ?1",
                params![cutoff_2h],
            )?;
            tx.execute(
                "DELETE FROM anomaly_events WHERE timestamp_ms < ?1",
                params![cutoff_7d],
            )?;
            tx.execute(
                "DELETE FROM slowdown_incidents WHERE peak_at_ms < ?1",
                params![cutoff_7d],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    pub fn query_timeline(
        &self,
        range_minutes: u32,
        now_ms: i64,
    ) -> Result<TimelineResponse, StorageError> {
        let cutoff = now_ms - (range_minutes as i64) * 60 * 1000;
        let conn = self.conn.lock();

        let mut stmt = conn.prepare(
            "SELECT timestamp_ms, cpu_pct, memory_pct, memory_used_bytes, disk_bps, net_bps,
                    contention_score, process_count, top_app_name, top_app_cpu_pct
             FROM metrics_samples
             WHERE timestamp_ms >= ?1
             ORDER BY timestamp_ms ASC",
        )?;

        let all_points: Vec<TimelinePoint> = stmt
            .query_map(params![cutoff], |row| {
                Ok(TimelinePoint {
                    timestamp_ms: row.get(0)?,
                    cpu_pct: row.get(1)?,
                    memory_pct: row.get(2)?,
                    memory_used_bytes: row.get::<_, i64>(3)?.max(0) as u64,
                    disk_bps: row.get::<_, i64>(4)?.max(0) as u64,
                    net_bps: row.get::<_, i64>(5)?.max(0) as u64,
                    contention_score: row.get(6)?,
                    process_count: row.get::<_, i64>(7)?.max(0) as u32,
                    top_app_name: row.get(8)?,
                    top_app_cpu_pct: row.get(9)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        // Downsample deterministically to <= 240 points for crisp, fast chart rendering
        let points = downsample_points(all_points, 240);
        let anomalies = self.query_anomalies_locked(&conn, Some(cutoff), 100)?;
        let incidents = self.query_incidents_locked(&conn, cutoff, 40)?;

        Ok(TimelineResponse {
            range_minutes,
            points,
            anomalies,
            incidents,
        })
    }

    pub fn query_recent_anomalies(&self, limit: usize) -> Result<Vec<AnomalyEvent>, StorageError> {
        let conn = self.conn.lock();
        self.query_anomalies_locked(&conn, None, limit)
    }

    pub fn query_process_anomalies(
        &self,
        pid: u32,
        limit: usize,
    ) -> Result<Vec<AnomalyEvent>, StorageError> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, timestamp_ms, severity, category, pid, process_name, app_group,
                    metric_label, baseline_value, observed_value, z_score, summary, acknowledged
             FROM anomaly_events
             WHERE pid = ?1
             ORDER BY timestamp_ms DESC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![pid as i64, limit as i64], map_anomaly_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn query_process_history(
        &self,
        pid: u32,
        limit: usize,
    ) -> Result<Vec<ProcessMetricSample>, StorageError> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT timestamp_ms, cpu_pct, memory_bytes, disk_bps
             FROM process_snapshots
             WHERE pid = ?1
             ORDER BY timestamp_ms DESC
             LIMIT ?2",
        )?;
        let mut rows: Vec<ProcessMetricSample> = stmt
            .query_map(params![pid as i64, limit as i64], |row| {
                Ok(ProcessMetricSample {
                    timestamp_ms: row.get(0)?,
                    cpu_pct: row.get(1)?,
                    memory_bytes: row.get::<_, i64>(2)?.max(0) as u64,
                    disk_bps: row.get::<_, i64>(3)?.max(0) as u64,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows.reverse();
        Ok(rows)
    }

    pub fn acknowledge_anomaly(&self, id: &str) -> Result<bool, StorageError> {
        let conn = self.conn.lock();
        let affected = conn.execute(
            "UPDATE anomaly_events SET acknowledged = 1 WHERE id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }

    fn query_anomalies_locked(
        &self,
        conn: &Connection,
        since_ms: Option<i64>,
        limit: usize,
    ) -> Result<Vec<AnomalyEvent>, StorageError> {
        if let Some(cutoff) = since_ms {
            let mut stmt = conn.prepare(
                "SELECT id, timestamp_ms, severity, category, pid, process_name, app_group,
                        metric_label, baseline_value, observed_value, z_score, summary, acknowledged
                 FROM anomaly_events
                 WHERE timestamp_ms >= ?1
                 ORDER BY timestamp_ms DESC
                 LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![cutoff, limit as i64], map_anomaly_row)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, timestamp_ms, severity, category, pid, process_name, app_group,
                        metric_label, baseline_value, observed_value, z_score, summary, acknowledged
                 FROM anomaly_events
                 ORDER BY timestamp_ms DESC
                 LIMIT ?1",
            )?;
            let rows = stmt
                .query_map(params![limit as i64], map_anomaly_row)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        }
    }

    fn query_incidents_locked(
        &self,
        conn: &Connection,
        since_ms: i64,
        limit: usize,
    ) -> Result<Vec<SlowdownIncident>, StorageError> {
        let mut stmt = conn.prepare(
            "SELECT id, started_at_ms, peak_at_ms, peak_score, lead_app, lead_pid, explanation
             FROM slowdown_incidents
             WHERE peak_at_ms >= ?1
             ORDER BY peak_at_ms DESC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![since_ms, limit as i64], |row| {
                Ok(SlowdownIncident {
                    id: row.get(0)?,
                    started_at_ms: row.get(1)?,
                    peak_at_ms: row.get(2)?,
                    peak_score: row.get(3)?,
                    lead_app: row.get(4)?,
                    lead_pid: row.get::<_, i64>(5)?.max(0) as u32,
                    explanation: row.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}

fn map_anomaly_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AnomalyEvent> {
    Ok(AnomalyEvent {
        id: row.get(0)?,
        timestamp_ms: row.get(1)?,
        severity: row.get(2)?,
        category: row.get(3)?,
        pid: row.get::<_, Option<i64>>(4)?.map(|v| v.max(0) as u32),
        process_name: row.get(5)?,
        app_group: row.get(6)?,
        metric_label: row.get(7)?,
        baseline_value: row.get(8)?,
        observed_value: row.get(9)?,
        z_score: row.get(10)?,
        summary: row.get(11)?,
        acknowledged: row.get::<_, i64>(12)? != 0,
    })
}

fn downsample_points(points: Vec<TimelinePoint>, max_points: usize) -> Vec<TimelinePoint> {
    if points.len() <= max_points || max_points == 0 {
        return points;
    }
    let step = (points.len() as f64) / (max_points as f64);
    let mut out = Vec::with_capacity(max_points);
    for i in 0..max_points {
        let start = (i as f64 * step).floor() as usize;
        let end = (((i + 1) as f64 * step).floor() as usize).clamp(start + 1, points.len());
        let slice = &points[start..end];
        let peak = slice
            .iter()
            .max_by(|a, b| {
                a.contention_score
                    .partial_cmp(&b.contention_score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .unwrap_or(&slice[0]);
        out.push(peak.clone());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_and_queries_timeline_and_anomalies() {
        let store = MetricsStore::open_in_memory().expect("in-memory sqlite");
        let point = TimelinePoint {
            timestamp_ms: 1_700_000_000_000,
            cpu_pct: 42.5,
            memory_pct: 61.0,
            memory_used_bytes: 16 * 1024 * 1024 * 1024,
            disk_bps: 12_000_000,
            net_bps: 3_500_000,
            contention_score: 52.0,
            process_count: 148,
            top_app_name: "Rust Toolchain".to_string(),
            top_app_cpu_pct: 28.4,
        };
        let anomaly = AnomalyEvent {
            id: Uuid::new_v4().to_string(),
            timestamp_ms: 1_700_000_000_000,
            severity: "warning".to_string(),
            category: "cpu_spike".to_string(),
            pid: Some(9001),
            process_name: "rustc".to_string(),
            app_group: "Rust Toolchain".to_string(),
            metric_label: "CPU usage".to_string(),
            baseline_value: 8.0,
            observed_value: 92.0,
            z_score: 4.1,
            summary: "rustc jumped to 92.0% CPU".to_string(),
            acknowledged: false,
        };
        let slowdown = SlowdownAssessment {
            contention_score: 52.0,
            state: "elevated".to_string(),
            headline: "Elevated load".to_string(),
            cpu_pressure_pct: 55.0,
            memory_pressure_pct: 61.0,
            io_pressure_pct: 12.0,
            culprits: vec![],
        };

        store
            .record_tick(&point, &[], std::slice::from_ref(&anomaly), &slowdown)
            .expect("record tick");

        let timeline = store
            .query_timeline(15, 1_700_000_060_000)
            .expect("query timeline");
        assert_eq!(timeline.points.len(), 1);
        assert_eq!(timeline.anomalies.len(), 1);
        assert!(!timeline.anomalies[0].acknowledged);

        assert!(store.acknowledge_anomaly(&anomaly.id).expect("ack"));
        let recent = store.query_recent_anomalies(10).expect("recent");
        assert!(recent[0].acknowledged);
    }
}
