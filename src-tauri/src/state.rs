use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, RwLock};

use rusqlite::Connection;
use tokio::sync::{oneshot, Notify};

use crate::db;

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

pub struct AppState {
    pub db_path: PathBuf,
    pub default_cache_dir: PathBuf,
    pub cache_dir: RwLock<PathBuf>,
    pub db: Mutex<Connection>,
    pub thumb_gate: Arc<ThumbPriorityGate>,
    pub thumb_inflight: Arc<Mutex<HashMap<String, Arc<Notify>>>>,
    pub index_cancel: Arc<AtomicBool>,
    pub index_running: Arc<AtomicBool>,
    pub subtree_gen: Arc<AtomicU64>,
}

impl AppState {
    pub fn initialize() -> Result<Self, String> {
        let base_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Bicasa");
        std::fs::create_dir_all(&base_dir)
            .map_err(|e| format!("Failed to create app data dir {}: {}", base_dir.display(), e))?;

        let db_path = base_dir.join("bicasa.db");
        let default_cache_dir = base_dir.join("cache");
        std::fs::create_dir_all(default_cache_dir.join("thumbs"))
            .map_err(|e| format!("Failed to create default thumbs dir: {}", e))?;
        std::fs::create_dir_all(default_cache_dir.join("previews"))
            .map_err(|e| format!("Failed to create default previews dir: {}", e))?;

        let conn = db::open_connection(&db_path)?;
        db::schema::run_migrations(&conn)?;
        db::queries::seed_default_root_if_empty(&conn)?;

        let configured_cache = db::queries::get_setting(&conn, "cache_dir")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_cache_dir.clone());

        let active_cache_dir = if ensure_cache_subdirs(&configured_cache).is_ok() {
            configured_cache
        } else {
            let _ = ensure_cache_subdirs(&default_cache_dir);
            default_cache_dir.clone()
        };

        Ok(Self {
            db_path,
            default_cache_dir,
            cache_dir: RwLock::new(active_cache_dir),
            db: Mutex::new(conn),
            thumb_gate: Arc::new(ThumbPriorityGate::new(8)),
            thumb_inflight: Arc::new(Mutex::new(HashMap::new())),
            index_cancel: Arc::new(AtomicBool::new(false)),
            index_running: Arc::new(AtomicBool::new(false)),
            subtree_gen: Arc::new(AtomicU64::new(0)),
        })
    }

    pub fn current_cache_dir(&self) -> PathBuf {
        self.cache_dir
            .read()
            .map(|p| p.clone())
            .unwrap_or_else(|_| self.default_cache_dir.clone())
    }

    pub fn open_read_conn(&self) -> Result<Connection, String> {
        db::open_connection(&self.db_path)
    }
}

pub fn ensure_cache_subdirs(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir.join("thumbs"))
        .map_err(|e| format!("無法建立縮圖快取目錄 {}: {}", dir.join("thumbs").display(), e))?;
    std::fs::create_dir_all(dir.join("previews"))
        .map_err(|e| format!("無法建立預覽快取目錄 {}: {}", dir.join("previews").display(), e))?;
    Ok(())
}
