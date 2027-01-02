use std::collections::HashMap;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::Duration;

use rusqlite::Connection;
use tokio::sync::{oneshot, Notify};

use crate::ai::runtime::{self, AiProviderStatus};
use crate::db;
use crate::db::queries::MediaProtocolRow;

pub const IO_PRIO_FOREGROUND: u32 = 10;
pub const IO_PRIO_THUMB_BASE: u32 = 100;
pub const IO_PRIO_INDEX: u32 = 200_000;
pub const IO_PRIO_BACKGROUND_AI: u32 = 300_000;

pub const IO_GLOBAL_LIMIT: usize = 8;
pub const IO_REMOTE_ROOT_LIMIT: usize = 2;
pub const IO_LOCAL_ROOT_LIMIT: usize = 4;
const PROTOCOL_CACHE_CAP: usize = 4096;

#[derive(Debug, Clone)]
pub struct CachedPluginRuntime {
    pub decoders_enabled: HashMap<String, bool>,
    pub ffmpeg_exe: Option<PathBuf>,
    pub raw_custom_exe: Option<String>,
    pub heic_custom_exe: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CachedMediaProtocolEntry {
    pub row: MediaProtocolRow,
    pub recipe_json: Option<String>,
}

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

struct IoWaiter {
    priority: u32,
    seq: u64,
    root_key: String,
    root_limit: usize,
    tx: oneshot::Sender<()>,
}

struct IoBudgetInner {
    global_active: usize,
    root_active: HashMap<String, usize>,
    next_seq: u64,
    waiters: Vec<IoWaiter>,
}

/// Unified Per-Root NAS / Disk I/O Budget & Priority Gate.
/// Enforces global concurrency (`8`), remote/NAS root cap (`2`), and local disk root cap (`4`)
/// with priority-ordered wakeup and zero head-of-line blocking across independent roots.
pub struct IoBudgetManager {
    global_limit: usize,
    remote_limit: usize,
    local_limit: usize,
    root_is_remote: Mutex<HashMap<String, bool>>,
    inner: Mutex<IoBudgetInner>,
}

pub struct IoPermit<'a> {
    mgr: &'a IoBudgetManager,
    root_key: String,
}

impl IoBudgetManager {
    pub fn new(global_limit: usize, remote_limit: usize, local_limit: usize) -> Self {
        Self {
            global_limit: global_limit.max(1),
            remote_limit: remote_limit.max(1),
            local_limit: local_limit.max(1),
            root_is_remote: Mutex::new(HashMap::new()),
            inner: Mutex::new(IoBudgetInner {
                global_active: 0,
                root_active: HashMap::new(),
                next_seq: 0,
                waiters: Vec::new(),
            }),
        }
    }

    pub fn root_key_for_path(raw: &str) -> String {
        let s = raw.trim().replace('/', "\\");
        let lower = s.to_ascii_lowercase();
        let stripped = if let Some(rest) = lower.strip_prefix("\\\\?\\unc\\") {
            return Self::extract_unc_share(rest);
        } else if let Some(rest) = lower.strip_prefix("\\\\?\\") {
            rest
        } else if let Some(rest) = lower.strip_prefix("\\\\") {
            return Self::extract_unc_share(rest);
        } else {
            lower.as_str()
        };

        let bytes = stripped.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return format!("{}:\\", (bytes[0] as char).to_ascii_lowercase());
        }
        "default".to_string()
    }

    fn extract_unc_share(after_slashes: &str) -> String {
        let mut parts = after_slashes.split('\\').filter(|p| !p.is_empty());
        let server = parts.next().unwrap_or("");
        let share = parts.next().unwrap_or("");
        if !server.is_empty() && !share.is_empty() {
            format!("\\\\{}\\{}\\", server, share)
        } else if !server.is_empty() {
            format!("\\\\{}\\", server)
        } else {
            "\\\\unknown\\".to_string()
        }
    }

    fn detect_remote_uncached(root_key: &str) -> bool {
        if root_key.starts_with("\\\\") {
            return true;
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
            const DRIVE_REMOTE: u32 = 4;
            let bytes = root_key.as_bytes();
            if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
                let wide: Vec<u16> = std::ffi::OsStr::new(root_key)
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                let dtype = unsafe { GetDriveTypeW(wide.as_ptr()) };
                return dtype == DRIVE_REMOTE;
            }
        }
        false
    }

    pub fn is_remote_path(&self, path: &str) -> bool {
        let root_key = Self::root_key_for_path(path);
        if let Ok(map) = self.root_is_remote.lock() {
            if let Some(&cached) = map.get(&root_key) {
                return cached;
            }
        }
        let remote = Self::detect_remote_uncached(&root_key);
        if let Ok(mut map) = self.root_is_remote.lock() {
            map.insert(root_key, remote);
        }
        remote
    }

    pub fn limit_for_root_key(&self, root_key: &str) -> usize {
        let remote = {
            if let Ok(map) = self.root_is_remote.lock() {
                map.get(root_key).copied()
            } else {
                None
            }
        }
        .unwrap_or_else(|| {
            let detected = Self::detect_remote_uncached(root_key);
            if let Ok(mut map) = self.root_is_remote.lock() {
                map.insert(root_key.to_string(), detected);
            }
            detected
        });
        if remote {
            self.remote_limit
        } else {
            self.local_limit
        }
    }

    #[cfg(test)]
    fn override_remote_for_test(&self, root_key: &str, is_remote: bool) {
        if let Ok(mut map) = self.root_is_remote.lock() {
            map.insert(root_key.to_string(), is_remote);
        }
    }

    fn try_acquire_or_enqueue(&self, path: &str, priority: u32) -> (String, Option<oneshot::Receiver<()>>) {
        let root_key = Self::root_key_for_path(path);
        let root_limit = self.limit_for_root_key(&root_key);
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let r_active = inner.root_active.get(&root_key).copied().unwrap_or(0);
        if inner.global_active < self.global_limit && r_active < root_limit {
            inner.global_active += 1;
            *inner.root_active.entry(root_key.clone()).or_insert(0) += 1;
            return (root_key, None);
        }
        let seq = inner.next_seq;
        inner.next_seq = inner.next_seq.wrapping_add(1);
        let (tx, rx) = oneshot::channel();
        inner.waiters.push(IoWaiter {
            priority,
            seq,
            root_key: root_key.clone(),
            root_limit,
            tx,
        });
        (root_key, Some(rx))
    }

    pub async fn acquire_async(&self, path: &str, priority: u32) -> IoPermit<'_> {
        let (root_key, maybe_rx) = self.try_acquire_or_enqueue(path, priority);
        if let Some(rx) = maybe_rx {
            let _ = rx.await;
        }
        IoPermit {
            mgr: self,
            root_key,
        }
    }

    /// Blocking acquire intended strictly for dedicated `std::thread::spawn` / `spawn_blocking` workers.
    /// NEVER call from a Tokio async worker thread.
    pub fn acquire_blocking(&self, path: &str, priority: u32) -> IoPermit<'_> {
        let (root_key, maybe_rx) = self.try_acquire_or_enqueue(path, priority);
        if let Some(rx) = maybe_rx {
            let _ = rx.blocking_recv();
        }
        IoPermit {
            mgr: self,
            root_key,
        }
    }

    fn release(&self, root_key: &str) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cnt) = inner.root_active.get_mut(root_key) {
            *cnt = cnt.saturating_sub(1);
            if *cnt == 0 {
                inner.root_active.remove(root_key);
            }
        }
        inner.global_active = inner.global_active.saturating_sub(1);

        // Wake the highest-priority eligible waiter (no head-of-line blocking across roots).
        while inner.global_active < self.global_limit && !inner.waiters.is_empty() {
            let best_idx = inner
                .waiters
                .iter()
                .enumerate()
                .filter(|(_, w)| {
                    inner.root_active.get(&w.root_key).copied().unwrap_or(0) < w.root_limit
                })
                .min_by_key(|(_, w)| (w.priority, w.seq))
                .map(|(idx, _)| idx);

            let Some(idx) = best_idx else {
                break;
            };
            let waiter = inner.waiters.swap_remove(idx);
            if waiter.tx.send(()).is_ok() {
                inner.global_active += 1;
                *inner.root_active.entry(waiter.root_key).or_insert(0) += 1;
            }
        }
    }
}

impl Drop for IoPermit<'_> {
    fn drop(&mut self) {
        self.mgr.release(&self.root_key);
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
    pub io_budget: Arc<IoBudgetManager>,
    pub thumb_inflight: Arc<Mutex<HashMap<String, Arc<Notify>>>>,
    pub cached_plugin_runtime: RwLock<Option<CachedPluginRuntime>>,
    pub protocol_row_cache: Mutex<HashMap<i64, CachedMediaProtocolEntry>>,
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
    pub persons_delete_gen: Arc<AtomicU64>,
    pub cached_ai_status: Mutex<Option<AiProviderStatus>>,
}

impl AppState {
    pub fn initialize() -> Result<Self, String> {
        #[cfg(debug_assertions)]
        if let Ok(custom) = std::env::var("BICASA_DATA_DIR") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return Self::initialize_in_dir(PathBuf::from(trimmed), true);
            }
        }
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
            io_budget: Arc::new(IoBudgetManager::new(
                IO_GLOBAL_LIMIT,
                IO_REMOTE_ROOT_LIMIT,
                IO_LOCAL_ROOT_LIMIT,
            )),
            thumb_inflight: Arc::new(Mutex::new(HashMap::new())),
            cached_plugin_runtime: RwLock::new(None),
            protocol_row_cache: Mutex::new(HashMap::new()),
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
            persons_delete_gen: Arc::new(AtomicU64::new(0)),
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
            io_budget: Arc::new(IoBudgetManager::new(
                IO_GLOBAL_LIMIT,
                IO_REMOTE_ROOT_LIMIT,
                IO_LOCAL_ROOT_LIMIT,
            )),
            thumb_inflight: Arc::new(Mutex::new(HashMap::new())),
            cached_plugin_runtime: RwLock::new(None),
            protocol_row_cache: Mutex::new(HashMap::new()),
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
            persons_delete_gen: Arc::new(AtomicU64::new(0)),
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

    #[track_caller]
    pub fn with_write_conn<T, F>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&mut Connection) -> Result<T, String>,
    {
        #[cfg(debug_assertions)]
        let caller = std::panic::Location::caller();
        let mut conn = self.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        #[cfg(debug_assertions)]
        let started = std::time::Instant::now();
        let res = f(&mut conn);
        #[cfg(debug_assertions)]
        {
            let elapsed_ms = started.elapsed().as_millis();
            if elapsed_ms > 50 {
                eprintln!(
                    "[bicasa][LOCK-WARN] db write lock held {}ms at {}:{}",
                    elapsed_ms,
                    caller.file(),
                    caller.line()
                );
            }
        }
        res
    }

    pub fn bump_persons_delete_gen(&self) {
        self.persons_delete_gen.fetch_add(1, AtomicOrdering::Relaxed);
    }

    pub fn invalidate_plugin_cache(&self) {
        if let Ok(mut guard) = self.cached_plugin_runtime.write() {
            *guard = None;
        }
    }

    pub fn get_cached_protocol_entry(&self, media_id: i64) -> Option<CachedMediaProtocolEntry> {
        self.protocol_row_cache
            .lock()
            .ok()
            .and_then(|map| map.get(&media_id).cloned())
    }

    pub fn put_cached_protocol_entry(&self, media_id: i64, entry: CachedMediaProtocolEntry) {
        if let Ok(mut map) = self.protocol_row_cache.lock() {
            if map.len() >= PROTOCOL_CACHE_CAP {
                map.clear();
            }
            map.insert(media_id, entry);
        }
    }

    pub fn invalidate_protocol_cache_media(&self, media_id: i64) {
        if let Ok(mut map) = self.protocol_row_cache.lock() {
            map.remove(&media_id);
        }
    }

    pub fn invalidate_protocol_cache_all(&self) {
        if let Ok(mut map) = self.protocol_row_cache.lock() {
            map.clear();
        }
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
    fn io_budget_enforces_priority_and_per_root_limits_without_hol_blocking() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let mgr = Arc::new(IoBudgetManager::new(8, 2, 4));
            mgr.override_remote_for_test("\\\\nas\\photos\\", true);
            mgr.override_remote_for_test("c:\\", false);

            // 1. Priority ordering + no slot leak on waiter drop
            let h1 = mgr.acquire_async("\\\\nas\\photos\\a.jpg", IO_PRIO_INDEX).await;
            let h2 = mgr.acquire_async("\\\\nas\\photos\\b.jpg", IO_PRIO_INDEX).await;

            // Local SSD must acquire immediately even while remote NAS root is saturated at 2!
            let local_immediate = tokio::time::timeout(
                Duration::from_millis(80),
                mgr.acquire_async("C:\\Local\\x.jpg", IO_PRIO_THUMB_BASE),
            )
            .await;
            assert!(
                local_immediate.is_ok(),
                "local root must not be blocked by saturated remote NAS root"
            );
            drop(local_immediate.unwrap());

            let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));
            let mut tasks = Vec::new();
            for (label, prio) in [
                ("bg-ai", IO_PRIO_BACKGROUND_AI),
                ("fg-1", IO_PRIO_FOREGROUND),
                ("fg-2", IO_PRIO_FOREGROUND),
                ("thumb", IO_PRIO_THUMB_BASE),
            ] {
                let m = mgr.clone();
                let o = order.clone();
                tasks.push(tokio::spawn(async move {
                    let _p = m.acquire_async("\\\\nas\\photos\\q.jpg", prio).await;
                    o.lock().unwrap().push(label);
                }));
                tokio::task::yield_now().await;
            }

            let m_cancel = mgr.clone();
            let cancel_handle = tokio::spawn(async move {
                let _p = m_cancel.acquire_async("\\\\nas\\photos\\c.jpg", 0).await;
            });
            tokio::task::yield_now().await;
            cancel_handle.abort();
            let _ = cancel_handle.await;

            drop(h1);
            drop(h2);
            for t in tasks {
                t.await.unwrap();
            }

            let got = order.lock().unwrap().clone();
            assert_eq!(got, vec!["fg-1", "fg-2", "thumb", "bg-ai"]);

            // Ensure no active slot leaked after cancellations
            let p1 = tokio::time::timeout(
                Duration::from_millis(100),
                mgr.acquire_async("\\\\nas\\photos\\end1.jpg", 0),
            )
            .await;
            let p2 = tokio::time::timeout(
                Duration::from_millis(100),
                mgr.acquire_async("\\\\nas\\photos\\end2.jpg", 0),
            )
            .await;
            assert!(p1.is_ok() && p2.is_ok(), "active slots must not leak on waiter drop");
        });

        assert_eq!(
            IoBudgetManager::root_key_for_path("\\\\NAS\\MyAlbums\\2026\\a.jpg"),
            "\\\\nas\\myalbums\\"
        );
        assert_eq!(
            IoBudgetManager::root_key_for_path("\\\\?\\UNC\\NAS\\MyAlbums\\a.jpg"),
            "\\\\nas\\myalbums\\"
        );
        assert_eq!(IoBudgetManager::root_key_for_path("Z:\\Photos\\1.jpg"), "z:\\");
        assert_eq!(IoBudgetManager::root_key_for_path("\\\\?\\E:\\Albums\\1.jpg"), "e:\\");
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
