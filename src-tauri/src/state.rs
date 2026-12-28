use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::Duration;

use rusqlite::Connection;
use tokio::sync::{oneshot, Notify};

use crate::ai::runtime::{self, AiProviderStatus};
use crate::db;

const READ_POOL_MAX: usize = 8;
pub const CACHE_MARKER_FILE: &str = ".bicasa-cache-dir";
pub const MODELS_MARKER_FILE: &str = ".bicasa-models-dir";
pub const STORAGE_MARKER_FILE: &str = ".bicasa-storage-dir";

/// RAII wrapper around a pooled read-only SQLite connection.
/// Automatically returns the connection to `pool` on drop.
pub struct PooledReadConn {
    conn: Option<Connection>,
    pool: Arc<Mutex<Vec<Connection>>>,
}

impl Deref for PooledReadConn {
    type Target = Connection;

    fn deref(&self) -> &Self::Target {
        self.conn.as_ref().expect("PooledReadConn already returned")
    }
}

impl Drop for PooledReadConn {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            if let Ok(mut pool) = self.pool.lock() {
                if pool.len() < READ_POOL_MAX {
                    pool.push(conn);
                }
            }
        }
    }
}

struct PriorityWaiter {
    priority: u32,
    seq: u64,
    tx: oneshot::Sender<()>,
}

impl PartialEq for PriorityWaiter {
    fn eq(&self, other: &Self) -> bool {
        self.priority == other.priority && self.seq == other.seq
    }
}

impl Eq for PriorityWaiter {}

impl PartialOrd for PriorityWaiter {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

// Min-heap semantics: smaller `priority` (topmost row) pops first; ties break FIFO by `seq`.
impl Ord for PriorityWaiter {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .priority
            .cmp(&self.priority)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

struct GateInner {
    active: usize,
    next_seq: u64,
    waiters: BinaryHeap<PriorityWaiter>,
}

pub struct ThumbPriorityGate {
    max_concurrent: usize,
    inner: Mutex<GateInner>,
}

pub struct ThumbPermit<'a> {
    gate: &'a ThumbPriorityGate,
}

impl ThumbPriorityGate {
    pub fn new(max_concurrent: usize) -> Self {
        Self {
            max_concurrent: max_concurrent.max(1),
            inner: Mutex::new(GateInner {
                active: 0,
                next_seq: 0,
                waiters: BinaryHeap::new(),
            }),
        }
    }

    pub async fn acquire(&self, priority: u32) -> ThumbPermit<'_> {
        let rx = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner.active < self.max_concurrent {
                inner.active += 1;
                return ThumbPermit { gate: self };
            }
            let seq = inner.next_seq;
            inner.next_seq = inner.next_seq.wrapping_add(1);
            let (tx, rx) = oneshot::channel();
            inner.waiters.push(PriorityWaiter { priority, seq, tx });
            rx
        };

        // If woken via Drop handoff, our slot is already accounted for in `inner.active`.
        let _ = rx.await;
        ThumbPermit { gate: self }
    }

    fn release(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        while let Some(waiter) = inner.waiters.pop() {
            if waiter.tx.send(()).is_ok() {
                // Directly transfer the active slot to the highest-priority live waiter.
                return;
            }
        }
        inner.active = inner.active.saturating_sub(1);
    }
}

impl Drop for ThumbPermit<'_> {
    fn drop(&mut self) {
        self.gate.release();
    }
}

pub struct ActiveTranscodeGuard {
    count: Arc<Mutex<usize>>,
    cv: Arc<Condvar>,
}

impl Drop for ActiveTranscodeGuard {
    fn drop(&mut self) {
        if let Ok(mut c) = self.count.lock() {
            *c = c.saturating_sub(1);
            if *c == 0 {
                self.cv.notify_all();
            }
        }
    }
}

pub struct AppState {
    pub db_path: PathBuf,
    pub default_storage_dir: PathBuf,
    pub storage_dir: RwLock<PathBuf>,
    pub legacy_cache_dir: RwLock<Option<PathBuf>>,
    pub legacy_models_dir: RwLock<Option<PathBuf>>,
    pub locales_dir: PathBuf,
    pub db: Mutex<Connection>,
    pub thumb_gate: Arc<ThumbPriorityGate>,
    pub thumb_inflight: Arc<Mutex<HashMap<String, Arc<Notify>>>>,
    pub index_cancel: Arc<AtomicBool>,
    pub index_running: Arc<AtomicBool>,
    pub subtree_gen: Arc<AtomicU64>,
    pub active_transcodes: Arc<Mutex<Vec<Arc<AtomicBool>>>>,
    pub active_transcode_count: Arc<Mutex<usize>>,
    pub transcode_done_cv: Arc<Condvar>,
    pub gentle_index_enabled: Arc<AtomicBool>,
    pub gentle_index_running: Arc<AtomicBool>,
    pub cache_limit_gb: Arc<AtomicU64>,
    pub cache_bytes_written_since_prune: Arc<AtomicU64>,
    pub cache_files_written_since_prune: Arc<AtomicU64>,
    pub cache_prune_running: Arc<AtomicBool>,
    pub storage_migration_running: Arc<AtomicBool>,
    pub shutdown_requested: Arc<AtomicBool>,
    pub read_pool: Arc<Mutex<Vec<Connection>>>,
    // Phase 3A AI state
    pub ai_hardware_mode: RwLock<String>,
    pub ai_cpu_threads: AtomicU32,
    pub ai_pause_on_browse: AtomicBool,
    pub ai_active_model_profile: RwLock<String>,
    pub ai_cluster_strictness: RwLock<String>,
    pub model_download_cancel: Arc<AtomicBool>,
    pub model_download_running: Arc<AtomicBool>,
    pub face_scan_running: Arc<AtomicBool>,
    pub face_scan_paused: Arc<AtomicBool>,
    pub face_scan_cancel: Arc<AtomicBool>,
    pub face_scan_done_mtx: Arc<Mutex<bool>>,
    pub face_scan_done_cv: Arc<Condvar>,
    pub batch_export_running: Arc<AtomicBool>,
    pub batch_export_cancel: Arc<AtomicBool>,
    pub batch_export_done_mtx: Arc<Mutex<bool>>,
    pub batch_export_done_cv: Arc<Condvar>,
    pub last_browse_activity_ms: Arc<AtomicU64>,
    pub cached_ai_status: Mutex<Option<AiProviderStatus>>,
}

impl AppState {
    pub fn initialize() -> Result<Self, String> {
        let base_dir = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("Bicasa");
        Self::initialize_in_dir(base_dir, true)
    }

    pub fn initialize_in_dir(base_dir: PathBuf, seed_default_root: bool) -> Result<Self, String> {
        std::fs::create_dir_all(&base_dir)
            .map_err(|e| format!("Failed to create app data dir {}: {}", base_dir.display(), e))?;

        let db_path = base_dir.join("bicasa.db");
        let default_storage_dir = base_dir.clone();
        let locales_dir = base_dir.join("locales");
        ensure_storage_dir(&default_storage_dir)?;
        let _ = std::fs::create_dir_all(&locales_dir);

        let conn = db::open_connection(&db_path)?;
        db::schema::run_migrations(&conn)?;
        if seed_default_root {
            db::queries::seed_default_root_if_empty(&conn)?;
        }

        let configured_storage = db::queries::get_setting(&conn, "storage_dir")
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);

        let (active_storage_dir, legacy_cache_dir, legacy_models_dir) = match configured_storage {
            Some(configured) if ensure_storage_dir(&configured).is_ok() => (configured, None, None),
            _ => {
                let _ = ensure_storage_dir(&default_storage_dir);
                let default_cache_norm = crate::media::thumbs::normalize_path_for_compare(
                    &default_storage_dir.join("cache"),
                );
                let legacy_cache = db::queries::get_setting(&conn, "cache_dir")
                    .ok()
                    .flatten()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .map(PathBuf::from)
                    .filter(|p| {
                        crate::media::thumbs::normalize_path_for_compare(p) != default_cache_norm
                            && ensure_cache_subdirs(p).is_ok()
                    });

                let default_models_norm = crate::media::thumbs::normalize_path_for_compare(
                    &default_storage_dir.join("models"),
                );
                let legacy_models = db::queries::get_setting(&conn, "ai_models_dir")
                    .ok()
                    .flatten()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .map(PathBuf::from)
                    .filter(|p| {
                        crate::media::thumbs::normalize_path_for_compare(p) != default_models_norm
                            && ensure_models_dir(p).is_ok()
                    });

                (default_storage_dir.clone(), legacy_cache, legacy_models)
            }
        };

        let gentle_enabled = db::queries::get_setting(&conn, "gentle_bg_index")
            .ok()
            .flatten()
            .map(|v| v != "0")
            .unwrap_or(true);
        let cache_limit_gb = db::queries::get_setting(&conn, "cache_limit_gb")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(8)
            .clamp(1, 256);

        let default_threads = runtime::default_cpu_threads();
        let ai_hardware_mode = db::queries::get_setting(&conn, "ai_hardware_mode")
            .ok()
            .flatten()
            .map(|s| runtime::normalize_hardware_mode(&s).to_string())
            .unwrap_or_else(|| "directml".to_string());
        let ai_cpu_threads = db::queries::get_setting(&conn, "ai_cpu_threads")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(default_threads)
            .clamp(1, 8);
        let ai_pause_on_browse = db::queries::get_setting(&conn, "ai_pause_on_browse")
            .ok()
            .flatten()
            .map(|v| v != "0")
            .unwrap_or(true);
        let ai_active_model_profile = db::queries::get_setting(&conn, "ai_active_model_profile")
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let ai_cluster_strictness = db::queries::get_setting(&conn, "ai_cluster_strictness")
            .ok()
            .flatten()
            .map(|s| crate::ai::cluster::normalize_strictness(&s).to_string())
            .unwrap_or_else(|| "balanced".to_string());

        Ok(Self {
            db_path,
            default_storage_dir,
            storage_dir: RwLock::new(active_storage_dir),
            legacy_cache_dir: RwLock::new(legacy_cache_dir),
            legacy_models_dir: RwLock::new(legacy_models_dir),
            locales_dir,
            db: Mutex::new(conn),
            thumb_gate: Arc::new(ThumbPriorityGate::new(8)),
            thumb_inflight: Arc::new(Mutex::new(HashMap::new())),
            index_cancel: Arc::new(AtomicBool::new(false)),
            index_running: Arc::new(AtomicBool::new(false)),
            subtree_gen: Arc::new(AtomicU64::new(0)),
            active_transcodes: Arc::new(Mutex::new(Vec::new())),
            active_transcode_count: Arc::new(Mutex::new(0)),
            transcode_done_cv: Arc::new(Condvar::new()),
            gentle_index_enabled: Arc::new(AtomicBool::new(gentle_enabled)),
            gentle_index_running: Arc::new(AtomicBool::new(false)),
            cache_limit_gb: Arc::new(AtomicU64::new(cache_limit_gb)),
            cache_bytes_written_since_prune: Arc::new(AtomicU64::new(0)),
            cache_files_written_since_prune: Arc::new(AtomicU64::new(0)),
            cache_prune_running: Arc::new(AtomicBool::new(false)),
            storage_migration_running: Arc::new(AtomicBool::new(false)),
            shutdown_requested: Arc::new(AtomicBool::new(false)),
            read_pool: Arc::new(Mutex::new(Vec::new())),
            ai_hardware_mode: RwLock::new(ai_hardware_mode),
            ai_cpu_threads: AtomicU32::new(ai_cpu_threads),
            ai_pause_on_browse: AtomicBool::new(ai_pause_on_browse),
            ai_active_model_profile: RwLock::new(ai_active_model_profile),
            ai_cluster_strictness: RwLock::new(ai_cluster_strictness),
            model_download_cancel: Arc::new(AtomicBool::new(false)),
            model_download_running: Arc::new(AtomicBool::new(false)),
            face_scan_running: Arc::new(AtomicBool::new(false)),
            face_scan_paused: Arc::new(AtomicBool::new(false)),
            face_scan_cancel: Arc::new(AtomicBool::new(false)),
            face_scan_done_mtx: Arc::new(Mutex::new(true)),
            face_scan_done_cv: Arc::new(Condvar::new()),
            batch_export_running: Arc::new(AtomicBool::new(false)),
            batch_export_cancel: Arc::new(AtomicBool::new(false)),
            batch_export_done_mtx: Arc::new(Mutex::new(true)),
            batch_export_done_cv: Arc::new(Condvar::new()),
            last_browse_activity_ms: Arc::new(AtomicU64::new(0)),
            cached_ai_status: Mutex::new(None),
        })
    }

    #[cfg(test)]
    pub fn for_test(base_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(base_dir)
            .map_err(|e| format!("Failed to create test dir {}: {}", base_dir.display(), e))?;
        let db_path = base_dir.join("test.db");
        let default_storage_dir = base_dir.to_path_buf();
        let locales_dir = base_dir.join("locales");
        ensure_storage_dir(&default_storage_dir)?;
        let _ = std::fs::create_dir_all(&locales_dir);
        let conn = db::open_connection(&db_path)?;
        db::schema::run_migrations(&conn)?;
        Ok(Self {
            db_path,
            default_storage_dir: default_storage_dir.clone(),
            storage_dir: RwLock::new(default_storage_dir),
            legacy_cache_dir: RwLock::new(None),
            legacy_models_dir: RwLock::new(None),
            locales_dir,
            db: Mutex::new(conn),
            thumb_gate: Arc::new(ThumbPriorityGate::new(8)),
            thumb_inflight: Arc::new(Mutex::new(HashMap::new())),
            index_cancel: Arc::new(AtomicBool::new(false)),
            index_running: Arc::new(AtomicBool::new(false)),
            subtree_gen: Arc::new(AtomicU64::new(0)),
            active_transcodes: Arc::new(Mutex::new(Vec::new())),
            active_transcode_count: Arc::new(Mutex::new(0)),
            transcode_done_cv: Arc::new(Condvar::new()),
            gentle_index_enabled: Arc::new(AtomicBool::new(false)),
            gentle_index_running: Arc::new(AtomicBool::new(false)),
            cache_limit_gb: Arc::new(AtomicU64::new(8)),
            cache_bytes_written_since_prune: Arc::new(AtomicU64::new(0)),
            cache_files_written_since_prune: Arc::new(AtomicU64::new(0)),
            cache_prune_running: Arc::new(AtomicBool::new(false)),
            storage_migration_running: Arc::new(AtomicBool::new(false)),
            shutdown_requested: Arc::new(AtomicBool::new(false)),
            read_pool: Arc::new(Mutex::new(Vec::new())),
            ai_hardware_mode: RwLock::new("cpu".to_string()),
            ai_cpu_threads: AtomicU32::new(runtime::default_cpu_threads()),
            ai_pause_on_browse: AtomicBool::new(true),
            ai_active_model_profile: RwLock::new(String::new()),
            ai_cluster_strictness: RwLock::new("balanced".to_string()),
            model_download_cancel: Arc::new(AtomicBool::new(false)),
            model_download_running: Arc::new(AtomicBool::new(false)),
            face_scan_running: Arc::new(AtomicBool::new(false)),
            face_scan_paused: Arc::new(AtomicBool::new(false)),
            face_scan_cancel: Arc::new(AtomicBool::new(false)),
            face_scan_done_mtx: Arc::new(Mutex::new(true)),
            face_scan_done_cv: Arc::new(Condvar::new()),
            batch_export_running: Arc::new(AtomicBool::new(false)),
            batch_export_cancel: Arc::new(AtomicBool::new(false)),
            batch_export_done_mtx: Arc::new(Mutex::new(true)),
            batch_export_done_cv: Arc::new(Condvar::new()),
            last_browse_activity_ms: Arc::new(AtomicU64::new(0)),
            cached_ai_status: Mutex::new(None),
        })
    }

    pub fn current_ai_hardware_mode(&self) -> String {
        self.ai_hardware_mode
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "directml".to_string())
    }

    pub fn current_active_model_profile(&self) -> String {
        self.ai_active_model_profile
            .read()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    pub fn set_active_model_profile_mem(&self, profile_id: &str) {
        if let Ok(mut guard) = self.ai_active_model_profile.write() {
            *guard = profile_id.to_string();
        }
    }

    pub fn current_cluster_strictness(&self) -> String {
        self.ai_cluster_strictness
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "balanced".to_string())
    }

    pub fn set_cluster_strictness_mem(&self, strictness: &str) {
        if let Ok(mut guard) = self.ai_cluster_strictness.write() {
            *guard = crate::ai::cluster::normalize_strictness(strictness).to_string();
        }
    }

    pub fn stop_and_wait_batch_export(&self, timeout: Duration) {
        self.batch_export_cancel.store(true, AtomicOrdering::SeqCst);
        if let Ok(guard) = self.batch_export_done_mtx.lock() {
            let _ = self
                .batch_export_done_cv
                .wait_timeout_while(guard, timeout, |done| !*done);
        }
    }

    pub fn stop_and_wait_face_scan(&self, timeout: Duration) {
        self.face_scan_cancel.store(true, AtomicOrdering::SeqCst);
        self.face_scan_paused.store(false, AtomicOrdering::SeqCst);
        if let Ok(guard) = self.face_scan_done_mtx.lock() {
            let _ = self
                .face_scan_done_cv
                .wait_timeout_while(guard, timeout, |done| !*done);
        }
    }

    pub fn register_transcode_cancel(&self) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut list) = self.active_transcodes.lock() {
            list.push(flag.clone());
        }
        flag
    }

    pub fn unregister_transcode_cancel(&self, flag: &Arc<AtomicBool>) {
        if let Ok(mut list) = self.active_transcodes.lock() {
            list.retain(|item| !Arc::ptr_eq(item, flag));
        }
    }

    pub fn cancel_all_video_transcodes(&self) {
        if let Ok(list) = self.active_transcodes.lock() {
            for flag in list.iter() {
                flag.store(true, AtomicOrdering::SeqCst);
            }
        }
    }

    pub fn enter_active_transcode(&self) -> ActiveTranscodeGuard {
        if let Ok(mut c) = self.active_transcode_count.lock() {
            *c += 1;
        }
        ActiveTranscodeGuard {
            count: self.active_transcode_count.clone(),
            cv: self.transcode_done_cv.clone(),
        }
    }

    pub fn wait_for_transcodes_to_finish(&self, timeout: Duration) {
        if let Ok(guard) = self.active_transcode_count.lock() {
            let _ = self
                .transcode_done_cv
                .wait_timeout_while(guard, timeout, |c| *c > 0);
        }
    }

    pub fn checkpoint_wal_passive(&self) {
        if let Ok(conn) = self.db.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
        }
    }

    pub fn checkpoint_wal_truncate(&self) {
        if let Ok(conn) = self.db.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    pub fn drain_read_pool(&self) {
        if let Ok(mut pool) = self.read_pool.lock() {
            pool.clear();
        }
    }

    pub fn current_storage_dir(&self) -> PathBuf {
        self.storage_dir
            .read()
            .map(|p| p.clone())
            .unwrap_or_else(|_| self.default_storage_dir.clone())
    }

    pub fn current_cache_dir(&self) -> PathBuf {
        if let Ok(guard) = self.legacy_cache_dir.read() {
            if let Some(ref p) = *guard {
                return p.clone();
            }
        }
        self.current_storage_dir().join("cache")
    }

    pub fn current_face_thumbs_dir(&self) -> PathBuf {
        self.current_storage_dir().join("face_thumbs")
    }

    pub fn current_models_dir(&self) -> PathBuf {
        if let Ok(guard) = self.legacy_models_dir.read() {
            if let Some(ref p) = *guard {
                return p.clone();
            }
        }
        self.current_storage_dir().join("models")
    }

    pub fn current_semantic_dir(&self) -> PathBuf {
        self.current_storage_dir().join("semantic")
    }

    pub fn has_legacy_split_paths(&self) -> bool {
        let has_cache = self
            .legacy_cache_dir
            .read()
            .map(|g| g.is_some())
            .unwrap_or(false);
        let has_models = self
            .legacy_models_dir
            .read()
            .map(|g| g.is_some())
            .unwrap_or(false);
        has_cache || has_models
    }

    pub fn open_read_conn(&self) -> Result<PooledReadConn, String> {
        let reused = self.read_pool.lock().ok().and_then(|mut pool| pool.pop());
        let conn = match reused {
            Some(c) => c,
            None => db::open_read_connection(&self.db_path)?,
        };
        Ok(PooledReadConn {
            conn: Some(conn),
            pool: self.read_pool.clone(),
        })
    }
}

pub fn ensure_cache_subdirs(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir.join("thumbs"))
        .map_err(|e| format!("無法建立縮圖快取目錄 {}: {}", dir.join("thumbs").display(), e))?;
    std::fs::create_dir_all(dir.join("previews"))
        .map_err(|e| format!("無法建立預覽快取目錄 {}: {}", dir.join("previews").display(), e))?;
    let marker = dir.join(CACHE_MARKER_FILE);
    if !marker.is_file() {
        std::fs::write(&marker, b"bicasa-cache-v1\n")
            .map_err(|e| format!("無法寫入快取標記檔 {}: {}", marker.display(), e))?;
    }
    Ok(())
}

pub fn ensure_models_dir(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("無法建立 AI 模型目錄 {}: {}", dir.display(), e))?;
    let marker = dir.join(MODELS_MARKER_FILE);
    if !marker.is_file() {
        std::fs::write(&marker, b"bicasa-models-v1\n")
            .map_err(|e| format!("無法寫入模型目錄標記檔 {}: {}", marker.display(), e))?;
    }
    Ok(())
}

pub fn ensure_storage_dir(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("無法建立快取與 AI 資料目錄 {}: {}", dir.display(), e))?;
    ensure_cache_subdirs(&dir.join("cache"))?;
    let face_thumbs_dir = dir.join("face_thumbs");
    std::fs::create_dir_all(&face_thumbs_dir)
        .map_err(|e| format!("無法建立人臉頭像目錄 {}: {}", face_thumbs_dir.display(), e))?;
    ensure_models_dir(&dir.join("models"))?;
    let marker = dir.join(STORAGE_MARKER_FILE);
    if !marker.is_file() {
        std::fs::write(&marker, b"bicasa-storage-v1\n")
            .map_err(|e| format!("無法寫入儲存目錄標記檔 {}: {}", marker.display(), e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn thumb_priority_gate_orders_by_priority_fifo_and_handles_drop() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let gate = Arc::new(ThumbPriorityGate::new(1));
            let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));

            // Hold the single slot while we enqueue waiters
            let holder = gate.acquire(100).await;

            let mut tasks = Vec::new();
            for (label, prio) in [("low", 50u32), ("high-1", 1), ("high-2", 1), ("mid", 10)] {
                let g = gate.clone();
                let o = order.clone();
                tasks.push(tokio::spawn(async move {
                    let _p = g.acquire(prio).await;
                    o.lock().unwrap().push(label);
                }));
                tokio::task::yield_now().await;
            }

            // Spawn a waiter and cancel/drop it before releasing holder (must NOT leak active slot)
            let g_cancel = gate.clone();
            let cancel_handle = tokio::spawn(async move {
                let _p = g_cancel.acquire(0).await;
            });
            tokio::task::yield_now().await;
            cancel_handle.abort();
            let _ = cancel_handle.await;

            drop(holder);
            for t in tasks {
                t.await.unwrap();
            }

            assert_eq!(
                *order.lock().unwrap(),
                vec!["high-1", "high-2", "mid", "low"]
            );

            // Confirm active count returned to 0 (no slot leak from aborted waiter)
            let final_permit =
                tokio::time::timeout(Duration::from_millis(200), gate.acquire(0)).await;
            assert!(final_permit.is_ok(), "active slot must not leak on waiter drop");
        });
    }

    #[test]
    fn active_transcode_guard_wait_and_timeout() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_transcode_guard_{}_{}",
            std::process::id(),
            nanos
        ));
        let state = AppState::for_test(&dir).unwrap();

        // 1. Wait blocks until background thread drops ActiveTranscodeGuard
        let guard = state.enter_active_transcode();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            drop(guard);
        });
        let t0 = std::time::Instant::now();
        state.wait_for_transcodes_to_finish(Duration::from_millis(1000));
        let elapsed = t0.elapsed();
        assert!(elapsed >= Duration::from_millis(60), "expected wait until guard dropped, got {:?}", elapsed);
        assert!(elapsed < Duration::from_millis(900), "expected prompt wake after drop, got {:?}", elapsed);
        assert_eq!(*state.active_transcode_count.lock().unwrap(), 0);
        handle.join().unwrap();

        // 2. When guard remains held, wait returns after timeout without deadlocking
        let held = state.enter_active_transcode();
        let t1 = std::time::Instant::now();
        state.wait_for_transcodes_to_finish(Duration::from_millis(80));
        let timeout_elapsed = t1.elapsed();
        assert!(timeout_elapsed >= Duration::from_millis(60));
        assert!(timeout_elapsed < Duration::from_millis(500));
        assert_eq!(*state.active_transcode_count.lock().unwrap(), 1);
        drop(held);
        assert_eq!(*state.active_transcode_count.lock().unwrap(), 0);

        drop(state);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
