use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_LOCALE_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB
pub const MAX_CUSTOM_LOCALE_FILES: usize = 64;
const MAX_META_FIELD_LEN: usize = 128;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocaleMetaDto {
    pub code: String,
    pub name: String,
    pub native_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    pub schema_version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CustomLocalePackDto {
    pub meta: LocaleMetaDto,
    pub strings: BTreeMap<String, String>,
}

#[derive(Debug, Serialize)]
struct LocaleFileOnDisk<'a> {
    #[serde(rename = "_meta")]
    meta: &'a LocaleMetaDto,
    strings: &'a BTreeMap<String, String>,
}

/// Validates a custom locale code against strict safety rules:
/// - Matches `^[A-Za-z0-9_-]{2,16}$`
/// - Rejects reserved / built-in locale identifiers (`auto`, `zh-TW`, `en`, case-insensitive)
pub fn validate_locale_code(code: &str) -> Result<&str, String> {
    if code.trim() != code || code.len() < 2 || code.len() > 16 {
        return Err(
            "ERR_LOCALE_INVALID_CODE: 語言代碼須為 2 至 16 個英數字、底線或連字號".to_string(),
        );
    }
    if !code
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(
            "ERR_LOCALE_INVALID_CODE: 語言代碼僅允許英文字母、數字、底線 (_) 與連字號 (-)"
                .to_string(),
        );
    }
    let norm = code.to_ascii_lowercase().replace('_', "-");
    if matches!(
        norm.as_str(),
        "auto"
            | "zh-tw"
            | "en"
            | "con"
            | "prn"
            | "aux"
            | "nul"
            | "com1"
            | "com2"
            | "com3"
            | "com4"
            | "com5"
            | "com6"
            | "com7"
            | "com8"
            | "com9"
            | "lpt1"
            | "lpt2"
            | "lpt3"
            | "lpt4"
            | "lpt5"
            | "lpt6"
            | "lpt7"
            | "lpt8"
            | "lpt9"
    ) {
        return Err(format!(
            "ERR_LOCALE_RESERVED_CODE: 語言代碼「{}」為內建或系統保留名稱，請使用其他代碼",
            code
        ));
    }
    Ok(code)
}

fn read_required_meta_str(obj: &serde_json::Map<String, Value>, key: &str) -> Result<String, String> {
    let val = obj
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            format!(
                "ERR_LOCALE_INVALID_SCHEMA: 語言包缺少必要欄位 _meta.{}",
                key
            )
        })?;
    if val.chars().count() > MAX_META_FIELD_LEN {
        return Err(format!(
            "ERR_LOCALE_INVALID_SCHEMA: 欄位 _meta.{} 長度超過上限（{} 字元）",
            key, MAX_META_FIELD_LEN
        ));
    }
    Ok(val.to_string())
}

pub fn parse_and_validate_locale_bytes(bytes: &[u8]) -> Result<CustomLocalePackDto, String> {
    if bytes.len() as u64 > MAX_LOCALE_FILE_BYTES {
        return Err(
            "ERR_LOCALE_TOO_LARGE: 語言包檔案超過 2 MB 安全上限".to_string(),
        );
    }

    let root: Value = serde_json::from_slice(bytes)
        .map_err(|e| format!("ERR_LOCALE_INVALID_JSON: JSON 格式錯誤：{}", e))?;
    let root_obj = root
        .as_object()
        .ok_or_else(|| "ERR_LOCALE_INVALID_SCHEMA: 根節點必須為 JSON 物件".to_string())?;

    let meta_obj = root_obj
        .get("_meta")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "ERR_LOCALE_INVALID_SCHEMA: 缺少 _meta 物件".to_string())?;

    let raw_code = meta_obj
        .get("code")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "ERR_LOCALE_INVALID_SCHEMA: 缺少必要欄位 _meta.code".to_string())?;
    let code = validate_locale_code(raw_code)?.to_string();
    let name = read_required_meta_str(meta_obj, "name")?;
    let native_name = read_required_meta_str(meta_obj, "nativeName")?;

    let author = match meta_obj.get("author") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > MAX_META_FIELD_LEN {
                return Err(format!(
                    "ERR_LOCALE_INVALID_SCHEMA: 欄位 _meta.author 長度超過上限（{} 字元）",
                    MAX_META_FIELD_LEN
                ));
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(_) => {
            return Err("ERR_LOCALE_INVALID_SCHEMA: _meta.author 必須為字串".to_string());
        }
    };

    let schema_version = match meta_obj.get("schemaVersion") {
        None | Some(Value::Null) => 1u32,
        Some(Value::Number(n)) => n
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| "ERR_LOCALE_INVALID_SCHEMA: _meta.schemaVersion 必須為正整數".to_string())?,
        Some(_) => {
            return Err("ERR_LOCALE_INVALID_SCHEMA: _meta.schemaVersion 必須為數字".to_string());
        }
    };

    let strings_obj = root_obj
        .get("strings")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "ERR_LOCALE_INVALID_SCHEMA: 缺少 strings 平面鍵值物件".to_string())?;

    let mut strings = BTreeMap::new();
    for (k, v) in strings_obj {
        let Some(s) = v.as_str() else {
            return Err(format!(
                "ERR_LOCALE_INVALID_SCHEMA: strings.{} 必須為純字串（不允許巢狀物件、陣列或其他型別）",
                k
            ));
        };
        strings.insert(k.clone(), s.to_string());
    }

    Ok(CustomLocalePackDto {
        meta: LocaleMetaDto {
            code,
            name,
            native_name,
            author,
            schema_version,
        },
        strings,
    })
}

fn read_limited_file(path: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path)
        .map_err(|e| format!("ERR_LOCALE_NOT_FOUND: 無法讀取語言包檔案：{}", e))?;
    if !meta.is_file() {
        return Err("ERR_LOCALE_INVALID_PATH: 指定路徑不是有效的檔案".to_string());
    }
    if meta.len() > MAX_LOCALE_FILE_BYTES {
        return Err("ERR_LOCALE_TOO_LARGE: 語言包檔案超過 2 MB 安全上限".to_string());
    }

    let file = File::open(path)
        .map_err(|e| format!("ERR_LOCALE_IO: 無法開啟語言包檔案：{}", e))?;
    let mut limited = file.take(MAX_LOCALE_FILE_BYTES + 1);
    let mut buf = Vec::with_capacity(meta.len().min(65536) as usize);
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("ERR_LOCALE_IO: 讀取語言包檔案失敗：{}", e))?;
    if buf.len() as u64 > MAX_LOCALE_FILE_BYTES {
        return Err("ERR_LOCALE_TOO_LARGE: 語言包檔案超過 2 MB 安全上限".to_string());
    }
    Ok(buf)
}

fn write_atomic_bytes(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("ERR_LOCALE_IO: 無法建立目標目錄：{}", e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = dest.with_file_name(format!(".bicasa_locale_{}_{}.tmp", std::process::id(), nanos));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("ERR_LOCALE_IO: 寫入語言包暫存檔失敗：{}", e));
    }

    if let Err(e) = fs::rename(&tmp, dest) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("ERR_LOCALE_IO: 提交語言包檔案失敗：{}", e));
    }
    Ok(())
}

fn collect_direct_json_files(locales_dir: &Path) -> Vec<PathBuf> {
    if !locales_dir.is_dir() {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(locales_dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|entry| {
            let ft = entry.file_type().ok()?;
            if !ft.is_file() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                return None;
            }
            let path = entry.path();
            let is_json = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("json"))
                .unwrap_or(false);
            if is_json {
                Some(path)
            } else {
                None
            }
        })
        .collect();
    files.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    files.truncate(MAX_CUSTOM_LOCALE_FILES);
    files
}

pub fn list_custom_locales_in_dir(locales_dir: &Path) -> Vec<CustomLocalePackDto> {
    let files = collect_direct_json_files(locales_dir);
    let mut seen_codes: HashSet<String> = HashSet::new();
    let mut packs: Vec<CustomLocalePackDto> = Vec::new();

    for path in files {
        let Ok(bytes) = read_limited_file(&path) else {
            continue;
        };
        let Ok(pack) = parse_and_validate_locale_bytes(&bytes) else {
            continue;
        };
        let key = pack.meta.code.to_ascii_lowercase();
        if seen_codes.insert(key) {
            packs.push(pack);
        }
    }

    packs.sort_by(|a, b| a.meta.code.to_ascii_lowercase().cmp(&b.meta.code.to_ascii_lowercase()));
    packs
}

pub fn import_custom_locale_in_dir(
    locales_dir: &Path,
    source_path: &Path,
) -> Result<CustomLocalePackDto, String> {
    let bytes = read_limited_file(source_path)?;
    let pack = parse_and_validate_locale_bytes(&bytes)?;

    let target_path = locales_dir.join(format!("{}.json", pack.meta.code));
    let on_disk = LocaleFileOnDisk {
        meta: &pack.meta,
        strings: &pack.strings,
    };
    let serialized = serde_json::to_string_pretty(&on_disk)
        .map_err(|e| format!("ERR_LOCALE_IO: 序列化語言包失敗：{}", e))?;
    write_atomic_bytes(&target_path, serialized.as_bytes())?;
    Ok(pack)
}

pub fn delete_custom_locale_in_dir(locales_dir: &Path, code: &str) -> Result<(), String> {
    let safe_code = validate_locale_code(code)?;
    let target_path = locales_dir.join(format!("{}.json", safe_code));
    if target_path.is_file() {
        fs::remove_file(&target_path)
            .map_err(|e| format!("ERR_LOCALE_IO: 刪除語言包失敗：{}", e))?;
        return Ok(());
    }

    // Fallback for valid packs manually placed in locales_dir under a different filename
    for path in collect_direct_json_files(locales_dir) {
        let Ok(bytes) = read_limited_file(&path) else {
            continue;
        };
        let Ok(pack) = parse_and_validate_locale_bytes(&bytes) else {
            continue;
        };
        if pack.meta.code.eq_ignore_ascii_case(safe_code) {
            fs::remove_file(&path)
                .map_err(|e| format!("ERR_LOCALE_IO: 刪除語言包失敗：{}", e))?;
            return Ok(());
        }
    }

    Err(format!(
        "ERR_LOCALE_NOT_FOUND: 找不到語言包「{}」",
        safe_code
    ))
}

pub fn export_locale_template_to_path_checked(
    dest_path: &Path,
    content_json: &str,
    library_roots: &[String],
    forbidden_dirs: &[PathBuf],
) -> Result<(), String> {
    if dest_path.as_os_str().is_empty() {
        return Err("ERR_LOCALE_INVALID_PATH: 匯出路徑不能為空".to_string());
    }
    if crate::ai::models::is_network_or_unc_path(dest_path) {
        return Err(
            "ERR_LOCALE_INVALID_PATH: 不支援將語言包範本匯出至網路磁碟機（NAS）或 UNC 路徑"
                .to_string(),
        );
    }
    #[cfg(target_os = "windows")]
    {
        let stripped = crate::media::thumbs::strip_verbatim_prefix(dest_path);
        let s = stripped.to_string_lossy();
        let bytes = s.trim().as_bytes();
        let is_full_local = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/');
        if !is_full_local {
            return Err(
                "ERR_LOCALE_INVALID_PATH: 請選擇包含磁碟代號的完整本機檔案路徑".to_string(),
            );
        }
    }
    if dest_path.is_dir() {
        return Err("ERR_LOCALE_INVALID_PATH: 匯出路徑不可為資料夾".to_string());
    }
    let has_json_ext = dest_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if !has_json_ext {
        return Err("ERR_LOCALE_INVALID_PATH: 匯出路徑必須為 .json 檔案".to_string());
    }

    let dest_norm = crate::media::thumbs::normalize_path_for_compare(dest_path);
    if crate::ai::models::is_network_or_unc_path(&dest_norm) {
        return Err(
            "ERR_LOCALE_INVALID_PATH: 不支援將語言包範本匯出至網路磁碟機（NAS）或 UNC 路徑"
                .to_string(),
        );
    }
    if crate::media::thumbs::is_windows_system_dir(&dest_norm) {
        return Err(
            "ERR_LOCALE_INVALID_PATH: 不允許將語言包範本匯出至 Windows 系統或程式目錄"
                .to_string(),
        );
    }
    for root in library_roots {
        let root_norm = crate::media::thumbs::normalize_path_for_compare(Path::new(root));
        if dest_norm == root_norm || dest_norm.starts_with(&root_norm) {
            return Err(
                "ERR_LOCALE_INVALID_PATH: 不允許將語言包範本匯出至圖庫根目錄內".to_string(),
            );
        }
    }
    for dir in forbidden_dirs {
        let dir_norm = crate::media::thumbs::normalize_path_for_compare(dir);
        if dest_norm == dir_norm || dest_norm.starts_with(&dir_norm) {
            return Err(
                "ERR_LOCALE_INVALID_PATH: 不允許將語言包範本匯出至 Bicasa 內部資料或語系目錄"
                    .to_string(),
            );
        }
    }

    if content_json.len() as u64 > MAX_LOCALE_FILE_BYTES {
        return Err("ERR_LOCALE_TOO_LARGE: 範本內容超過 2 MB 安全上限".to_string());
    }
    let val: Value = serde_json::from_str(content_json)
        .map_err(|e| format!("ERR_LOCALE_INVALID_JSON: 範本 JSON 無效：{}", e))?;
    if !val.is_object() {
        return Err("ERR_LOCALE_INVALID_JSON: 範本 JSON 頂層必須為物件".to_string());
    }
    write_atomic_bytes(dest_path, content_json.as_bytes())
}

#[cfg(test)]
pub fn export_locale_template_to_path(dest_path: &Path, content_json: &str) -> Result<(), String> {
    export_locale_template_to_path_checked(dest_path, content_json, &[], &[])
}

pub fn open_locales_dir_in_explorer(locales_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(locales_dir)
        .map_err(|e| format!("ERR_LOCALE_IO: 無法建立語言包資料夾：{}", e))?;
    crate::storage::open_dir_in_explorer(locales_dir)
        .map_err(|e| format!("ERR_LOCALE_IO: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_i18n_{}_{}_{}",
            tag,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_pack_json(code: &str, name: &str, native: &str, strings_json: &str) -> String {
        format!(
            r#"{{ "_meta": {{ "code": "{code}", "name": "{name}", "nativeName": "{native}", "author": "Tester", "schemaVersion": 1 }}, "strings": {strings_json} }}"#
        )
    }

    #[test]
    fn validates_locale_codes_and_rejects_reserved_or_invalid() {
        for ok_code in ["ja", "ko", "de-DE", "fr_FR", "zh-CN", "es-419", "ab", "a123456789012345"] {
            assert!(validate_locale_code(ok_code).is_ok(), "expected ok: {}", ok_code);
        }

        for bad_code in [
            "",
            "a",
            "a1234567890123456", // 17 chars
            "ja jp",
            "ja/jp",
            "..\\evil",
            "../evil",
            "ja\\jp",
            "中文",
            "ja.json",
            " ja",
            "ja ",
            "auto",
            "AUTO",
            "en",
            "EN",
            "zh-TW",
            "zh-tw",
            "ZH_TW",
        ] {
            assert!(
                validate_locale_code(bad_code).is_err(),
                "expected err for code: {:?}",
                bad_code
            );
        }

        for reserved_code in ["CON", "prn", "AUX", "nul", "COM1", "com9", "LPT1", "LPT9"] {
            let err = validate_locale_code(reserved_code)
                .expect_err(&format!("expected reserved err for code: {:?}", reserved_code));
            assert!(
                err.starts_with("ERR_LOCALE_RESERVED_CODE:"),
                "unexpected error for {:?}: {}",
                reserved_code,
                err
            );
        }
    }

    #[test]
    fn export_locale_template_rejects_invalid_paths_and_non_object_json() {
        let base = temp_dir("export_sec");
        let valid_json = r#"{ "_meta": { "code": "en" }, "strings": {} }"#;

        // Non-.json extensions
        for bad_name in ["out.txt", "bicasa.db", "no_extension"] {
            let err = export_locale_template_to_path(&base.join(bad_name), valid_json)
                .expect_err(&format!("expected err for path: {}", bad_name));
            assert!(
                err.starts_with("ERR_LOCALE_INVALID_PATH:"),
                "unexpected error for {}: {}",
                bad_name,
                err
            );
        }

        // Existing directory (including one ending in .json)
        let dir_as_json = base.join("folder.json");
        fs::create_dir_all(&dir_as_json).unwrap();
        let err = export_locale_template_to_path(&dir_as_json, valid_json)
            .expect_err("expected err when dest is directory");
        assert!(err.starts_with("ERR_LOCALE_INVALID_PATH:"));

        // Valid JSON but non-object top level
        let target_json = base.join("valid.json");
        for bad_json in ["123", "[1, 2]", "null", r#""hello""#] {
            let err = export_locale_template_to_path(&target_json, bad_json)
                .expect_err(&format!("expected err for json: {}", bad_json));
            assert!(
                err.starts_with("ERR_LOCALE_INVALID_JSON:"),
                "unexpected error for {}: {}",
                bad_json,
                err
            );
        }

        // Uppercase .JSON extension with object JSON succeeds
        let upper_json = base.join("TEMPLATE.JSON");
        assert!(export_locale_template_to_path(&upper_json, valid_json).is_ok());
        assert_eq!(fs::read_to_string(&upper_json).unwrap(), valid_json);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn export_locale_template_blocks_unc_system_library_and_internal_dirs() {
        let base = temp_dir("export_guards");
        let lib_dir = base.join("library");
        let default_dir = base.join("app_data");
        let locales_dir = default_dir.join("locales");
        let safe_dir = base.join("out");
        fs::create_dir_all(&lib_dir).unwrap();
        fs::create_dir_all(&locales_dir).unwrap();
        fs::create_dir_all(&safe_dir).unwrap();

        let valid_json = r#"{ "_meta": { "code": "en" }, "strings": {} }"#;
        let roots = vec![lib_dir.to_string_lossy().to_string()];
        let forbidden = vec![default_dir.clone(), locales_dir.clone()];

        for blocked in [
            PathBuf::from(r"\\server\share\en.json"),
            PathBuf::from(r"C:\Windows\en.json"),
            lib_dir.join("en.json"),
            default_dir.join("en.json"),
            locales_dir.join("en.json"),
        ] {
            let err = export_locale_template_to_path_checked(
                &blocked,
                valid_json,
                &roots,
                &forbidden,
            )
            .expect_err(&format!("expected rejection for {}", blocked.display()));
            assert!(
                err.starts_with("ERR_LOCALE_INVALID_PATH:"),
                "unexpected error for {}: {}",
                blocked.display(),
                err
            );
        }

        let ok_target = safe_dir.join("en.json");
        assert!(
            export_locale_template_to_path_checked(&ok_target, valid_json, &roots, &forbidden)
                .is_ok()
        );
        assert!(ok_target.is_file());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rejects_nested_and_invalid_schema_payloads() {
        let nested_obj = make_pack_json("ja", "Japanese", "日本語", r#"{ "a": { "b": "c" } }"#);
        assert!(parse_and_validate_locale_bytes(nested_obj.as_bytes()).is_err());

        let array_val = make_pack_json("ja", "Japanese", "日本語", r#"{ "a": ["x"] }"#);
        assert!(parse_and_validate_locale_bytes(array_val.as_bytes()).is_err());

        let num_val = make_pack_json("ja", "Japanese", "日本語", r#"{ "a": 123 }"#);
        assert!(parse_and_validate_locale_bytes(num_val.as_bytes()).is_err());

        let bool_val = make_pack_json("ja", "Japanese", "日本語", r#"{ "a": true }"#);
        assert!(parse_and_validate_locale_bytes(bool_val.as_bytes()).is_err());

        let null_val = make_pack_json("ja", "Japanese", "日本語", r#"{ "a": null }"#);
        assert!(parse_and_validate_locale_bytes(null_val.as_bytes()).is_err());

        let missing_native = r#"{ "_meta": { "code": "ja", "name": "Japanese" }, "strings": {} }"#;
        assert!(parse_and_validate_locale_bytes(missing_native.as_bytes()).is_err());

        let missing_name = r#"{ "_meta": { "code": "ja", "nativeName": "日本語" }, "strings": {} }"#;
        assert!(parse_and_validate_locale_bytes(missing_name.as_bytes()).is_err());

        let reserved_meta = make_pack_json("zh-TW", "TW", "繁體中文", r#"{ "common.ok": "好" }"#);
        assert!(parse_and_validate_locale_bytes(reserved_meta.as_bytes()).is_err());
    }

    #[test]
    fn rejects_path_traversal_and_oversized_files() {
        let base = temp_dir("sec");
        let locales_dir = base.join("locales");
        let src_dir = base.join("src");
        fs::create_dir_all(&locales_dir).unwrap();
        fs::create_dir_all(&src_dir).unwrap();

        // Path traversal inside _meta.code on import
        let traversal_src = src_dir.join("evil.json");
        fs::write(
            &traversal_src,
            make_pack_json("../bicasa", "Evil", "Evil", r#"{ "k": "v" }"#),
        )
        .unwrap();
        assert!(import_custom_locale_in_dir(&locales_dir, &traversal_src).is_err());

        // Path traversal on delete
        assert!(delete_custom_locale_in_dir(&locales_dir, "../bicasa").is_err());
        assert!(delete_custom_locale_in_dir(&locales_dir, r"C:\Windows\win.ini").is_err());

        // Oversized (> 2 MB) file rejected on import and skipped on list
        let big_src = src_dir.join("big.json");
        let pad = "a".repeat((MAX_LOCALE_FILE_BYTES as usize) + 128);
        fs::write(
            &big_src,
            make_pack_json("ja", "Japanese", "日本語", &format!(r#"{{ "x": "{}" }}"#, pad)),
        )
        .unwrap();
        assert!(import_custom_locale_in_dir(&locales_dir, &big_src).is_err());
        fs::copy(&big_src, locales_dir.join("big.json")).unwrap();

        // Corrupt JSON skipped on list
        fs::write(locales_dir.join("broken.json"), b"{ not valid json").unwrap();

        // Valid pack alongside corrupt & oversized must still load
        let valid_src = src_dir.join("ja.json");
        fs::write(
            &valid_src,
            make_pack_json("ja", "Japanese", "日本語", r#"{ "common.cancel": "キャンセル" }"#),
        )
        .unwrap();
        import_custom_locale_in_dir(&locales_dir, &valid_src).unwrap();

        let listed = list_custom_locales_in_dir(&locales_dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].meta.code, "ja");
        assert_eq!(
            listed[0].strings.get("common.cancel").map(String::as_str),
            Some("キャンセル")
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn import_list_overwrite_delete_and_export_lifecycle() {
        let base = temp_dir("lifecycle");
        let locales_dir = base.join("locales");
        let src_dir = base.join("src");
        fs::create_dir_all(&src_dir).unwrap();

        let src_v1 = src_dir.join("custom.json");
        fs::write(
            &src_v1,
            make_pack_json("ko", "Korean", "한국어", r#"{ "common.cancel": "취소1" }"#),
        )
        .unwrap();
        let imported = import_custom_locale_in_dir(&locales_dir, &src_v1).unwrap();
        assert_eq!(imported.meta.code, "ko");
        assert!(locales_dir.join("ko.json").is_file());

        // Overwrite via re-import
        let src_v2 = src_dir.join("ko_v2.json");
        fs::write(
            &src_v2,
            make_pack_json("ko", "Korean", "한국어", r#"{ "common.cancel": "취소" }"#),
        )
        .unwrap();
        import_custom_locale_in_dir(&locales_dir, &src_v2).unwrap();

        let listed = list_custom_locales_in_dir(&locales_dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(
            listed[0].strings.get("common.cancel").map(String::as_str),
            Some("취소")
        );

        // Export template atomically
        let tpl_path = base.join("out").join("en-template.json");
        let tpl_json = make_pack_json("en", "English", "English", r#"{ "common.cancel": "Cancel" }"#);
        export_locale_template_to_path(&tpl_path, &tpl_json).unwrap();
        assert!(tpl_path.is_file());
        assert_eq!(fs::read_to_string(&tpl_path).unwrap(), tpl_json);

        // Delete
        delete_custom_locale_in_dir(&locales_dir, "ko").unwrap();
        assert!(list_custom_locales_in_dir(&locales_dir).is_empty());
        assert!(!locales_dir.join("ko.json").exists());

        // Deleting non-existent returns error
        assert!(delete_custom_locale_in_dir(&locales_dir, "ko").is_err());

        let _ = fs::remove_dir_all(&base);
    }
}
