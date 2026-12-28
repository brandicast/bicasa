use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use zip::ZipArchive;

use crate::db::queries;
use crate::media::{export, thumbs};
use crate::state::{ensure_models_dir, AppState, MODELS_MARKER_FILE};

pub const MODEL_DOWNLOAD_EVENT: &str = "bicasa://ai-model-download";
pub const MAX_MODEL_FILE_BYTES: u64 = 300 * 1024 * 1024; // 300 MB per extracted ONNX file
pub const MAX_ZIP_ENTRIES: usize = 256;
const MIN_MODEL_FILE_BYTES: u64 = 1024;
const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];
const MAX_DOWNLOAD_REDIRECTS: usize = 5;

#[derive(Debug, Clone, Copy)]
pub struct ModelProfileSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub recommended: bool,
    pub download_url: &'static str,
    pub download_size_mb: u64,
    pub disk_size_mb: u64,
    pub max_download_bytes: u64,
    pub zip_sha256: &'static str,
    pub det_filename: &'static str,
    pub det_sha256: &'static str,
    pub rec_filename: &'static str,
    pub rec_sha256: &'static str,
}

pub const MODEL_PROFILES: &[ModelProfileSpec] = &[
    ModelProfileSpec {
        id: "buffalo_l",
        name: "高精度模型組 (buffalo_l)",
        description: "SCRFD-10G + ArcFace ResNet50，辨識精準度最高，適合有獨立顯卡（DirectML）的桌面環境。",
        recommended: true,
        download_url: "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
        download_size_mb: 281,
        disk_size_mb: 183,
        max_download_bytes: 350 * 1024 * 1024,
        zip_sha256: "80ffe37d8a5940d59a7384c201a2a38d4741f2f3c51eef46ebb28218a7b0ca2f",
        det_filename: "det_10g.onnx",
        det_sha256: "5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91",
        rec_filename: "w600k_r50.onnx",
        rec_sha256: "4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43",
    },
    ModelProfileSpec {
        id: "buffalo_sc",
        name: "輕量模型組 (buffalo_sc)",
        description: "SCRFD-500M + MobileFaceNet，體積小、推論快，適合純 CPU 筆電或節省磁碟空間。",
        recommended: false,
        download_url: "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_sc.zip",
        download_size_mb: 16,
        disk_size_mb: 16,
        max_download_bytes: 40 * 1024 * 1024,
        zip_sha256: "57d31b56b6ffa911c8a73cfc1707c73cab76efe7f13b675a05223bf42de47c72",
        det_filename: "det_500m.onnx",
        det_sha256: "5e4447f50245bbd7966bd6c0fa52938c61474a04ec7def48753668a9d8b4ea3a",
        rec_filename: "w600k_mbf.onnx",
        rec_sha256: "9cc6e4a75f0e2bf0b1aed94578f144d15175f357bdc05e815e5c4a02b319eb4f",
    },
];

pub fn is_allowed_model_download_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    ALLOWED_DOWNLOAD_HOSTS
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
}

pub fn verify_file_expected_sha256(
    path: &Path,
    expected_sha256: &str,
    label: &str,
) -> Result<(u64, String), String> {
    if expected_sha256.trim().is_empty() {
        return Err(format!("模型檔案 {} 缺少預期 SHA-256 釘選值", label));
    }
    let (size, actual_sha256) = compute_file_sha256(path)?;
    if !actual_sha256.eq_ignore_ascii_case(expected_sha256) {
        return Err(format!(
            "模型檔案 {} SHA-256 校驗失敗（預期 {}，實際 {}），已拒絕安裝",
            label, expected_sha256, actual_sha256
        ));
    }
    Ok((size, actual_sha256))
}

pub fn find_profile(profile_id: &str) -> Option<&'static ModelProfileSpec> {
    MODEL_PROFILES.iter().find(|p| p.id == profile_id)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelManifestFileEntry {
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelManifest {
    pub profile_id: String,
    pub installed_at: String,
    pub files: HashMap<String, ModelManifestFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelProfileDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub recommended: bool,
    pub download_url: String,
    pub download_size_mb: u64,
    pub disk_size_mb: u64,
    pub det_filename: String,
    pub rec_filename: String,
    pub installed: bool,
    pub active: bool,
    pub disk_bytes: u64,
    pub installed_at: Option<String>,
    pub sha256_map: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadEvent {
    pub profile_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub stage: String, // "downloading" | "extracting" | "verifying" | "done" | "error" | "cancelled"
    pub error: Option<String>,
}

pub fn profile_dir(models_dir: &Path, profile_id: &str) -> PathBuf {
    models_dir.join(profile_id)
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.json")
}

fn read_manifest(dir: &Path) -> Option<ModelManifest> {
    let raw = fs::read_to_string(manifest_path(dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn compute_file_sha256(path: &Path) -> Result<(u64, String), String> {
    let mut file = File::open(path)
        .map_err(|e| format!("無法讀取模型檔案 {}: {}", path.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("讀取模型檔案失敗 {}: {}", path.display(), e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    Ok((total, hex::encode(hasher.finalize())))
}

fn write_manifest(dir: &Path, profile: &ModelProfileSpec) -> Result<ModelManifest, String> {
    let mut files = HashMap::new();
    for fname in [profile.det_filename, profile.rec_filename] {
        let p = dir.join(fname);
        let (size, sha256) = compute_file_sha256(&p)?;
        files.insert(fname.to_string(), ModelManifestFileEntry { size, sha256 });
    }
    let manifest = ModelManifest {
        profile_id: profile.id.to_string(),
        installed_at: queries::now_iso(),
        files,
    };
    let json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest 失敗：{}", e))?;
    write_atomic_file(&manifest_path(dir), json.as_bytes())?;
    Ok(manifest)
}

fn write_atomic_file(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("建立模型目錄失敗 {}: {}", parent.display(), e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = target.with_file_name(format!(".bicasa_model_{}_{}.tmp", std::process::id(), nanos));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("寫入模型暫存檔失敗：{}", e));
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("提交模型檔案失敗：{}", e));
    }
    Ok(())
}

fn copy_reader_atomic_limited(
    reader: impl Read,
    target: &Path,
    max_bytes: u64,
) -> Result<u64, String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("建立模型目錄失敗 {}: {}", parent.display(), e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = target.with_file_name(format!(".bicasa_model_{}_{}.tmp", std::process::id(), nanos));

    let res = (|| -> Result<u64, String> {
        let mut out = File::create(&tmp)
            .map_err(|e| format!("建立模型暫存檔失敗：{}", e))?;
        let mut limited = reader.take(max_bytes + 1);
        let mut buf = [0u8; 64 * 1024];
        let mut written = 0u64;
        loop {
            let n = limited
                .read(&mut buf)
                .map_err(|e| format!("解壓／讀取模型資料失敗：{}", e))?;
            if n == 0 {
                break;
            }
            written = written.saturating_add(n as u64);
            if written > max_bytes {
                return Err(format!(
                    "單一模型檔案超過安全上限（{} MB），已中止",
                    max_bytes / (1024 * 1024)
                ));
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("寫入模型暫存檔失敗：{}", e))?;
        }
        out.flush()
            .map_err(|e| format!("flush 模型暫存檔失敗：{}", e))?;
        out.sync_all()
            .map_err(|e| format!("sync 模型暫存檔失敗：{}", e))?;
        Ok(written)
    })();

    let written = match res {
        Ok(w) => w,
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
    };

    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("提交模型檔案失敗：{}", e));
    }
    Ok(written)
}

/// Validates a zip entry name against Zip Slip / path traversal attacks.
pub fn is_safe_zip_entry_name(raw_name: &str) -> bool {
    if raw_name.is_empty()
        || raw_name.starts_with('/')
        || raw_name.starts_with('\\')
        || raw_name.contains('\0')
        || raw_name.contains(':')
    {
        return false;
    }
    let normalized = raw_name.replace('\\', "/");
    for seg in normalized.split('/') {
        if seg == ".." {
            return false;
        }
    }
    true
}

/// Safely extracts ONLY the required two `.onnx` files (`det_*.onnx`, `w600k_*.onnx`)
/// for the specified profile from a zip archive, rejecting Zip Slip traversal and zip bombs.
pub fn extract_model_zip_safe(
    zip_path: &Path,
    profile: &ModelProfileSpec,
    dest_dir: &Path,
) -> Result<ModelManifest, String> {
    extract_model_zip_safe_with_min_bytes(zip_path, profile, dest_dir, MIN_MODEL_FILE_BYTES)
}

fn extract_model_zip_safe_with_min_bytes(
    zip_path: &Path,
    profile: &ModelProfileSpec,
    dest_dir: &Path,
    min_bytes: u64,
) -> Result<ModelManifest, String> {
    let file = File::open(zip_path)
        .map_err(|e| format!("無法開啟模型壓縮檔 {}: {}", zip_path.display(), e))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("無效的模型 ZIP 檔案：{}", e))?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "模型 ZIP 項目數量超過安全上限（{} 筆，上限 {} 筆），已拒絕解壓",
            archive.len(),
            MAX_ZIP_ENTRIES
        ));
    }

    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("無法建立模型目標目錄 {}: {}", dest_dir.display(), e))?;

    let mut found_det = false;
    let mut found_rec = false;
    let mut written_paths: Vec<PathBuf> = Vec::new();
    let cleanup_written = |paths: &[PathBuf]| {
        for p in paths {
            let _ = fs::remove_file(p);
        }
    };

    for i in 0..archive.len() {
        let entry = match archive.by_index(i) {
            Ok(e) => e,
            Err(e) => {
                cleanup_written(&written_paths);
                return Err(format!("讀取 ZIP 項目失敗：{}", e));
            }
        };
        let raw_name = entry.name().to_string();
        if !is_safe_zip_entry_name(&raw_name) || entry.enclosed_name().is_none() {
            cleanup_written(&written_paths);
            return Err(format!("偵測到不安全的 ZIP 路徑（Zip Slip 防護已攔截）：{}", raw_name));
        }
        if let Some(mode) = entry.unix_mode() {
            if (mode & 0o170000) == 0o120000 {
                cleanup_written(&written_paths);
                return Err(format!(
                    "偵測到 ZIP 符號連結項目（已拒收）：{}",
                    raw_name
                ));
            }
        }
        if entry.is_dir() {
            continue;
        }
        let normalized_name = raw_name.replace('\\', "/");
        let Some(file_name) = Path::new(&normalized_name)
            .file_name()
            .and_then(|n| n.to_str())
        else {
            continue;
        };

        let target_name = if file_name == profile.det_filename {
            found_det = true;
            profile.det_filename
        } else if file_name == profile.rec_filename {
            found_rec = true;
            profile.rec_filename
        } else {
            // Skip all other bundled files (e.g. genderage.onnx, 2d106det.onnx, 1k3d68.onnx)
            continue;
        };

        if entry.size() > MAX_MODEL_FILE_BYTES {
            cleanup_written(&written_paths);
            return Err(format!(
                "ZIP 內檔案 {} 宣告大小超過上限（{} MB）",
                target_name,
                MAX_MODEL_FILE_BYTES / (1024 * 1024)
            ));
        }

        let target_path = dest_dir.join(target_name);
        let written = match copy_reader_atomic_limited(entry, &target_path, MAX_MODEL_FILE_BYTES) {
            Ok(w) => w,
            Err(e) => {
                cleanup_written(&written_paths);
                return Err(e);
            }
        };
        if written < min_bytes {
            let _ = fs::remove_file(&target_path);
            cleanup_written(&written_paths);
            return Err(format!("模型檔案 {} 內容過小或已損毀", target_name));
        }
        written_paths.push(target_path);
    }

    if !found_det || !found_rec {
        cleanup_written(&written_paths);
        let mut missing = Vec::new();
        if !found_det {
            missing.push(profile.det_filename);
        }
        if !found_rec {
            missing.push(profile.rec_filename);
        }
        return Err(format!(
            "壓縮檔缺少 {} 所需的模型檔：{}",
            profile.id,
            missing.join("、")
        ));
    }

    for (fname, expected_sha) in [
        (profile.det_filename, profile.det_sha256),
        (profile.rec_filename, profile.rec_sha256),
    ] {
        let target_path = dest_dir.join(fname);
        if let Err(e) = verify_file_expected_sha256(&target_path, expected_sha, fname) {
            cleanup_written(&written_paths);
            return Err(e);
        }
    }

    match write_manifest(dest_dir, profile) {
        Ok(m) => Ok(m),
        Err(e) => {
            cleanup_written(&written_paths);
            Err(e)
        }
    }
}

pub fn is_profile_installed(models_dir: &Path, profile: &ModelProfileSpec) -> bool {
    let dir = profile_dir(models_dir, profile.id);
    let det = dir.join(profile.det_filename);
    let rec = dir.join(profile.rec_filename);
    let det_ok = fs::metadata(&det).map(|m| m.is_file() && m.len() > 0).unwrap_or(false);
    let rec_ok = fs::metadata(&rec).map(|m| m.is_file() && m.len() > 0).unwrap_or(false);
    det_ok && rec_ok
}

pub fn verify_installed_model(
    models_dir: &Path,
    profile_id: &str,
) -> Result<(PathBuf, PathBuf), String> {
    let profile = find_profile(profile_id)
        .ok_or_else(|| format!("未知的模型組：{}", profile_id))?;
    let dir = profile_dir(models_dir, profile.id);
    let det = dir.join(profile.det_filename);
    let rec = dir.join(profile.rec_filename);
    for p in [&det, &rec] {
        let meta = fs::metadata(p)
            .map_err(|_| format!("模型檔案不存在：{}，請先下載或匯入模型", p.display()))?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(format!("模型檔案異常或為空：{}", p.display()));
        }
    }
    if let Some(manifest) = read_manifest(&dir) {
        for fname in [profile.det_filename, profile.rec_filename] {
            if let Some(expected) = manifest.files.get(fname) {
                let file_path = dir.join(fname);
                let (actual_size, actual_sha256) = compute_file_sha256(&file_path)?;
                if actual_size != expected.size {
                    return Err(format!(
                        "模型檔案 {} 大小與 manifest 不符（可能已損毀），請重新下載或匯入",
                        fname
                    ));
                }
                if !expected.sha256.is_empty()
                    && !actual_sha256.eq_ignore_ascii_case(&expected.sha256)
                {
                    return Err(format!(
                        "模型檔案 {} SHA-256 校驗失敗（檔案已遭修改或損毀），請重新下載或匯入",
                        fname
                    ));
                }
            }
        }
    }
    Ok((det, rec))
}

pub fn dir_disk_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            total = total.saturating_add(dir_disk_bytes(&entry.path()));
        } else if ft.is_file() {
            total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
        }
    }
    total
}

pub fn list_model_profiles(models_dir: &Path, active_profile_id: &str) -> Vec<AiModelProfileDto> {
    MODEL_PROFILES
        .iter()
        .map(|spec| {
            let dir = profile_dir(models_dir, spec.id);
            let installed = is_profile_installed(models_dir, spec);
            let disk_bytes = if dir.is_dir() { dir_disk_bytes(&dir) } else { 0 };
            let manifest = if installed { read_manifest(&dir) } else { None };
            let sha256_map = manifest.as_ref().map(|m| {
                m.files
                    .iter()
                    .map(|(k, v)| (k.clone(), v.sha256.clone()))
                    .collect()
            });
            AiModelProfileDto {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                description: spec.description.to_string(),
                recommended: spec.recommended,
                download_url: spec.download_url.to_string(),
                download_size_mb: spec.download_size_mb,
                disk_size_mb: spec.disk_size_mb,
                det_filename: spec.det_filename.to_string(),
                rec_filename: spec.rec_filename.to_string(),
                installed,
                active: installed && active_profile_id == spec.id,
                disk_bytes,
                installed_at: manifest.map(|m| m.installed_at),
                sha256_map,
            }
        })
        .collect()
}

pub fn first_installed_profile_id(models_dir: &Path) -> Option<&'static str> {
    MODEL_PROFILES
        .iter()
        .find(|p| is_profile_installed(models_dir, p))
        .map(|p| p.id)
}

fn auto_activate_if_empty(state: &AppState, profile_id: &str) {
    if state.current_active_model_profile().is_empty() {
        if let Ok(conn) = state.db.lock() {
            let _ = queries::set_setting(&conn, "ai_active_model_profile", profile_id);
        }
        state.set_active_model_profile_mem(profile_id);
    }
}

struct DownloadFlagGuard(Arc<std::sync::atomic::AtomicBool>);

impl Drop for DownloadFlagGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct TempZipGuard(PathBuf);

impl Drop for TempZipGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn emit_download(app: &AppHandle, ev: ModelDownloadEvent) {
    let _ = app.emit(MODEL_DOWNLOAD_EVENT, ev);
}

pub async fn download_model_profile(
    app: AppHandle,
    state: Arc<AppState>,
    profile_id: String,
) -> Result<(), String> {
    let profile = find_profile(&profile_id)
        .ok_or_else(|| format!("未知的模型組：{}", profile_id))?;

    if state.storage_migration_running.load(Ordering::SeqCst) {
        return Err("ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再下載模型".to_string());
    }
    if state
        .model_download_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("目前已有模型正在下載中，請等待完成或先取消".to_string());
    }
    let _flag_guard = DownloadFlagGuard(state.model_download_running.clone());
    if state.storage_migration_running.load(Ordering::SeqCst) {
        return Err("ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再下載模型".to_string());
    }
    state.model_download_cancel.store(false, Ordering::SeqCst);

    let models_dir = state.current_models_dir();
    ensure_models_dir(&models_dir)?;

    let required_bytes = (profile.download_size_mb + profile.disk_size_mb + 256) * 1024 * 1024;
    if let Some(free_bytes) = export::get_free_disk_bytes(&models_dir) {
        if free_bytes < required_bytes {
            let err = format!(
                "目標磁碟可用空間不足（需要至少 {} MB，目前僅剩 {} MB）",
                required_bytes / (1024 * 1024),
                free_bytes / (1024 * 1024)
            );
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
    }

    let parsed_url = reqwest::Url::parse(profile.download_url)
        .map_err(|e| format!("模型下載網址無效：{}", e))?;
    if !is_allowed_model_download_url(&parsed_url) {
        return Err(format!("模型下載網址未通過白名單驗證：{}", profile.download_url));
    }

    let tmp_zip = models_dir.join(format!("{}.zip.tmp", profile.id));
    let _ = fs::remove_file(&tmp_zip);
    let _tmp_zip_guard = TempZipGuard(tmp_zip.clone());

    emit_download(
        &app,
        ModelDownloadEvent {
            profile_id: profile.id.to_string(),
            downloaded_bytes: 0,
            total_bytes: profile.download_size_mb * 1024 * 1024,
            stage: "downloading".to_string(),
            error: None,
        },
    );

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_DOWNLOAD_REDIRECTS {
            return attempt.error("下載重導向次數超過上限（5 次）");
        }
        if !is_allowed_model_download_url(attempt.url()) {
            let msg = format!("已攔截非白名單重導向網址：{}", attempt.url());
            return attempt.error(msg);
        }
        attempt.follow()
    });

    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .timeout(Duration::from_secs(1800))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| format!("建立 HTTP 連線失敗：{}", e))?;

    let resp = match client.get(parsed_url).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let err = format!("下載失敗（HTTP {}）", r.status());
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
        Err(e) => {
            let err = format!("連線下載伺服器失敗：{}", e);
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
    };

    if let Some(cl) = resp.content_length() {
        if cl > profile.max_download_bytes {
            let err = format!(
                "遠端模型壓縮檔大小超過安全上限（{} MB，上限 {} MB），已中止下載",
                cl / (1024 * 1024),
                profile.max_download_bytes / (1024 * 1024)
            );
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: cl,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
    }

    let total_bytes = resp
        .content_length()
        .unwrap_or(profile.download_size_mb * 1024 * 1024);

    let mut out_file = match File::create(&tmp_zip) {
        Ok(f) => f,
        Err(e) => {
            let err = format!("無法建立暫存下載檔：{}", e);
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: 0,
                    total_bytes,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
    };

    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    while let Some(chunk_res) = stream.next().await {
        if state.model_download_cancel.load(Ordering::SeqCst)
            || state.shutdown_requested.load(Ordering::SeqCst)
        {
            drop(out_file);
            let _ = fs::remove_file(&tmp_zip);
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    stage: "cancelled".to_string(),
                    error: None,
                },
            );
            return Ok(());
        }

        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(out_file);
                let _ = fs::remove_file(&tmp_zip);
                let err = format!("下載中斷：{}", e);
                emit_download(
                    &app,
                    ModelDownloadEvent {
                        profile_id: profile.id.to_string(),
                        downloaded_bytes: downloaded,
                        total_bytes,
                        stage: "error".to_string(),
                        error: Some(err.clone()),
                    },
                );
                return Err(err);
            }
        };

        let next_downloaded = downloaded.saturating_add(chunk.len() as u64);
        if next_downloaded > profile.max_download_bytes {
            drop(out_file);
            let _ = fs::remove_file(&tmp_zip);
            let err = format!(
                "下載資料超過安全上限（{} MB），已中止並刪除暫存檔",
                profile.max_download_bytes / (1024 * 1024)
            );
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }

        if let Err(e) = out_file.write_all(&chunk) {
            drop(out_file);
            let _ = fs::remove_file(&tmp_zip);
            let err = format!("寫入暫存檔失敗：{}", e);
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    stage: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }

        downloaded = next_downloaded;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            last_emit = Instant::now();
            emit_download(
                &app,
                ModelDownloadEvent {
                    profile_id: profile.id.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    stage: "downloading".to_string(),
                    error: None,
                },
            );
        }
    }

    if let Err(e) = out_file.flush().and_then(|_| out_file.sync_all()) {
        drop(out_file);
        let _ = fs::remove_file(&tmp_zip);
        let err = format!("寫入並同步模型暫存檔失敗：{}", e);
        emit_download(
            &app,
            ModelDownloadEvent {
                profile_id: profile.id.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: downloaded.max(total_bytes),
                stage: "error".to_string(),
                error: Some(err.clone()),
            },
        );
        return Err(err);
    }
    drop(out_file);

    emit_download(
        &app,
        ModelDownloadEvent {
            profile_id: profile.id.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: downloaded.max(total_bytes),
            stage: "verifying".to_string(),
            error: None,
        },
    );

    let zip_verify_path = tmp_zip.clone();
    let zip_label = format!("{}.zip", profile.id);
    let expected_zip_sha = profile.zip_sha256;
    let zip_verify_res = tokio::task::spawn_blocking(move || {
        verify_file_expected_sha256(&zip_verify_path, expected_zip_sha, &zip_label)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);

    if let Err(err) = zip_verify_res {
        let _ = fs::remove_file(&tmp_zip);
        emit_download(
            &app,
            ModelDownloadEvent {
                profile_id: profile.id.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: downloaded,
                stage: "error".to_string(),
                error: Some(err.clone()),
            },
        );
        return Err(err);
    }

    emit_download(
        &app,
        ModelDownloadEvent {
            profile_id: profile.id.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: downloaded.max(total_bytes),
            stage: "extracting".to_string(),
            error: None,
        },
    );

    let dest_dir = profile_dir(&models_dir, profile.id);
    let zip_clone = tmp_zip.clone();
    let extract_res = tokio::task::spawn_blocking(move || {
        extract_model_zip_safe(&zip_clone, profile, &dest_dir)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);

    let _ = fs::remove_file(&tmp_zip);

    if let Err(err) = extract_res {
        emit_download(
            &app,
            ModelDownloadEvent {
                profile_id: profile.id.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: downloaded,
                stage: "error".to_string(),
                error: Some(err.clone()),
            },
        );
        return Err(err);
    }

    emit_download(
        &app,
        ModelDownloadEvent {
            profile_id: profile.id.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: downloaded,
            stage: "verifying".to_string(),
            error: None,
        },
    );

    if let Err(err) = verify_installed_model(&models_dir, profile.id) {
        emit_download(
            &app,
            ModelDownloadEvent {
                profile_id: profile.id.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: downloaded,
                stage: "error".to_string(),
                error: Some(err.clone()),
            },
        );
        return Err(err);
    }

    auto_activate_if_empty(&state, profile.id);

    emit_download(
        &app,
        ModelDownloadEvent {
            profile_id: profile.id.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: downloaded,
            stage: "done".to_string(),
            error: None,
        },
    );
    Ok(())
}

pub fn import_model_profile(
    state: &AppState,
    profile_id: &str,
    zip_path: Option<&str>,
    det_path: Option<&str>,
    rec_path: Option<&str>,
) -> Result<(), String> {
    let profile = find_profile(profile_id)
        .ok_or_else(|| format!("未知的模型組：{}", profile_id))?;
    let models_dir = state.current_models_dir();
    ensure_models_dir(&models_dir)?;
    let dest_dir = profile_dir(&models_dir, profile.id);

    if let Some(zp) = zip_path.map(str::trim).filter(|s| !s.is_empty()) {
        extract_model_zip_safe(Path::new(zp), profile, &dest_dir)?;
    } else if let (Some(dp), Some(rp)) = (
        det_path.map(str::trim).filter(|s| !s.is_empty()),
        rec_path.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        let d_src = Path::new(dp);
        let r_src = Path::new(rp);
        for (label, p) in [("偵測模型", d_src), ("辨識模型", r_src)] {
            if !p.is_file() {
                return Err(format!("{}檔案不存在：{}", label, p.display()));
            }
            let is_onnx = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("onnx"))
                .unwrap_or(false);
            if !is_onnx {
                return Err(format!("{}必須為 .onnx 檔案：{}", label, p.display()));
            }
        }
        fs::create_dir_all(&dest_dir)
            .map_err(|e| format!("無法建立模型目錄：{}", e))?;
        let det_dest = dest_dir.join(profile.det_filename);
        let rec_dest = dest_dir.join(profile.rec_filename);
        let cleanup_pair = || {
            let _ = fs::remove_file(&det_dest);
            let _ = fs::remove_file(&rec_dest);
        };

        let d_file = File::open(d_src).map_err(|e| format!("開啟偵測模型失敗：{}", e))?;
        let det_written = copy_reader_atomic_limited(d_file, &det_dest, MAX_MODEL_FILE_BYTES)?;
        if det_written < MIN_MODEL_FILE_BYTES {
            cleanup_pair();
            return Err(format!(
                "偵測模型檔案 {} 內容過小（{} bytes），請確認選擇正確的 .onnx 檔案",
                profile.det_filename, det_written
            ));
        }

        let r_file = match File::open(r_src) {
            Ok(f) => f,
            Err(e) => {
                cleanup_pair();
                return Err(format!("開啟辨識模型失敗：{}", e));
            }
        };
        let rec_written = match copy_reader_atomic_limited(r_file, &rec_dest, MAX_MODEL_FILE_BYTES) {
            Ok(w) => w,
            Err(e) => {
                cleanup_pair();
                return Err(e);
            }
        };
        if rec_written < MIN_MODEL_FILE_BYTES {
            cleanup_pair();
            return Err(format!(
                "辨識模型檔案 {} 內容過小（{} bytes），請確認選擇正確的 .onnx 檔案",
                profile.rec_filename, rec_written
            ));
        }

        if let Err(e) = verify_file_expected_sha256(&det_dest, profile.det_sha256, profile.det_filename) {
            cleanup_pair();
            return Err(e);
        }
        if let Err(e) = verify_file_expected_sha256(&rec_dest, profile.rec_sha256, profile.rec_filename) {
            cleanup_pair();
            return Err(e);
        }

        if let Err(e) = write_manifest(&dest_dir, profile) {
            cleanup_pair();
            return Err(e);
        }
    } else {
        return Err("請選擇模型 .zip 壓縮檔，或同時選擇 det_*.onnx 與 w600k_*.onnx".to_string());
    }

    auto_activate_if_empty(state, profile.id);
    Ok(())
}

pub fn remove_model_profile(
    state: &AppState,
    profile_id: &str,
    clear_face_data: bool,
) -> Result<(), String> {
    let profile = find_profile(profile_id)
        .ok_or_else(|| format!("未知的模型組：{}", profile_id))?;

    // Stop active face scan before deleting model files or clearing face data
    state.stop_and_wait_face_scan(Duration::from_millis(1500));

    let models_dir = state.current_models_dir();
    let dir = profile_dir(&models_dir, profile.id);
    if dir.is_dir() {
        if !models_dir.join(MODELS_MARKER_FILE).is_file() {
            return Err(format!(
                "模型目錄缺少安全標記檔 {}，已拒絕刪除：{}",
                MODELS_MARKER_FILE,
                dir.display()
            ));
        }
        fs::remove_dir_all(&dir)
            .map_err(|e| format!("無法移除模型目錄 {}：{}", dir.display(), e))?;
    }

    let was_active = state.current_active_model_profile() == profile.id;
    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        if clear_face_data {
            let new_active = if was_active { Some("") } else { None };
            queries::clear_all_face_data_tx(&conn, new_active)?;
        } else if was_active {
            queries::set_setting(&conn, "ai_active_model_profile", "")?;
        }
    }
    if was_active {
        state.set_active_model_profile_mem("");
    }
    if clear_face_data {
        crate::ai::pipeline::clear_face_thumbs_dir(&state.current_face_thumbs_dir());
    }
    Ok(())
}

pub fn switch_active_model_profile(
    state: &AppState,
    target_profile_id: &str,
    confirm_clear_data: bool,
) -> Result<(), String> {
    let profile = find_profile(target_profile_id)
        .ok_or_else(|| format!("未知的模型組：{}", target_profile_id))?;
    let models_dir = state.current_models_dir();
    verify_installed_model(&models_dir, profile.id)?;

    state.stop_and_wait_face_scan(Duration::from_millis(1500));

    let needs_clear = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::has_faces_from_other_model(&conn, profile.id)?
    };

    if needs_clear && !confirm_clear_data {
        return Err("NEED_CONFIRM_CLEAR".to_string());
    }

    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        if needs_clear {
            queries::clear_all_face_data_tx(&conn, Some(profile.id))?;
        } else {
            queries::set_setting(&conn, "ai_active_model_profile", profile.id)?;
        }
    }
    state.set_active_model_profile_mem(profile.id);

    if needs_clear {
        crate::ai::pipeline::clear_face_thumbs_dir(&state.current_face_thumbs_dir());
    }
    Ok(())
}

/// Checks whether `path` is a UNC path or resides on a Windows remote/network/optical drive.
pub fn is_network_or_unc_path(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.starts_with(r"\\?\UNC\") || trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        // Distinguish `\\?\C:\...` verbatim local paths from UNC paths
        if let Some(after_verb) = trimmed.strip_prefix(r"\\?\") {
            let bytes = after_verb.as_bytes();
            if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
                // Local verbatim path — fall through to GetDriveTypeW check below
            } else {
                return true;
            }
        } else {
            return true;
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

        let stripped = thumbs::strip_verbatim_prefix(path);
        let s = stripped.to_string_lossy();
        let bytes = s.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            let root = format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
            let wide: Vec<u16> = OsStr::new(&root)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let drive_type = unsafe { GetDriveTypeW(wide.as_ptr()) };
            // Allow only DRIVE_REMOVABLE (2) and DRIVE_FIXED (3); block UNKNOWN (0),
            // NO_ROOT_DIR (1), REMOTE (4), CDROM (5), and RAMDISK (6).
            if drive_type != 2 && drive_type != 3 {
                return true;
            }
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn make_temp_base(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_ai_models_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_test_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut zw = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(data).unwrap();
        }
        zw.finish().unwrap();
    }

    #[test]
    fn zip_slip_entries_are_rejected_and_nothing_escapes() {
        let base = make_temp_base("zipslip");
        let dest = base.join("models").join("buffalo_sc");
        let profile = find_profile("buffalo_sc").unwrap();

        for evil_name in ["../evil.onnx", "sub/../../escape.onnx", "/abs/path.onnx", "C:\\evil.onnx"] {
            let zp = base.join("evil.zip");
            write_test_zip(&zp, &[(evil_name, b"malicious-payload")]);
            let res = extract_model_zip_safe_with_min_bytes(&zp, profile, &dest, 1);
            assert!(res.is_err(), "expected Zip Slip rejection for '{}'", evil_name);
        }
        assert!(!base.join("evil.onnx").exists());
        assert!(!base.join("escape.onnx").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn zip_extracts_only_required_onnx_files_and_writes_sha256_manifest() {
        let base = make_temp_base("zip_ok");
        let dest = base.join("models").join("buffalo_sc");
        let zp = base.join("buffalo_sc.zip");
        let synth_profile = ModelProfileSpec {
            id: "buffalo_sc",
            name: "test",
            description: "test",
            recommended: false,
            download_url: "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_sc.zip",
            download_size_mb: 16,
            disk_size_mb: 16,
            max_download_bytes: 40 * 1024 * 1024,
            zip_sha256: "",
            det_filename: "det_500m.onnx",
            det_sha256: "f955bdcb6611c4e3033cf5104e01c732001da4a79e23f7771fc6f0216195bd6e",
            rec_filename: "w600k_mbf.onnx",
            rec_sha256: "32090522b93f6c897f40a4920361f5078fcccf9bbcbae10a513d2e4e41ef3882",
        };

        let det_bytes = vec![0x11u8; 2048];
        let rec_bytes = vec![0x22u8; 2048];
        let extra_bytes = vec![0x33u8; 512];
        write_test_zip(
            &zp,
            &[
                ("buffalo_sc/det_500m.onnx", &det_bytes),
                ("buffalo_sc/w600k_mbf.onnx", &rec_bytes),
                ("buffalo_sc/genderage.onnx", &extra_bytes),
            ],
        );

        let manifest = extract_model_zip_safe(&zp, &synth_profile, &dest).unwrap();
        assert!(dest.join("det_500m.onnx").is_file());
        assert!(dest.join("w600k_mbf.onnx").is_file());
        assert!(!dest.join("genderage.onnx").exists(), "extra model files must be skipped");
        assert!(dest.join("manifest.json").is_file());
        assert_eq!(manifest.files.len(), 2);
        let (_, expected_sha) = compute_file_sha256(&dest.join("det_500m.onnx")).unwrap();
        assert_eq!(manifest.files["det_500m.onnx"].sha256, expected_sha);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn redirect_allowlist_checks_https_and_hosts() {
        for ok in [
            "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
            "https://objects.githubusercontent.com/github-production-release-asset/foo",
            "https://release-assets.githubusercontent.com/asset.zip",
            "HTTPS://GITHUB.COM/org/repo/releases/download/v1/a.zip",
        ] {
            let url = reqwest::Url::parse(ok).unwrap();
            assert!(is_allowed_model_download_url(&url), "expected allowed: {}", ok);
        }

        for bad in [
            "http://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
            "https://evil.example/buffalo_l.zip",
            "https://github.com.evil.example/buffalo_l.zip",
            "https://raw.githubusercontent.com/foo/bar.zip",
            "ftp://github.com/buffalo_l.zip",
        ] {
            let url = reqwest::Url::parse(bad).unwrap();
            assert!(!is_allowed_model_download_url(&url), "expected blocked: {}", bad);
        }
    }

    #[test]
    fn zip_rejects_excessive_entry_count() {
        let base = make_temp_base("zip_bomb_entries");
        let dest = base.join("models").join("buffalo_sc");
        let zp = base.join("many.zip");
        let profile = find_profile("buffalo_sc").unwrap();

        let file = File::create(&zp).unwrap();
        let mut zw = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        for i in 0..=MAX_ZIP_ENTRIES {
            zw.start_file(format!("e_{}.txt", i), opts).unwrap();
            zw.write_all(b"x").unwrap();
        }
        zw.finish().unwrap();

        let err = extract_model_zip_safe(&zp, profile, &dest).unwrap_err();
        assert!(err.contains("上限"), "unexpected error: {}", err);
        assert!(!dest.join("manifest.json").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn zip_rejects_symlink_entry() {
        let base = make_temp_base("zip_symlink");
        let dest = base.join("models").join("buffalo_sc");
        let zp = base.join("sym.zip");
        let profile = find_profile("buffalo_sc").unwrap();

        let file = File::create(&zp).unwrap();
        let mut zw = ZipWriter::new(file);
        zw.add_symlink(
            "buffalo_sc/det_500m.onnx",
            "/etc/passwd",
            SimpleFileOptions::default(),
        )
        .unwrap();
        zw.finish().unwrap();

        let err = extract_model_zip_safe(&zp, profile, &dest).unwrap_err();
        assert!(err.contains("符號連結"), "unexpected error: {}", err);
        assert!(!dest.join("det_500m.onnx").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn zip_rejects_mismatched_pinned_sha256_and_cleans_up() {
        let base = make_temp_base("zip_bad_sha");
        let dest = base.join("models").join("buffalo_sc");
        let zp = base.join("tampered.zip");
        let profile = find_profile("buffalo_sc").unwrap();

        let det_bytes = vec![0x44u8; 2048];
        let rec_bytes = vec![0x55u8; 2048];
        write_test_zip(
            &zp,
            &[
                ("buffalo_sc/det_500m.onnx", &det_bytes),
                ("buffalo_sc/w600k_mbf.onnx", &rec_bytes),
            ],
        );

        let err = extract_model_zip_safe(&zp, profile, &dest).unwrap_err();
        assert!(err.contains("SHA-256"), "unexpected error: {}", err);
        assert!(!dest.join("det_500m.onnx").exists());
        assert!(!dest.join("w600k_mbf.onnx").exists());
        assert!(!dest.join("manifest.json").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn remove_model_profile_refuses_without_marker_file() {
        let base = make_temp_base("rm_no_marker");
        let state = AppState::for_test(&base).unwrap();
        let models_dir = state.current_models_dir();
        install_dummy_profile(&models_dir, "buffalo_sc");
        let marker = models_dir.join(MODELS_MARKER_FILE);
        fs::remove_file(&marker).unwrap();

        let err = remove_model_profile(&state, "buffalo_sc", false).unwrap_err();
        assert!(err.contains(MODELS_MARKER_FILE), "unexpected error: {}", err);
        assert!(profile_dir(&models_dir, "buffalo_sc").is_dir());

        let _ = fs::remove_dir_all(&base);
    }

    fn seed_face_row(state: &AppState, model_profile: &str) -> PathBuf {
        let thumb_rel = "01/1.webp";
        let thumb_abs = state.current_face_thumbs_dir().join("01").join("1.webp");
        fs::create_dir_all(thumb_abs.parent().unwrap()).unwrap();
        fs::write(&thumb_abs, b"webp-face").unwrap();

        let conn = state.db.lock().unwrap();
        conn.execute("INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\P', 'P', '2026-01-01')", []).unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute("INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'P', 'C:\\\\P')", params![rid]).unwrap();
        let fid = conn.last_insert_rowid();
        conn.execute("INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at, face_scan_status) VALUES (?1, 'C:\\\\P\\\\a.jpg', 'a.jpg', '.jpg', 'image', 100, 100, '2026-01-01', 1)", params![fid]).unwrap();
        let mid = conn.last_insert_rowid();
        conn.execute("INSERT INTO persons (name, created_at) VALUES ('Alice', '2026-01-01')", []).unwrap();
        let pid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, thumb_path, model_profile) VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.9, ?3, ?4)",
            params![mid, pid, thumb_rel, model_profile],
        ).unwrap();
        thumb_abs
    }

    fn install_dummy_profile(models_dir: &Path, profile_id: &str) {
        let spec = find_profile(profile_id).unwrap();
        let dir = profile_dir(models_dir, profile_id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(spec.det_filename), vec![1u8; 2048]).unwrap();
        fs::write(dir.join(spec.rec_filename), vec![2u8; 2048]).unwrap();
        write_manifest(&dir, spec).unwrap();
    }

    #[test]
    fn remove_model_respects_clear_face_data_flag() {
        let base_keep = make_temp_base("rm_keep");
        let state_keep = AppState::for_test(&base_keep).unwrap();
        let models_dir_keep = state_keep.current_models_dir();
        install_dummy_profile(&models_dir_keep, "buffalo_sc");
        state_keep.set_active_model_profile_mem("buffalo_sc");
        let thumb_keep = seed_face_row(&state_keep, "buffalo_sc");

        remove_model_profile(&state_keep, "buffalo_sc", false).unwrap();
        assert!(!profile_dir(&models_dir_keep, "buffalo_sc").exists());
        assert!(thumb_keep.exists(), "clear_face_data=false must keep face_thumbs");
        let face_cnt_keep: i64 = state_keep.db.lock().unwrap().query_row("SELECT COUNT(*) FROM faces", [], |r| r.get(0)).unwrap();
        assert_eq!(face_cnt_keep, 1);

        let base_clear = make_temp_base("rm_clear");
        let state_clear = AppState::for_test(&base_clear).unwrap();
        let models_dir_clear = state_clear.current_models_dir();
        install_dummy_profile(&models_dir_clear, "buffalo_sc");
        state_clear.set_active_model_profile_mem("buffalo_sc");
        let thumb_clear = seed_face_row(&state_clear, "buffalo_sc");

        remove_model_profile(&state_clear, "buffalo_sc", true).unwrap();
        assert!(!profile_dir(&models_dir_clear, "buffalo_sc").exists());
        assert!(!thumb_clear.exists(), "clear_face_data=true must remove face_thumbs");
        let (faces, persons, status): (i64, i64, i64) = {
            let conn = state_clear.db.lock().unwrap();
            (
                conn.query_row("SELECT COUNT(*) FROM faces", [], |r| r.get(0)).unwrap(),
                conn.query_row("SELECT COUNT(*) FROM persons", [], |r| r.get(0)).unwrap(),
                conn.query_row("SELECT face_scan_status FROM media_items LIMIT 1", [], |r| r.get(0)).unwrap(),
            )
        };
        assert_eq!((faces, persons, status), (0, 0, 0));

        let _ = fs::remove_dir_all(&base_keep);
        let _ = fs::remove_dir_all(&base_clear);
    }

    #[test]
    fn switch_model_requires_confirmation_and_clears_incompatible_data() {
        let base = make_temp_base("switch");
        let state = AppState::for_test(&base).unwrap();
        let models_dir = state.current_models_dir();
        install_dummy_profile(&models_dir, "buffalo_l");
        install_dummy_profile(&models_dir, "buffalo_sc");
        state.set_active_model_profile_mem("buffalo_l");
        let thumb = seed_face_row(&state, "buffalo_l");

        // Without confirmation, switch must be refused and keep existing data intact
        let refused = switch_active_model_profile(&state, "buffalo_sc", false);
        assert_eq!(refused.unwrap_err(), "NEED_CONFIRM_CLEAR");
        assert_eq!(state.current_active_model_profile(), "buffalo_l");
        assert!(thumb.exists());

        // With confirmation, atomically clears faces/persons/status/thumbs and updates active profile
        switch_active_model_profile(&state, "buffalo_sc", true).unwrap();
        assert_eq!(state.current_active_model_profile(), "buffalo_sc");
        assert!(!thumb.exists());
        let (faces, persons, status, saved_profile): (i64, i64, i64, String) = {
            let conn = state.db.lock().unwrap();
            (
                conn.query_row("SELECT COUNT(*) FROM faces", [], |r| r.get(0)).unwrap(),
                conn.query_row("SELECT COUNT(*) FROM persons", [], |r| r.get(0)).unwrap(),
                conn.query_row("SELECT face_scan_status FROM media_items LIMIT 1", [], |r| r.get(0)).unwrap(),
                queries::get_setting(&conn, "ai_active_model_profile").unwrap().unwrap(),
            )
        };
        assert_eq!((faces, persons, status), (0, 0, 0));
        assert_eq!(saved_profile, "buffalo_sc");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn verify_installed_model_detects_sha256_tampering() {
        let base = make_temp_base("sha_tamper");
        install_dummy_profile(&base, "buffalo_sc");
        assert!(verify_installed_model(&base, "buffalo_sc").is_ok());

        // Tamper a single byte while keeping exact file size
        let det_path = profile_dir(&base, "buffalo_sc").join("det_500m.onnx");
        let mut data = fs::read(&det_path).unwrap();
        data[0] ^= 0xFF;
        fs::write(&det_path, &data).unwrap();

        let err = verify_installed_model(&base, "buffalo_sc").unwrap_err();
        assert!(err.contains("SHA-256"), "expected SHA-256 error, got: {}", err);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn import_model_rejects_tiny_onnx_and_cleans_partial_files() {
        let base = make_temp_base("import_tiny");
        let state = AppState::for_test(&base).unwrap();
        let good_det = base.join("good_det.onnx");
        let tiny_rec = base.join("tiny_rec.onnx");
        fs::write(&good_det, vec![0xAAu8; 2048]).unwrap();
        fs::write(&tiny_rec, vec![0xBBu8; 64]).unwrap();

        let res = import_model_profile(
            &state,
            "buffalo_sc",
            None,
            Some(&good_det.to_string_lossy()),
            Some(&tiny_rec.to_string_lossy()),
        );
        assert!(res.is_err());

        let dest = profile_dir(&state.current_models_dir(), "buffalo_sc");
        assert!(!dest.join("det_500m.onnx").exists(), "partial det file must be cleaned up");
        assert!(!dest.join("w600k_mbf.onnx").exists(), "partial rec file must be cleaned up");
        assert!(!dest.join("manifest.json").exists());

        let _ = fs::remove_dir_all(&base);
    }
}
