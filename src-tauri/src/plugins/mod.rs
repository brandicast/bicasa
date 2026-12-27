pub mod crop;
pub mod external;

use std::path::{Path, PathBuf};

use image::DynamicImage;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::queries::now_iso;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifestDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub category: String, // "decoder" | "editor" | "search"
    pub description: String,
    pub enabled: bool,
    pub installed: bool,
    pub built_in: bool,
    pub phase_label: Option<String>,
    pub capabilities: Vec<String>,
    pub health_status: String, // "healthy" | "disabled" | "missing" | "planned"
    pub health_detail: Option<String>,
    pub install_hint: Option<String>,
    pub executable_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PluginConfigJson {
    executable_path: Option<String>,
}

/// Unified EditPlugin trait (Master Plan §4.2).
/// Future plugins (tone, filter, watermark, Real-ESRGAN) implement this contract.
pub trait EditPlugin: Send + Sync {
    #[allow(dead_code)]
    fn id(&self) -> &'static str;
    #[allow(dead_code)]
    fn apply(&self, img: DynamicImage, params: &serde_json::Value) -> Result<DynamicImage, String>;
}

fn read_stored_config(conn: &Connection, plugin_id: &str) -> (Option<bool>, PluginConfigJson) {
    let row: Option<(i64, String)> = conn
        .query_row(
            "SELECT enabled, config_json FROM plugin_configs WHERE plugin_id = ?1",
            params![plugin_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();

    match row {
        Some((en, json_str)) => {
            let cfg = serde_json::from_str::<PluginConfigJson>(&json_str).unwrap_or_default();
            (Some(en != 0), cfg)
        }
        None => (None, PluginConfigJson::default()),
    }
}

pub fn get_plugin_executable_path(conn: &Connection, plugin_id: &str) -> Option<String> {
    let (_, cfg) = read_stored_config(conn, plugin_id);
    cfg.executable_path.filter(|s| !s.trim().is_empty())
}

pub fn is_plugin_enabled(conn: &Connection, plugin_id: &str) -> bool {
    let (stored_enabled, cfg) = read_stored_config(conn, plugin_id);
    if let Some(en) = stored_enabled {
        return en;
    }
    // Sensible defaults before the user explicitly toggles the plugin
    match plugin_id {
        "editor-crop" | "search-fts5" | "decoder-raw" => true,
        "decoder-ffmpeg" => external::resolve_ffmpeg(cfg.executable_path.as_deref()).is_some(),
        "decoder-heic" => external::resolve_heic_decoder(cfg.executable_path.as_deref()).is_some(),
        _ => false,
    }
}

pub fn set_plugin_enabled(conn: &Connection, plugin_id: &str, enabled: bool) -> Result<(), String> {
    let (_, cfg) = read_stored_config(conn, plugin_id);
    let cfg_json = serde_json::to_string(&cfg).unwrap_or_else(|_| "{}".to_string());
    conn.execute(
        "INSERT INTO plugin_configs (plugin_id, enabled, config_json, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(plugin_id) DO UPDATE SET
            enabled = excluded.enabled,
            updated_at = excluded.updated_at",
        params![plugin_id, if enabled { 1 } else { 0 }, cfg_json, now_iso()],
    )
    .map_err(|e| format!("Failed to update plugin '{}': {}", plugin_id, e))?;
    Ok(())
}

pub fn set_plugin_executable_path(
    conn: &Connection,
    plugin_id: &str,
    path: Option<String>,
) -> Result<(), String> {
    let cleaned = path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(ref p) = cleaned {
        if !PathBuf::from(p).is_file() {
            return Err(format!("指定的執行檔不存在：{}", p));
        }
    }
    let current_enabled = is_plugin_enabled(conn, plugin_id);
    let cfg = PluginConfigJson {
        executable_path: cleaned,
    };
    let cfg_json = serde_json::to_string(&cfg).unwrap_or_else(|_| "{}".to_string());
    conn.execute(
        "INSERT INTO plugin_configs (plugin_id, enabled, config_json, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(plugin_id) DO UPDATE SET
            config_json = excluded.config_json,
            updated_at = excluded.updated_at",
        params![
            plugin_id,
            if current_enabled { 1 } else { 0 },
            cfg_json,
            now_iso()
        ],
    )
    .map_err(|e| format!("Failed to save executable for '{}': {}", plugin_id, e))?;
    Ok(())
}

pub fn load_plugin_manifests(
    conn: &Connection,
    models_dir: Option<&Path>,
    active_model_profile: &str,
) -> Vec<PluginManifestDto> {
    let mut manifests = Vec::new();

    // 1. HEIC/HEIF Decoder
    {
        let (_, cfg) = read_stored_config(conn, "decoder-heic");
        let resolved = external::resolve_heic_decoder(cfg.executable_path.as_deref());
        let installed = resolved.is_some();
        let enabled = is_plugin_enabled(conn, "decoder-heic") && installed;
        let (health_status, health_detail) = if !installed {
            ("missing".to_string(), Some("未偵測到 heif-convert / magick / ffmpeg".to_string()))
        } else if !enabled {
            ("disabled".to_string(), resolved.as_ref().map(|(k, p)| format!("{} · {}", k, p.display())))
        } else {
            ("healthy".to_string(), resolved.as_ref().map(|(k, p)| format!("已偵測 {}：{}", k, p.display())))
        };
        manifests.push(PluginManifestDto {
            id: "decoder-heic".to_string(),
            name: "HEIC / HEIF 解碼器".to_string(),
            version: "1.2.0".to_string(),
            category: "decoder".to_string(),
            description: "支援 iPhone 與現代相機拍攝的 .heic / .heif 縮圖與檢視轉碼（優先 heif-convert / magick，自動退回 FFmpeg）。".to_string(),
            enabled,
            installed,
            built_in: false,
            phase_label: None,
            capabilities: vec![".heic".into(), ".heif".into()],
            health_status,
            health_detail,
            install_hint: Some("可安裝 libheif / ImageMagick / FFmpeg，或手動指定 .exe 路徑。".to_string()),
            executable_path: cfg.executable_path,
        });
    }

    // 2. RAW Decoder (built-in embedded JPEG extractor + optional dcraw/magick CLI)
    {
        let (_, cfg) = read_stored_config(conn, "decoder-raw");
        let ext_tool = external::resolve_raw_tool(cfg.executable_path.as_deref());
        let enabled = is_plugin_enabled(conn, "decoder-raw");
        let detail = if let Some((kind, ref p)) = ext_tool {
            format!("內建內嵌預覽抽取 + 外部 {}：{}", kind, p.display())
        } else {
            "內建高速內嵌 JPEG 預覽抽取（免裝外部工具）".to_string()
        };
        manifests.push(PluginManifestDto {
            id: "decoder-raw".to_string(),
            name: "RAW 數位底片解碼器".to_string(),
            version: "1.1.0".to_string(),
            category: "decoder".to_string(),
            description: "優先高速抽取 .cr2 / .cr3 / .arw / .nef / .dng / .raf 內嵌 JPEG 預覽，亦可選指定 dcraw / RawTherapee CLI。".to_string(),
            enabled,
            installed: true,
            built_in: true,
            phase_label: None,
            capabilities: vec![".cr2".into(), ".cr3".into(), ".arw".into(), ".nef".into(), ".dng".into(), ".raf".into()],
            health_status: if enabled { "healthy" } else { "disabled" }.to_string(),
            health_detail: Some(detail),
            install_hint: Some("選裝 dcraw / rawtherapee-cli 可作為無內嵌預覽檔的備援。".to_string()),
            executable_path: cfg.executable_path,
        });
    }

    // 3. FFmpeg Video Decoder
    {
        let (_, cfg) = read_stored_config(conn, "decoder-ffmpeg");
        let resolved = external::resolve_ffmpeg(cfg.executable_path.as_deref());
        let installed = resolved.is_some();
        let enabled = is_plugin_enabled(conn, "decoder-ffmpeg") && installed;
        let (health_status, health_detail) = if !installed {
            ("missing".to_string(), Some("未在 PATH 或自訂路徑找到 ffmpeg.exe".to_string()))
        } else if !enabled {
            ("disabled".to_string(), resolved.as_ref().map(|p| format!("已偵測：{}", p.display())))
        } else {
            ("healthy".to_string(), resolved.as_ref().map(|p| format!("已偵測：{}", p.display())))
        };
        manifests.push(PluginManifestDto {
            id: "decoder-ffmpeg".to_string(),
            name: "FFmpeg 影音轉碼外掛".to_string(),
            version: "1.0.0".to_string(),
            category: "decoder".to_string(),
            description: "負責抽取影片代表幀縮圖（MP4/WebM/AVI/3GP/RM/MPEG2/MiniDV 等），並將舊格式即時轉為可拖曳進度的 MP4 快取串流。".to_string(),
            enabled,
            installed,
            built_in: false,
            phase_label: None,
            capabilities: vec![".avi".into(), ".wmv".into(), ".mkv".into(), ".mov".into(), ".3gp".into(), ".rm/.rmvb".into(), ".mpg/.vob".into(), ".dv".into(), ".mts/.m2ts".into(), "影片縮圖".into()],
            health_status,
            health_detail,
            install_hint: Some("安裝 FFmpeg 並加入 PATH，或在下方手動指定 ffmpeg.exe。".to_string()),
            executable_path: cfg.executable_path,
        });
    }

    // 4. Built-in Crop EditPlugin
    {
        let enabled = is_plugin_enabled(conn, "editor-crop");
        manifests.push(PluginManifestDto {
            id: "editor-crop".to_string(),
            name: "Crop 裁切與拉直".to_string(),
            version: "1.0.0".to_string(),
            category: "editor".to_string(),
            description: "第一個標準非破壞性 EditPlugin：自由/固定比例、三分線輔助、角度拉直、90° 旋轉、縮圖/檢視即時套用與全解析實圖匯出。".to_string(),
            enabled,
            installed: true,
            built_in: true,
            phase_label: None,
            capabilities: vec!["非破壞性 Recipe".into(), "比例鎖定".into(), "Straighten".into(), "JPG/PNG/WebP 匯出".into()],
            health_status: if enabled { "healthy" } else { "disabled" }.to_string(),
            health_detail: Some("Rust 原生全解析管線已就緒".to_string()),
            install_hint: None,
            executable_path: None,
        });
    }

    // 5. Planned EditPlugins
    manifests.push(PluginManifestDto {
        id: "editor-tone".to_string(),
        name: "基礎調圖與色彩".to_string(),
        version: "0.1.0-plan".to_string(),
        category: "editor".to_string(),
        description: "曝光、對比、高光陰影、色溫與飽和度滑桿（保留 EditPlugin 擴充位）。".to_string(),
        enabled: false,
        installed: false,
        built_in: false,
        phase_label: Some("Phase 4".to_string()),
        capabilities: vec!["曝光/對比".into(), "色溫/色調".into(), "即時預覽".into()],
        health_status: "planned".to_string(),
        health_detail: None,
        install_hint: None,
        executable_path: None,
    });
    manifests.push(PluginManifestDto {
        id: "editor-esrgan".to_string(),
        name: "AI 影像放大 (Real-ESRGAN)".to_string(),
        version: "0.1.0-plan".to_string(),
        category: "editor".to_string(),
        description: "透過 ONNX Runtime DirectML 對老照片進行 2× / 4× 超解析度重建。".to_string(),
        enabled: false,
        installed: false,
        built_in: false,
        phase_label: Some("Phase 4".to_string()),
        capabilities: vec!["ONNX DirectML".into(), "2× / 4× 放大".into()],
        health_status: "planned".to_string(),
        health_detail: None,
        install_hint: None,
        executable_path: None,
    });

    // 6. Search & AI Providers
    manifests.push(PluginManifestDto {
        id: "search-fts5".to_string(),
        name: "關鍵字全文搜尋 (FTS5)".to_string(),
        version: "1.0.0".to_string(),
        category: "search".to_string(),
        description: "SQLite FTS5 即時搜尋檔名、繁中資料夾路徑、副檔名、拍攝日期與相機機身。".to_string(),
        enabled: true,
        installed: true,
        built_in: true,
        phase_label: None,
        capabilities: vec!["檔名/路徑".into(), "EXIF 相機".into(), "日期搜尋".into()],
        health_status: "healthy".to_string(),
        health_detail: Some("SQLite FTS5 unicode61 已啟用".to_string()),
        install_hint: None,
        executable_path: None,
    });
    let (faces_installed, faces_health_status, faces_health_detail) = match models_dir {
        Some(dir) => {
            let active_ok = !active_model_profile.is_empty()
                && crate::ai::models::verify_installed_model(dir, active_model_profile).is_ok();
            if active_ok {
                (
                    true,
                    "healthy".to_string(),
                    Some(format!("已安裝作用中模型：{}", active_model_profile)),
                )
            } else if let Some(found) = crate::ai::models::first_installed_profile_id(dir) {
                (
                    true,
                    "disabled".to_string(),
                    Some(format!("已偵測模型 {}，請於「設定 → AI 與硬體」設為使用中", found)),
                )
            } else {
                (
                    false,
                    "missing".to_string(),
                    Some("尚未下載人臉辨識模型，請前往「設定 → AI 與硬體」下載或匯入".to_string()),
                )
            }
        }
        None => (
            false,
            "missing".to_string(),
            Some("尚未下載人臉辨識模型".to_string()),
        ),
    };
    let faces_enabled = faces_installed && faces_health_status == "healthy";
    manifests.push(PluginManifestDto {
        id: "search-faces".to_string(),
        name: "Faces-book 人臉搜尋".to_string(),
        version: "0.3.0".to_string(),
        category: "search".to_string(),
        description: "SCRFD + ArcFace ONNX（DirectML 自動降級 CPU），支援背景人臉偵測與 512 維特徵提取（Phase 3B 開放自動分群與多選篩選）。".to_string(),
        enabled: faces_enabled,
        installed: faces_installed,
        built_in: false,
        phase_label: Some("Phase 3A".to_string()),
        capabilities: vec!["SCRFD 偵測".into(), "ArcFace 512D".into(), "DirectML / CPU".into()],
        health_status: faces_health_status,
        health_detail: faces_health_detail,
        install_hint: Some("前往「設定 → AI 與硬體」下載 buffalo_l 或 buffalo_sc 模型。".to_string()),
        executable_path: None,
    });
    manifests.push(PluginManifestDto {
        id: "search-semantic".to_string(),
        name: "語意與 LLM 智慧搜圖".to_string(),
        version: "0.1.0-plan".to_string(),
        category: "search".to_string(),
        description: "預留 CLIP/SigLIP 向量與本機 Ollama / LM Studio 自然語言查詢介面。".to_string(),
        enabled: false,
        installed: false,
        built_in: false,
        phase_label: Some("Phase 4".to_string()),
        capabilities: vec!["CLIP 向量".into(), "sqlite-vec".into(), "Ollama / OpenAI 相容".into()],
        health_status: "planned".to_string(),
        health_detail: None,
        install_hint: None,
        executable_path: None,
    });

    manifests
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema;

    #[test]
    fn plugin_config_persistence_and_validation() {
        let conn = Connection::open_in_memory().unwrap();
        schema::run_migrations(&conn).unwrap();

        // Toggle persistence
        assert!(is_plugin_enabled(&conn, "editor-crop"));
        set_plugin_enabled(&conn, "editor-crop", false).unwrap();
        assert!(!is_plugin_enabled(&conn, "editor-crop"));
        let manifests = load_plugin_manifests(&conn, None, "");
        let crop_m = manifests.iter().find(|p| p.id == "editor-crop").unwrap();
        assert!(!crop_m.enabled);
        assert_eq!(crop_m.health_status, "disabled");

        // Re-enable
        set_plugin_enabled(&conn, "editor-crop", true).unwrap();
        assert!(is_plugin_enabled(&conn, "editor-crop"));
        let manifests = load_plugin_manifests(&conn, None, "");
        let crop_m = manifests.iter().find(|p| p.id == "editor-crop").unwrap();
        assert!(crop_m.enabled);
        assert_eq!(crop_m.health_status, "healthy");

        // Non-existent executable path must fail
        let bad = set_plugin_executable_path(
            &conn,
            "decoder-ffmpeg",
            Some(r"C:\definitely_missing_bicasa_ffmpeg_12345.exe".to_string()),
        );
        assert!(bad.is_err());
    }
}
