use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::params;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::ai::cluster;
use crate::ai::models;
use crate::ai::pipeline::{
    self, ArcFaceRecognizer, ScrfdDetector,
};
use crate::ai::runtime::{self, AiProviderStatus, FaceDetector, FaceRecognizer};
use crate::db::queries::{self, MediaFaceDto};
use crate::plugins;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SingleMediaFaceScanResult {
    pub face_scan_status: i32,
    pub faces: Vec<MediaFaceDto>,
    pub newly_scanned: bool,
}

pub const FACE_SCAN_PROGRESS_EVENT: &str = "bicasa://face-scan-progress";
const YIELD_DURATION_MS: u64 = 1500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceScanProgressEvent {
    pub running: bool,
    pub paused: bool,
    pub yielding: bool,
    pub processed: usize,
    pub total: usize,
    pub faces_found: usize,
    pub current_filename: String,
    pub active_provider: String,
    pub error: Option<String>,
}

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

struct FaceScanGuard {
    state: Arc<AppState>,
    app: AppHandle,
    processed: usize,
    total: usize,
    faces_found: usize,
    active_provider: String,
    last_error: Option<String>,
}

impl Drop for FaceScanGuard {
    fn drop(&mut self) {
        self.state.face_scan_running.store(false, Ordering::SeqCst);
        self.state.face_scan_paused.store(false, Ordering::SeqCst);
        if let Ok(mut done) = self.state.face_scan_done_mtx.lock() {
            *done = true;
            self.state.face_scan_done_cv.notify_all();
        }
        let _ = self.app.emit(
            FACE_SCAN_PROGRESS_EVENT,
            FaceScanProgressEvent {
                running: false,
                paused: false,
                yielding: false,
                processed: self.processed,
                total: self.total,
                faces_found: self.faces_found,
                current_filename: String::new(),
                active_provider: self.active_provider.clone(),
                error: self.last_error.clone(),
            },
        );
    }
}

fn emit_progress(
    app: &AppHandle,
    paused: bool,
    yielding: bool,
    processed: usize,
    total: usize,
    faces_found: usize,
    current_filename: &str,
    active_provider: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        FACE_SCAN_PROGRESS_EVENT,
        FaceScanProgressEvent {
            running: true,
            paused,
            yielding,
            processed,
            total,
            faces_found,
            current_filename: current_filename.to_string(),
            active_provider: active_provider.to_string(),
            error,
        },
    );
}

pub fn spawn_face_scan(
    app: AppHandle,
    state: Arc<AppState>,
    scope: String,
    folder_id: Option<i64>,
) -> Result<(), String> {
    let active_profile = state.current_active_model_profile();
    if active_profile.is_empty() {
        return Err("尚未設定作用中的人臉辨識模型，請先前往「設定 → AI 與硬體」下載或匯入模型".to_string());
    }
    let models_dir = state.current_models_dir();
    let (det_path, rec_path) = models::verify_installed_model(&models_dir, &active_profile)?;

    if state.storage_migration_running.load(Ordering::SeqCst) {
        return Err("ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再開始人臉掃描".to_string());
    }
    if state
        .face_scan_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("人臉掃描佇列已在執行中".to_string());
    }
    if state.storage_migration_running.load(Ordering::SeqCst) {
        state.face_scan_running.store(false, Ordering::SeqCst);
        return Err("ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再開始人臉掃描".to_string());
    }

    state.face_scan_cancel.store(false, Ordering::SeqCst);
    state.face_scan_paused.store(false, Ordering::SeqCst);
    if let Ok(mut done) = state.face_scan_done_mtx.lock() {
        *done = false;
    }

    let worker_state = state.clone();
    let worker_app = app.clone();
    std::thread::spawn(move || {
        let mut guard = FaceScanGuard {
            state: worker_state.clone(),
            app: worker_app.clone(),
            processed: 0,
            total: 0,
            faces_found: 0,
            active_provider: "unavailable".to_string(),
            last_error: None,
        };

        let configured_mode = worker_state.current_ai_hardware_mode();
        let cpu_threads = worker_state.ai_cpu_threads.load(Ordering::SeqCst).clamp(1, 8);
        let pause_on_browse = worker_state.ai_pause_on_browse.load(Ordering::SeqCst);

        emit_progress(
            &worker_app,
            false,
            false,
            0,
            0,
            0,
            "正在載入人臉模型…",
            &configured_mode,
            None,
        );

        let detector = match ScrfdDetector::load(&det_path, &configured_mode, cpu_threads) {
            Ok(d) => d,
            Err(e) => {
                guard.last_error = Some(format!("載入偵測模型失敗：{}", e));
                return;
            }
        };
        let recognizer = match ArcFaceRecognizer::load(&rec_path, detector.active_provider, cpu_threads) {
            Ok(r) => r,
            Err(e) => {
                guard.last_error = Some(format!("載入辨識模型失敗：{}", e));
                return;
            }
        };

        let active_provider = if detector.active_provider == "directml"
            && recognizer.active_provider == "directml"
        {
            "directml"
        } else {
            "cpu"
        };
        guard.active_provider = active_provider.to_string();

        let fallback_reason = detector
            .fallback_reason
            .clone()
            .or_else(|| recognizer.fallback_reason.clone());
        if let Ok(mut cached) = worker_state.cached_ai_status.lock() {
            *cached = Some(AiProviderStatus {
                configured_mode: configured_mode.clone(),
                active_provider: active_provider.to_string(),
                device_name: runtime::detect_primary_gpu_name(),
                fallback_reason,
                cpu_thread_limit: cpu_threads,
                pause_on_browse,
            });
        }

        let (targets, raw_custom_exe, heic_custom_exe) = {
            let Ok(conn) = worker_state.open_read_conn() else {
                guard.last_error = Some("無法開啟資料庫讀取連線".to_string());
                return;
            };
            let list = match queries::list_pending_face_scan_items(&conn, &scope, folder_id) {
                Ok(l) => l,
                Err(e) => {
                    guard.last_error = Some(e);
                    return;
                }
            };
            let raw_exe = plugins::get_plugin_executable_path(&conn, "decoder-raw");
            let heic_exe = plugins::get_plugin_executable_path(&conn, "decoder-heic");
            (list, raw_exe, heic_exe)
        };

        guard.total = targets.len();
        if targets.is_empty() {
            return;
        }

        emit_progress(
            &worker_app,
            false,
            false,
            0,
            guard.total,
            0,
            "",
            active_provider,
            None,
        );

        let mut last_emit = Instant::now();
        let mut emitted_paused = false;
        let mut emitted_yielding = false;

        for item in targets {
            if worker_state.shutdown_requested.load(Ordering::SeqCst)
                || worker_state.face_scan_cancel.load(Ordering::SeqCst)
            {
                break;
            }

            // Pause handling
            while worker_state.face_scan_paused.load(Ordering::SeqCst) {
                if worker_state.shutdown_requested.load(Ordering::SeqCst)
                    || worker_state.face_scan_cancel.load(Ordering::SeqCst)
                {
                    return;
                }
                if !emitted_paused {
                    emitted_paused = true;
                    emit_progress(
                        &worker_app,
                        true,
                        false,
                        guard.processed,
                        guard.total,
                        guard.faces_found,
                        &item.filename,
                        active_provider,
                        None,
                    );
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            emitted_paused = false;

            // Yield to user browsing/video playback when enabled
            while worker_state.ai_pause_on_browse.load(Ordering::SeqCst) {
                if worker_state.shutdown_requested.load(Ordering::SeqCst)
                    || worker_state.face_scan_cancel.load(Ordering::SeqCst)
                {
                    return;
                }
                let last_act = worker_state.last_browse_activity_ms.load(Ordering::Relaxed);
                if last_act == 0 {
                    break;
                }
                let elapsed = now_epoch_ms().saturating_sub(last_act);
                if elapsed >= YIELD_DURATION_MS {
                    break;
                }
                if !emitted_yielding {
                    emitted_yielding = true;
                    emit_progress(
                        &worker_app,
                        false,
                        true,
                        guard.processed,
                        guard.total,
                        guard.faces_found,
                        &item.filename,
                        active_provider,
                        None,
                    );
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            emitted_yielding = false;

            let cache_dir = worker_state.current_cache_dir();
            let img = match pipeline::load_image_for_face_scan(
                &cache_dir,
                &item.full_path,
                &item.ext,
                item.mtime,
                item.size,
                raw_custom_exe.as_deref(),
                heic_custom_exe.as_deref(),
            ) {
                Ok(i) => i,
                Err(_) => {
                    if let Ok(conn) = worker_state.db.lock() {
                        let _ = conn.execute(
                            "UPDATE media_items SET face_scan_status = 3 WHERE id = ?1",
                            params![item.id],
                        );
                    }
                    guard.processed += 1;
                    continue;
                }
            };

            let detected = match detector.detect(&img) {
                Ok(d) => d,
                Err(_) => {
                    if let Ok(conn) = worker_state.db.lock() {
                        let _ = conn.execute(
                            "UPDATE media_items SET face_scan_status = 3 WHERE id = ?1",
                            params![item.id],
                        );
                    }
                    guard.processed += 1;
                    continue;
                }
            };

            if detected.is_empty() {
                if let Ok(conn) = worker_state.db.lock() {
                    let _ = conn.execute(
                        "UPDATE media_items SET face_scan_status = 2 WHERE id = ?1",
                        params![item.id],
                    );
                }
            } else {
                // Compute embeddings before taking DB write lock so UI DB queries stay snappy
                let mut prepared: Vec<([f32; 4], f32, Vec<f32>, Vec<u8>)> = Vec::with_capacity(detected.len());
                for face in &detected {
                    if worker_state.shutdown_requested.load(Ordering::SeqCst)
                        || worker_state.face_scan_cancel.load(Ordering::SeqCst)
                    {
                        return;
                    }
                    let aligned = pipeline::align_face_112(&img, &face.keypoints);
                    if let Ok(emb) = recognizer.extract_embedding(&aligned) {
                        let blob = pipeline::embedding_to_le_bytes(&emb);
                        prepared.push((face.bbox, face.score, emb, blob));
                    }
                }

                if prepared.is_empty() {
                    if let Ok(conn) = worker_state.db.lock() {
                        let _ = conn.execute(
                            "UPDATE media_items SET face_scan_status = 3 WHERE id = ?1",
                            params![item.id],
                        );
                    }
                } else {
                    let strictness = worker_state.current_cluster_strictness();
                    let mut inserted_ids: Vec<(i64, [f32; 4])> = Vec::with_capacity(prepared.len());
                    if let Ok(conn) = worker_state.db.lock() {
                        if conn.execute_batch("BEGIN IMMEDIATE;").is_ok() {
                            let tx_ok = (|| -> Result<(), String> {
                                for (bbox, score, emb, blob) in &prepared {
                                    let bbox_json = serde_json::json!({
                                        "x": bbox[0],
                                        "y": bbox[1],
                                        "w": bbox[2],
                                        "h": bbox[3],
                                    })
                                    .to_string();
                                    conn.execute(
                                        "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, thumb_path, is_manual, is_ignored, model_profile)
                                         VALUES (?1, NULL, ?2, ?3, ?4, NULL, 0, 0, ?5)",
                                        params![item.id, bbox_json, score, blob, &active_profile],
                                    )
                                    .map_err(|e| e.to_string())?;
                                    let face_id = conn.last_insert_rowid();
                                    let _ = cluster::assign_new_face_to_cluster(&conn, face_id, emb, &strictness)?;
                                    inserted_ids.push((face_id, *bbox));
                                }
                                conn.execute(
                                    "UPDATE media_items SET face_scan_status = 1 WHERE id = ?1",
                                    params![item.id],
                                )
                                .map_err(|e| e.to_string())?;
                                Ok(())
                            })();
                            if tx_ok.is_ok() {
                                let _ = conn.execute_batch("COMMIT;");
                            } else {
                                let _ = conn.execute_batch("ROLLBACK;");
                                inserted_ids.clear();
                                let _ = conn.execute(
                                    "UPDATE media_items SET face_scan_status = 3 WHERE id = ?1",
                                    params![item.id],
                                );
                            }
                        }
                    }

                    // Generate independent face crop thumbnails and update thumb_path
                    if !inserted_ids.is_empty() {
                        guard.faces_found += inserted_ids.len();
                        let mut thumb_updates: Vec<(i64, String)> = Vec::new();
                        for (face_id, bbox) in inserted_ids {
                            if let Ok(rel) = pipeline::generate_face_thumb_webp(
                                &worker_state.current_face_thumbs_dir(),
                                &img,
                                &bbox,
                                face_id,
                            ) {
                                thumb_updates.push((face_id, rel));
                            }
                        }
                        if !thumb_updates.is_empty() {
                            if let Ok(conn) = worker_state.db.lock() {
                                for (face_id, rel) in thumb_updates {
                                    let _ = conn.execute(
                                        "UPDATE faces SET thumb_path = ?2 WHERE id = ?1",
                                        params![face_id, rel],
                                    );
                                }
                            }
                        }
                    }
                }
            }

            guard.processed += 1;
            if guard.processed == 1
                || guard.processed == guard.total
                || guard.processed % 2 == 0
                || last_emit.elapsed() >= Duration::from_millis(300)
            {
                last_emit = Instant::now();
                emit_progress(
                    &worker_app,
                    false,
                    false,
                    guard.processed,
                    guard.total,
                    guard.faces_found,
                    &item.filename,
                    active_provider,
                    None,
                );
            }
        }
    });

    Ok(())
}

/// Performs synchronous on-demand face detection, alignment, ArcFace embedding, thumbnail crop,
/// and incremental clustering for a single static image (called inside `spawn_blocking`).
pub fn scan_single_media_face(
    state: &Arc<AppState>,
    media_id: i64,
) -> Result<SingleMediaFaceScanResult, String> {
    let (full_path, ext, media_type, size, mtime, scan_status, raw_custom_exe, heic_custom_exe) = {
        let conn = state.open_read_conn()?;
        let row: Option<(String, String, String, i64, i64, i32)> = conn
            .query_row(
                "SELECT full_path, ext, media_type, size, mtime, face_scan_status
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get::<_, i64>(5)? as i32)),
            )
            .ok();
        let Some((fp, ext, mtype, sz, mt, status)) = row else {
            return Err("找不到指定的媒體項目".to_string());
        };
        let raw_exe = plugins::get_plugin_executable_path(&conn, "decoder-raw");
        let heic_exe = plugins::get_plugin_executable_path(&conn, "decoder-heic");
        (fp, ext, mtype, sz, mt, status, raw_exe, heic_exe)
    };

    if media_type != "image" {
        return Err("即時人臉偵測僅支援靜態照片".to_string());
    }

    if scan_status == 1 || scan_status == 2 {
        let conn = state.open_read_conn()?;
        let faces = queries::list_media_faces(&conn, media_id)?;
        return Ok(SingleMediaFaceScanResult {
            face_scan_status: scan_status,
            faces,
            newly_scanned: false,
        });
    }

    let active_profile = state.current_active_model_profile();
    if active_profile.is_empty() {
        return Err("尚未安裝作用中的人臉辨識模型，請先前往「設定 → AI 與硬體」下載模型".to_string());
    }
    let models_dir = state.current_models_dir();
    let (det_path, rec_path) = models::verify_installed_model(&models_dir, &active_profile)
        .map_err(|_| "尚未安裝作用中的人臉辨識模型，請先前往「設定 → AI 與硬體」下載模型".to_string())?;

    let configured_mode = state.current_ai_hardware_mode();
    let cpu_threads = state.ai_cpu_threads.load(Ordering::SeqCst).clamp(1, 8);
    let cache_dir = state.current_cache_dir();

    let img = pipeline::load_image_for_face_scan(
        &cache_dir,
        &full_path,
        &ext,
        mtime,
        size,
        raw_custom_exe.as_deref(),
        heic_custom_exe.as_deref(),
    )?;

    let detector = ScrfdDetector::load(&det_path, &configured_mode, cpu_threads)
        .map_err(|e| format!("載入偵測模型失敗：{}", e))?;
    let detected = detector
        .detect(&img)
        .map_err(|e| format!("人臉偵測失敗：{}", e))?;

    if detected.is_empty() {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "UPDATE media_items SET face_scan_status = 2 WHERE id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(SingleMediaFaceScanResult {
            face_scan_status: 2,
            faces: Vec::new(),
            newly_scanned: true,
        });
    }

    let recognizer = ArcFaceRecognizer::load(&rec_path, detector.active_provider, cpu_threads)
        .map_err(|e| format!("載入辨識模型失敗：{}", e))?;

    let mut prepared: Vec<([f32; 4], f32, Vec<f32>, Vec<u8>)> = Vec::with_capacity(detected.len());
    for face in &detected {
        let aligned = pipeline::align_face_112(&img, &face.keypoints);
        if let Ok(emb) = recognizer.extract_embedding(&aligned) {
            let blob = pipeline::embedding_to_le_bytes(&emb);
            prepared.push((face.bbox, face.score, emb, blob));
        }
    }

    if prepared.is_empty() {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let _ = conn.execute(
            "UPDATE media_items SET face_scan_status = 3 WHERE id = ?1",
            params![media_id],
        );
        return Err("無法從偵測到的人臉提取特徵向量".to_string());
    }

    let strictness = state.current_cluster_strictness();
    let mut inserted_ids: Vec<(i64, [f32; 4])> = Vec::with_capacity(prepared.len());
    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| format!("開始單張人臉寫入交易失敗：{}", e))?;
        let tx_res = (|| -> Result<(), String> {
            // Remove any stale automatic rows from a previously failed scan attempt
            conn.execute(
                "DELETE FROM faces WHERE media_id = ?1 AND is_manual = 0 AND is_ignored = 0",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
            for (bbox, score, emb, blob) in &prepared {
                let bbox_json = serde_json::json!({
                    "x": bbox[0],
                    "y": bbox[1],
                    "w": bbox[2],
                    "h": bbox[3],
                })
                .to_string();
                conn.execute(
                    "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, thumb_path, is_manual, is_ignored, model_profile)
                     VALUES (?1, NULL, ?2, ?3, ?4, NULL, 0, 0, ?5)",
                    params![media_id, bbox_json, score, blob, &active_profile],
                )
                .map_err(|e| e.to_string())?;
                let face_id = conn.last_insert_rowid();
                let _ = cluster::assign_new_face_to_cluster(&conn, face_id, emb, &strictness)?;
                inserted_ids.push((face_id, *bbox));
            }
            conn.execute(
                "UPDATE media_items SET face_scan_status = 1 WHERE id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })();
        match tx_res {
            Ok(()) => {
                conn.execute_batch("COMMIT;")
                    .map_err(|e| format!("提交單張人臉寫入失敗：{}", e))?;
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(e);
            }
        }
    }

    let mut thumb_updates: Vec<(i64, String)> = Vec::new();
    for (face_id, bbox) in inserted_ids {
        if let Ok(rel) = pipeline::generate_face_thumb_webp(
            &state.current_face_thumbs_dir(),
            &img,
            &bbox,
            face_id,
        ) {
            thumb_updates.push((face_id, rel));
        }
    }
    if !thumb_updates.is_empty() {
        if let Ok(conn) = state.db.lock() {
            for (face_id, rel) in thumb_updates {
                let _ = conn.execute(
                    "UPDATE faces SET thumb_path = ?2 WHERE id = ?1",
                    params![face_id, rel],
                );
            }
        }
    }

    let conn = state.open_read_conn()?;
    let faces = queries::list_media_faces(&conn, media_id)?;
    Ok(SingleMediaFaceScanResult {
        face_scan_status: 1,
        faces,
        newly_scanned: true,
    })
}
