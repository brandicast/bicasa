use std::collections::HashMap;
use std::path::Path;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryRootDto {
    pub id: i64,
    pub path: String,
    pub label: String,
    pub enabled: bool,
    pub folder_count: i64,
    pub media_count: i64,
    pub root_folder_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDto {
    pub id: i64,
    pub root_id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub full_path: String,
    pub has_subfolders: bool,
    pub last_scanned_at: Option<String>,
    pub direct_media_count: i64,
    pub subtree_media_count: i64,
    pub unscanned_subtree_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCountDto {
    pub folder_id: i64,
    pub direct_media_count: i64,
    pub subtree_media_count: i64,
    pub unscanned_subtree_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderAncestorDto {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub full_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatsDto {
    pub total_media: i64,
    pub favorite_count: i64,
    pub unscanned_folder_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItemDto {
    pub id: i64,
    pub folder_id: i64,
    pub full_path: String,
    pub filename: String,
    pub ext: String,
    pub media_type: String,
    pub decoder_plugin_id: Option<String>,
    pub size_bytes: i64,
    pub mtime: i64,
    pub width: i64,
    pub height: i64,
    pub duration_ms: Option<i64>,
    pub taken_at: String,
    pub exif_json: Option<String>,
    pub is_favorite: bool,
    pub edit_recipe_json: Option<String>,
    pub face_scan_status: i32,
}

#[derive(Debug, Clone)]
pub struct MediaProtocolRow {
    #[allow(dead_code)]
    pub id: i64,
    pub full_path: String,
    pub ext: String,
    pub media_type: String,
    pub decoder_plugin_id: Option<String>,
    pub size: i64,
    pub mtime: i64,
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to get setting '{}': {}", key, e))
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    let now = now_iso();
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now],
    )
    .map_err(|e| format!("Failed to set setting '{}': {}", key, e))?;
    Ok(())
}

pub fn delete_setting(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])
        .map_err(|e| format!("Failed to delete setting '{}': {}", key, e))?;
    Ok(())
}

pub fn seed_default_root_if_empty(conn: &Connection) -> Result<(), String> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM library_roots", [], |row| row.get(0))
        .map_err(|e| format!("Failed to count library_roots: {}", e))?;

    if count > 0 {
        return Ok(());
    }

    if let Some(pic_dir) = dirs::picture_dir() {
        if pic_dir.is_dir() {
            let _ = insert_library_root(conn, &pic_dir.to_string_lossy());
        }
    }
    Ok(())
}

pub fn normalize_root_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    // Preserve drive root like `D:\` while stripping trailing backslash from normal dirs
    if trimmed.len() == 3 && trimmed.ends_with(":\\") {
        trimmed
    } else {
        trimmed.trim_end_matches('\\').to_string()
    }
}

pub fn insert_library_root(conn: &Connection, raw_path: &str) -> Result<LibraryRootDto, String> {
    let path = normalize_root_path(raw_path);
    if path.is_empty() || !Path::new(&path).is_dir() {
        return Err(format!("資料夾不存在或無法存取：{}", raw_path));
    }

    let label = Path::new(&path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| path.clone());

    let now = now_iso();
    conn.execute(
        "INSERT INTO library_roots (path, label, enabled, created_at)
         VALUES (?1, ?2, 1, ?3)
         ON CONFLICT(path) DO NOTHING",
        params![path, label, now],
    )
    .map_err(|e| format!("Failed to insert library_root: {}", e))?;

    let root_id: i64 = conn
        .query_row(
            "SELECT id FROM library_roots WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to lookup library_root: {}", e))?;

    // Ensure matching top-level folder row exists
    conn.execute(
        "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders, last_scanned_at)
         VALUES (?1, NULL, ?2, ?3, 1, NULL)
         ON CONFLICT(full_path) DO NOTHING",
        params![root_id, label, path],
    )
    .map_err(|e| format!("Failed to insert root folder: {}", e))?;

    let roots = list_library_roots(conn)?;
    roots
        .into_iter()
        .find(|r| r.id == root_id)
        .ok_or_else(|| "Failed to load inserted library root".to_string())
}

pub fn list_library_roots(conn: &Connection) -> Result<Vec<LibraryRootDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT r.id, r.path, r.label, r.enabled,
                    (SELECT COUNT(*) FROM folders f WHERE f.root_id = r.id) AS folder_count,
                    (SELECT COUNT(*) FROM media_items m JOIN folders f ON m.folder_id = f.id WHERE f.root_id = r.id) AS media_count,
                    (SELECT id FROM folders f WHERE f.root_id = r.id AND f.parent_id IS NULL LIMIT 1) AS root_folder_id
             FROM library_roots r
             ORDER BY r.id ASC",
        )
        .map_err(|e| format!("Failed to prepare list_library_roots: {}", e))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(LibraryRootDto {
                id: row.get(0)?,
                path: row.get(1)?,
                label: row.get(2)?,
                enabled: row.get::<_, i64>(3)? != 0,
                folder_count: row.get(4)?,
                media_count: row.get(5)?,
                root_folder_id: row.get(6)?,
            })
        })
        .map_err(|e| format!("Failed to query library_roots: {}", e))?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Row error: {}", e))?);
    }
    Ok(out)
}

pub fn remove_library_root(conn: &Connection, root_id: i64) -> Result<Vec<String>, String> {
    // Collect face thumbnail relative paths before ON DELETE CASCADE removes `faces` rows
    let mut face_stmt = conn
        .prepare(
            "SELECT f.thumb_path
             FROM faces f
             JOIN media_items m ON m.id = f.media_id
             JOIN folders d ON d.id = m.folder_id
             WHERE d.root_id = ?1 AND f.thumb_path IS NOT NULL AND f.thumb_path != ''",
        )
        .map_err(|e| format!("Failed to query face thumbs for root: {}", e))?;
    let orphan_thumbs: Vec<String> = face_stmt
        .query_map(params![root_id], |row| row.get::<_, String>(0))
        .map_err(|e| format!("Failed to iterate face thumbs for root: {}", e))?
        .filter_map(|r| r.ok())
        .collect();
    drop(face_stmt);

    // Delete associated FTS rows first via single gateway
    crate::db::fts_store::delete_fts_for_root(conn, root_id)?;

    conn.execute("DELETE FROM library_roots WHERE id = ?1", params![root_id])
        .map_err(|e| format!("Failed to delete library_root: {}", e))?;
    Ok(orphan_thumbs)
}

pub fn get_all_folder_counts(conn: &Connection) -> Result<Vec<FolderCountDto>, String> {
    let mut folder_stmt = conn
        .prepare("SELECT id, parent_id, last_scanned_at FROM folders")
        .map_err(|e| format!("Failed to prepare folder list for counts: {}", e))?;
    let all_folders: Vec<(i64, Option<i64>, Option<String>)> = folder_stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    let mut count_stmt = conn
        .prepare("SELECT folder_id, COUNT(*) FROM media_items GROUP BY folder_id")
        .map_err(|e| format!("Failed to prepare media counts: {}", e))?;
    let mut direct_map: HashMap<i64, i64> = HashMap::new();
    let count_rows = count_stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in count_rows.flatten() {
        direct_map.insert(row.0, row.1);
    }

    let mut children_map: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut unscanned_self: HashMap<i64, i64> = HashMap::with_capacity(all_folders.len());
    for (id, parent_id, last_scanned_at) in &all_folders {
        unscanned_self.insert(*id, if last_scanned_at.is_none() { 1 } else { 0 });
        if let Some(pid) = parent_id {
            children_map.entry(*pid).or_default().push(*id);
        }
    }

    let mut memo: HashMap<i64, i64> = HashMap::with_capacity(all_folders.len());
    fn calc_subtree(
        id: i64,
        direct: &HashMap<i64, i64>,
        children: &HashMap<i64, Vec<i64>>,
        memo: &mut HashMap<i64, i64>,
    ) -> i64 {
        if let Some(&cached) = memo.get(&id) {
            return cached;
        }
        let mut total = *direct.get(&id).unwrap_or(&0);
        if let Some(kids) = children.get(&id) {
            for &kid in kids {
                total += calc_subtree(kid, direct, children, memo);
            }
        }
        memo.insert(id, total);
        total
    }

    let mut memo_unscanned: HashMap<i64, i64> = HashMap::with_capacity(all_folders.len());
    fn calc_unscanned_subtree(
        id: i64,
        unscanned: &HashMap<i64, i64>,
        children: &HashMap<i64, Vec<i64>>,
        memo: &mut HashMap<i64, i64>,
    ) -> i64 {
        if let Some(&cached) = memo.get(&id) {
            return cached;
        }
        let mut total = *unscanned.get(&id).unwrap_or(&0);
        if let Some(kids) = children.get(&id) {
            for &kid in kids {
                total += calc_unscanned_subtree(kid, unscanned, children, memo);
            }
        }
        memo.insert(id, total);
        total
    }

    let mut out = Vec::with_capacity(all_folders.len());
    for (id, _, _) in &all_folders {
        let direct_media_count = *direct_map.get(id).unwrap_or(&0);
        let subtree_media_count = calc_subtree(*id, &direct_map, &children_map, &mut memo);
        let unscanned_subtree_count =
            calc_unscanned_subtree(*id, &unscanned_self, &children_map, &mut memo_unscanned);
        out.push(FolderCountDto {
            folder_id: *id,
            direct_media_count,
            subtree_media_count,
            unscanned_subtree_count,
        });
    }
    Ok(out)
}

fn attach_subtree_counts(conn: &Connection, mut folders: Vec<FolderDto>) -> Result<Vec<FolderDto>, String> {
    if folders.is_empty() {
        return Ok(folders);
    }
    let counts = get_all_folder_counts(conn)?;
    let map: HashMap<i64, (i64, i64, i64)> = counts
        .into_iter()
        .map(|c| {
            (
                c.folder_id,
                (
                    c.direct_media_count,
                    c.subtree_media_count,
                    c.unscanned_subtree_count,
                ),
            )
        })
        .collect();
    for f in &mut folders {
        if let Some(&(d, s, u)) = map.get(&f.id) {
            f.direct_media_count = d;
            f.subtree_media_count = s;
            f.unscanned_subtree_count = u;
        }
    }
    Ok(folders)
}

pub fn next_unscanned_folder(conn: &Connection) -> Result<Option<(i64, String)>, String> {
    conn.query_row(
        "SELECT id, full_path FROM folders WHERE last_scanned_at IS NULL ORDER BY id ASC LIMIT 1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(|e| format!("Failed to find next unscanned folder: {}", e))
}

pub fn count_unscanned_folders(conn: &Connection) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM folders WHERE last_scanned_at IS NULL",
        [],
        |r| r.get(0),
    )
    .map_err(|e| format!("Failed to count unscanned folders: {}", e))
}

pub fn list_root_folders(conn: &Connection) -> Result<Vec<FolderDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT f.id, f.root_id, f.parent_id, f.name, f.full_path, f.has_subfolders, f.last_scanned_at,
                    (SELECT COUNT(*) FROM media_items m WHERE m.folder_id = f.id) AS direct_count
             FROM folders f
             JOIN library_roots r ON r.id = f.root_id
             WHERE f.parent_id IS NULL AND r.enabled = 1
             ORDER BY f.id ASC",
        )
        .map_err(|e| format!("Failed to prepare list_root_folders: {}", e))?;

    let list = collect_folders(stmt.query_map([], map_folder_row))?;
    attach_subtree_counts(conn, list)
}

pub fn list_child_folder_ids(conn: &Connection, parent_id: i64) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM folders WHERE parent_id = ?1 ORDER BY id ASC")
        .map_err(|e| format!("Failed to prepare list_child_folder_ids: {}", e))?;
    let rows = stmt
        .query_map(params![parent_id], |r| r.get::<_, i64>(0))
        .map_err(|e| format!("Failed to query child folder IDs: {}", e))?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn list_child_folders(conn: &Connection, parent_id: i64) -> Result<Vec<FolderDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT f.id, f.root_id, f.parent_id, f.name, f.full_path, f.has_subfolders, f.last_scanned_at,
                    (SELECT COUNT(*) FROM media_items m WHERE m.folder_id = f.id) AS direct_count
             FROM folders f
             WHERE f.parent_id = ?1
             ORDER BY f.name COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("Failed to prepare list_child_folders: {}", e))?;

    let list = collect_folders(stmt.query_map(params![parent_id], map_folder_row))?;
    attach_subtree_counts(conn, list)
}

fn map_folder_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<FolderDto> {
    let direct = row.get(7)?;
    Ok(FolderDto {
        id: row.get(0)?,
        root_id: row.get(1)?,
        parent_id: row.get(2)?,
        name: row.get(3)?,
        full_path: row.get(4)?,
        has_subfolders: row.get::<_, i64>(5)? != 0,
        last_scanned_at: row.get(6)?,
        direct_media_count: direct,
        subtree_media_count: direct,
        unscanned_subtree_count: 0,
    })
}

fn collect_folders<I>(rows: rusqlite::Result<I>) -> Result<Vec<FolderDto>, String>
where
    I: Iterator<Item = rusqlite::Result<FolderDto>>,
{
    let iter = rows.map_err(|e| format!("Failed to query folders: {}", e))?;
    let mut out = Vec::new();
    for r in iter {
        out.push(r.map_err(|e| format!("Folder row error: {}", e))?);
    }
    Ok(out)
}

pub fn get_folder(conn: &Connection, folder_id: i64) -> Result<Option<FolderDto>, String> {
    conn.query_row(
        "SELECT f.id, f.root_id, f.parent_id, f.name, f.full_path, f.has_subfolders, f.last_scanned_at,
                (SELECT COUNT(*) FROM media_items m WHERE m.folder_id = f.id) AS direct_count
         FROM folders f WHERE f.id = ?1",
        params![folder_id],
        map_folder_row,
    )
    .optional()
    .map_err(|e| format!("Failed to get folder {}: {}", folder_id, e))
}

pub fn get_media_protocol_row(
    conn: &Connection,
    media_id: i64,
) -> Result<Option<MediaProtocolRow>, String> {
    conn.query_row(
        "SELECT id, full_path, ext, media_type, decoder_plugin_id, size, mtime
         FROM media_items WHERE id = ?1",
        params![media_id],
        |row| {
            Ok(MediaProtocolRow {
                id: row.get(0)?,
                full_path: row.get(1)?,
                ext: row.get(2)?,
                media_type: row.get(3)?,
                decoder_plugin_id: row.get(4)?,
                size: row.get(5)?,
                mtime: row.get(6)?,
            })
        },
    )
    .optional()
    .map_err(|e| format!("Failed to fetch media {}: {}", media_id, e))
}

fn order_clause(sort_by: &str) -> &'static str {
    match sort_by {
        "date-asc" => "m.taken_at ASC, m.filename ASC",
        "name-asc" => "m.filename COLLATE NOCASE ASC",
        "size-desc" => "m.size DESC, m.filename ASC",
        _ => "m.taken_at DESC, m.filename ASC",
    }
}

fn map_media_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MediaItemDto> {
    Ok(MediaItemDto {
        id: row.get(0)?,
        folder_id: row.get(1)?,
        full_path: row.get(2)?,
        filename: row.get(3)?,
        ext: row.get(4)?,
        media_type: row.get(5)?,
        decoder_plugin_id: row.get(6)?,
        size_bytes: row.get(7)?,
        mtime: row.get(8)?,
        width: row.get::<_, Option<i64>>(9)?.unwrap_or(1200),
        height: row.get::<_, Option<i64>>(10)?.unwrap_or(900),
        duration_ms: row.get(11)?,
        taken_at: row
            .get::<_, Option<String>>(12)?
            .unwrap_or_else(|| "1970-01-01T00:00:00Z".to_string()),
        exif_json: row.get(13)?,
        is_favorite: row.get::<_, i64>(14)? != 0,
        edit_recipe_json: row.get(15)?,
        face_scan_status: row.get::<_, Option<i64>>(16)?.unwrap_or(0) as i32,
    })
}

pub fn list_media(
    conn: &Connection,
    scope: &str,
    folder_id: Option<i64>,
    include_subfolders: bool,
    sort_by: &str,
    limit: i64,
) -> Result<Vec<MediaItemDto>, String> {
    let order = order_clause(sort_by);
    let select_prefix = "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                                m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                                m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                                r.steps_json, m.face_scan_status
                         FROM media_items m
                         LEFT JOIN edit_recipes r ON r.media_id = m.id";

    match scope {
        "favorites" => {
            let sql = format!(
                "{} WHERE m.is_favorite = 1 ORDER BY {} LIMIT ?1",
                select_prefix, order
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![limit], map_media_row)
                .map_err(|e| e.to_string())?;
            iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        }
        "folder" => {
            let fid = folder_id.ok_or_else(|| "folder_id is required".to_string())?;
            if include_subfolders {
                let sql = format!(
                    "WITH RECURSIVE sub(id) AS (
                        SELECT id FROM folders WHERE id = ?1
                        UNION ALL
                        SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                     )
                     {} WHERE m.folder_id IN (SELECT id FROM sub)
                     ORDER BY {} LIMIT ?2",
                    select_prefix, order
                );
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                let iter = stmt
                    .query_map(params![fid, limit], map_media_row)
                    .map_err(|e| e.to_string())?;
                iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
            } else {
                let sql = format!(
                    "{} WHERE m.folder_id = ?1 ORDER BY {} LIMIT ?2",
                    select_prefix, order
                );
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                let iter = stmt
                    .query_map(params![fid, limit], map_media_row)
                    .map_err(|e| e.to_string())?;
                iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
            }
        }
        _ => {
            let sql = format!("{} ORDER BY {} LIMIT ?1", select_prefix, order);
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![limit], map_media_row)
                .map_err(|e| e.to_string())?;
            iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        }
    }
}

pub fn get_library_stats(conn: &Connection) -> Result<LibraryStatsDto, String> {
    let total_media: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let favorite_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE is_favorite = 1", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let unscanned_folder_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM folders WHERE last_scanned_at IS NULL", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    Ok(LibraryStatsDto {
        total_media,
        favorite_count,
        unscanned_folder_count,
    })
}

pub fn toggle_favorite(conn: &Connection, media_id: i64) -> Result<bool, String> {
    conn.execute(
        "UPDATE media_items SET is_favorite = CASE WHEN is_favorite = 1 THEN 0 ELSE 1 END,
                                updated_at = ?2
         WHERE id = ?1",
        params![media_id, now_iso()],
    )
    .map_err(|e| format!("Failed to toggle favorite: {}", e))?;

    conn.query_row(
        "SELECT is_favorite FROM media_items WHERE id = ?1",
        params![media_id],
        |row| Ok(row.get::<_, i64>(0)? != 0),
    )
    .map_err(|e| format!("Failed to read favorite state: {}", e))
}

/// Sets `is_favorite` for a batch of `media_ids` inside a single `BEGIN IMMEDIATE ... COMMIT` transaction,
/// chunked at `<= 500` parameterized `IN (...)` values. Returns the number of rows actually updated.
pub fn batch_set_media_favorite(
    conn: &Connection,
    media_ids: &[i64],
    is_favorite: bool,
) -> Result<usize, String> {
    if media_ids.is_empty() {
        return Ok(0);
    }
    let fav_val: i64 = if is_favorite { 1 } else { 0 };
    let ts = now_iso();
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin batch favorite transaction: {}", e))?;

    let tx_res = (|| -> Result<usize, String> {
        let mut updated = 0usize;
        for chunk in media_ids.chunks(500) {
            let placeholders = std::iter::repeat("?")
                .take(chunk.len())
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "UPDATE media_items SET is_favorite = ?, updated_at = ? WHERE id IN ({})",
                placeholders
            );
            let mut values: Vec<rusqlite::types::Value> = Vec::with_capacity(chunk.len() + 2);
            values.push(rusqlite::types::Value::Integer(fav_val));
            values.push(rusqlite::types::Value::Text(ts.clone()));
            for &id in chunk {
                values.push(rusqlite::types::Value::Integer(id));
            }
            updated += conn
                .execute(&sql, rusqlite::params_from_iter(values))
                .map_err(|e| format!("Failed to batch update favorite: {}", e))?;
        }
        Ok(updated)
    })();

    match tx_res {
        Ok(n) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("Failed to commit batch favorite transaction: {}", e))?;
            Ok(n)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

pub fn get_edit_recipe_json(conn: &Connection, media_id: i64) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT steps_json FROM edit_recipes WHERE media_id = ?1",
        params![media_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read edit recipe for {}: {}", media_id, e))
}

pub fn save_edit_recipe(conn: &Connection, media_id: i64, steps_json: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO edit_recipes (media_id, steps_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(media_id) DO UPDATE SET steps_json = excluded.steps_json, updated_at = excluded.updated_at",
        params![media_id, steps_json, now_iso()],
    )
    .map_err(|e| format!("Failed to save edit recipe: {}", e))?;
    Ok(())
}

pub fn reset_edit_recipe(conn: &Connection, media_id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM edit_recipes WHERE media_id = ?1", params![media_id])
        .map_err(|e| format!("Failed to reset edit recipe: {}", e))?;
    Ok(())
}

pub fn search_media_fts(
    conn: &Connection,
    raw_query: &str,
    limit: i64,
) -> Result<Vec<MediaItemDto>, String> {
    let cleaned = raw_query.trim();
    if cleaned.is_empty() {
        return list_media(conn, "favorites", None, false, "date-desc", limit);
    }

    let max_items = limit.max(0) as usize;
    let mut merged: Vec<MediaItemDto> = Vec::new();
    let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();

    // Build prefix-safe FTS5 query tokens, then ALWAYS merge LIKE fallback for CJK & EXIF taken_at/exif_json
    let escaped_like = cleaned
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let like_pattern = format!("%{}%", escaped_like);
    let tokens: Vec<String> = cleaned
        .split_whitespace()
        .map(|t| t.replace('"', "").replace('\'', ""))
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t))
        .collect();

    if !tokens.is_empty() {
        let fts_query = tokens.join(" AND ");
        let mut stmt = conn
            .prepare(
                "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                        m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                        m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                        r.steps_json, m.face_scan_status
                 FROM media_fts
                 JOIN media_items m ON m.id = CAST(media_fts.media_id AS INTEGER)
                 LEFT JOIN edit_recipes r ON r.media_id = m.id
                 WHERE media_fts MATCH ?1
                 ORDER BY rank, COALESCE(m.taken_at, '') DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;

        if let Ok(rows) = stmt.query_map(params![fts_query, limit], map_media_row) {
            for item in rows.flatten() {
                if seen.insert(item.id) {
                    merged.push(item);
                    if merged.len() >= max_items {
                        return Ok(merged);
                    }
                }
            }
        };
    }

    // Always supplement with substring LIKE (EXIF taken_at/exif_json & CJK multi-character paths)
    let mut stmt = conn
        .prepare(
            "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                    m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                    m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                    r.steps_json, m.face_scan_status
             FROM media_items m
             LEFT JOIN edit_recipes r ON r.media_id = m.id
             WHERE m.filename LIKE ?1 ESCAPE '\\'
                OR m.full_path LIKE ?1 ESCAPE '\\'
                OR COALESCE(m.taken_at, '') LIKE ?1 ESCAPE '\\'
                OR COALESCE(m.exif_json, '') LIKE ?1 ESCAPE '\\'
             ORDER BY COALESCE(m.taken_at, '') DESC
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;

    let iter = stmt
        .query_map(params![like_pattern, limit], map_media_row)
        .map_err(|e| e.to_string())?;
    for row in iter {
        let item = row.map_err(|e| e.to_string())?;
        if seen.insert(item.id) {
            merged.push(item);
            if merged.len() >= max_items {
                break;
            }
        }
    }
    Ok(merged)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceBboxDto {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFaceDto {
    pub id: i64,
    pub media_id: i64,
    pub person_id: Option<i64>,
    pub person_name: Option<String>,
    pub person_is_unnamed: Option<bool>,
    pub bbox: FaceBboxDto,
    pub confidence: f32,
    pub thumb_path: Option<String>,
    pub model_profile: Option<String>,
    pub is_manual: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonDto {
    pub id: i64,
    pub name: String,
    pub is_unnamed: bool,
    pub is_hidden: bool,
    pub is_favorite: bool,
    pub cover_face_id: Option<i64>,
    pub cover_avatar_url: String,
    pub face_count: i64,
    pub photo_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDto {
    pub id: i64,
    pub name: String,
    pub cover_media_id: Option<i64>,
    pub cover_thumb_url: Option<String>,
    pub item_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonFaceThumbDto {
    pub face_id: i64,
    pub media_id: i64,
    pub confidence: f32,
    pub thumb_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonMediaQueryResult {
    pub items: Vec<MediaItemDto>,
    pub total_count: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceScanCountsDto {
    pub total_images: i64,
    pub scanned_images: i64,
    pub pending_images: i64,
    pub error_images: i64,
    pub total_faces: i64,
}

#[derive(Debug, Clone)]
pub struct FaceScanTarget {
    pub id: i64,
    pub full_path: String,
    pub filename: String,
    pub ext: String,
    pub mtime: i64,
    pub size: i64,
}

pub fn list_media_faces(conn: &Connection, media_id: i64) -> Result<Vec<MediaFaceDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT f.id, f.media_id, f.person_id, p.name, p.is_unnamed, f.bbox_json,
                    f.confidence, f.thumb_path, f.model_profile, f.is_manual
             FROM faces f
             LEFT JOIN persons p ON p.id = f.person_id
             WHERE f.media_id = ?1 AND f.is_ignored = 0
             ORDER BY f.confidence DESC, f.id ASC",
        )
        .map_err(|e| format!("Failed to prepare list_media_faces: {}", e))?;

    let iter = stmt
        .query_map(params![media_id], |row| {
            let bbox_json: String = row.get(5)?;
            let bbox = serde_json::from_str::<FaceBboxDto>(&bbox_json).unwrap_or(FaceBboxDto {
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            });
            Ok(MediaFaceDto {
                id: row.get(0)?,
                media_id: row.get(1)?,
                person_id: row.get(2)?,
                person_name: row.get(3)?,
                person_is_unnamed: row.get::<_, Option<i64>>(4)?.map(|v| v != 0),
                bbox,
                confidence: row.get(6)?,
                thumb_path: row.get(7)?,
                model_profile: row.get(8)?,
                is_manual: row.get::<_, i64>(9)? != 0,
            })
        })
        .map_err(|e| format!("Failed to query list_media_faces: {}", e))?;

    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn map_person_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PersonDto> {
    let id: i64 = row.get(0)?;
    let cover_face_id: Option<i64> = row.get(4)?;
    let cover_avatar_url = cover_face_id
        .map(|fid| format!("bicasa://face/{}", fid))
        .unwrap_or_default();
    Ok(PersonDto {
        id,
        name: row.get(1)?,
        is_unnamed: row.get::<_, i64>(2)? != 0,
        is_hidden: row.get::<_, i64>(3)? != 0,
        is_favorite: row.get::<_, i64>(8)? != 0,
        cover_face_id,
        cover_avatar_url,
        face_count: row.get(5)?,
        photo_count: row.get(6)?,
        created_at: row.get(7)?,
    })
}

pub fn list_persons(conn: &Connection, include_hidden: bool) -> Result<Vec<PersonDto>, String> {
    let hidden_clause = if include_hidden {
        ""
    } else {
        "AND p.is_hidden = 0"
    };
    let sql = format!(
        "SELECT p.id, p.name, p.is_unnamed, p.is_hidden,
                COALESCE(
                    (SELECT f2.id FROM faces f2 WHERE f2.id = p.cover_face_id AND f2.person_id = p.id AND f2.is_ignored = 0 LIMIT 1),
                    (SELECT f3.id FROM faces f3 WHERE f3.person_id = p.id AND f3.is_ignored = 0 ORDER BY f3.confidence DESC, f3.id ASC LIMIT 1)
                ) AS effective_cover_id,
                COUNT(f.id) AS face_count,
                COUNT(DISTINCT f.media_id) AS photo_count,
                p.created_at,
                p.is_favorite
         FROM persons p
         JOIN faces f ON f.person_id = p.id AND f.is_ignored = 0
         WHERE 1 = 1 {}
         GROUP BY p.id
         HAVING COUNT(f.id) > 0
         ORDER BY p.is_unnamed ASC, photo_count DESC, p.id ASC",
        hidden_clause
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to prepare list_persons: {}", e))?;
    let iter = stmt
        .query_map([], map_person_row)
        .map_err(|e| format!("Failed to query list_persons: {}", e))?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn get_person_by_id(conn: &Connection, person_id: i64) -> Result<Option<PersonDto>, String> {
    conn.query_row(
        "SELECT p.id, p.name, p.is_unnamed, p.is_hidden,
                COALESCE(
                    (SELECT f2.id FROM faces f2 WHERE f2.id = p.cover_face_id AND f2.person_id = p.id AND f2.is_ignored = 0 LIMIT 1),
                    (SELECT f3.id FROM faces f3 WHERE f3.person_id = p.id AND f3.is_ignored = 0 ORDER BY f3.confidence DESC, f3.id ASC LIMIT 1)
                ) AS effective_cover_id,
                (SELECT COUNT(*) FROM faces f WHERE f.person_id = p.id AND f.is_ignored = 0) AS face_count,
                (SELECT COUNT(DISTINCT f.media_id) FROM faces f WHERE f.person_id = p.id AND f.is_ignored = 0) AS photo_count,
                p.created_at,
                p.is_favorite
         FROM persons p
         WHERE p.id = ?1",
        params![person_id],
        map_person_row,
    )
    .optional()
    .map_err(|e| format!("Failed to load person {}: {}", person_id, e))
}

pub fn search_persons(conn: &Connection, query: &str, limit: u32) -> Result<Vec<PersonDto>, String> {
    let trimmed = query.trim();
    let lim = limit.clamp(1, 100) as i64;
    if trimmed.is_empty() {
        let mut stmt = conn
            .prepare(
                "SELECT p.id, p.name, p.is_unnamed, p.is_hidden,
                        COALESCE(
                            (SELECT f2.id FROM faces f2 WHERE f2.id = p.cover_face_id AND f2.person_id = p.id AND f2.is_ignored = 0 LIMIT 1),
                            (SELECT f3.id FROM faces f3 WHERE f3.person_id = p.id AND f3.is_ignored = 0 ORDER BY f3.confidence DESC, f3.id ASC LIMIT 1)
                        ) AS effective_cover_id,
                        COUNT(f.id) AS face_count,
                        COUNT(DISTINCT f.media_id) AS photo_count,
                        p.created_at,
                        p.is_favorite
                 FROM persons p
                 JOIN faces f ON f.person_id = p.id AND f.is_ignored = 0
                 WHERE p.is_hidden = 0
                 GROUP BY p.id
                 HAVING COUNT(f.id) > 0
                 ORDER BY p.is_unnamed ASC, photo_count DESC, p.id ASC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map(params![lim], map_person_row)
            .map_err(|e| e.to_string())?;
        return iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string());
    }

    let escaped = trimmed
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{}%", escaped);
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.name, p.is_unnamed, p.is_hidden,
                    COALESCE(
                        (SELECT f2.id FROM faces f2 WHERE f2.id = p.cover_face_id AND f2.person_id = p.id AND f2.is_ignored = 0 LIMIT 1),
                        (SELECT f3.id FROM faces f3 WHERE f3.person_id = p.id AND f3.is_ignored = 0 ORDER BY f3.confidence DESC, f3.id ASC LIMIT 1)
                    ) AS effective_cover_id,
                    COUNT(f.id) AS face_count,
                    COUNT(DISTINCT f.media_id) AS photo_count,
                    p.created_at,
                    p.is_favorite
             FROM persons p
             JOIN faces f ON f.person_id = p.id AND f.is_ignored = 0
             WHERE p.is_hidden = 0 AND p.name LIKE ?1 ESCAPE '\\'
             GROUP BY p.id
             HAVING COUNT(f.id) > 0
             ORDER BY p.is_unnamed ASC, photo_count DESC, p.id ASC
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let iter = stmt
        .query_map(params![pattern, lim], map_person_row)
        .map_err(|e| e.to_string())?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn list_person_faces(
    conn: &Connection,
    person_id: i64,
    limit: u32,
) -> Result<Vec<PersonFaceThumbDto>, String> {
    let lim = limit.clamp(1, 200) as i64;
    let mut stmt = conn
        .prepare(
            "SELECT id, media_id, confidence, thumb_path
             FROM faces
             WHERE person_id = ?1 AND is_ignored = 0
             ORDER BY confidence DESC, id ASC
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let iter = stmt
        .query_map(params![person_id, lim], |row| {
            Ok(PersonFaceThumbDto {
                face_id: row.get(0)?,
                media_id: row.get(1)?,
                confidence: row.get(2)?,
                thumb_path: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn rename_person(conn: &Connection, person_id: i64, name: &str) -> Result<PersonDto, String> {
    let trimmed = name.trim();
    let (next_name, is_unnamed) = if trimmed.is_empty() {
        (format!("未命名人物 #{}", person_id), 1i64)
    } else {
        (trimmed.to_string(), 0i64)
    };
    let changed = conn
        .execute(
            "UPDATE persons SET name = ?2, is_unnamed = ?3 WHERE id = ?1",
            params![person_id, next_name, is_unnamed],
        )
        .map_err(|e| format!("更新人物名稱失敗：{}", e))?;
    if changed == 0 {
        return Err("找不到指定的人物".to_string());
    }
    get_person_by_id(conn, person_id)?.ok_or_else(|| "找不到指定的人物".to_string())
}

pub fn merge_persons(
    conn: &Connection,
    source_id: i64,
    target_id: i64,
) -> Result<PersonDto, String> {
    if source_id == target_id {
        return Err("無法將同一位人物合併給自己".to_string());
    }
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始合併人物交易失敗：{}", e))?;

    let tx_res = (|| -> Result<(), String> {
        let src_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM persons WHERE id = ?1)",
                params![source_id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| e.to_string())?
            != 0;
        let dst_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM persons WHERE id = ?1)",
                params![target_id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| e.to_string())?
            != 0;
        if !src_exists || !dst_exists {
            return Err("來源或目標人物不存在".to_string());
        }

        // Move non-ignored faces and mark as manual so reclustering keeps the user's merge
        conn.execute(
            "UPDATE faces SET person_id = ?2, is_manual = 1 WHERE person_id = ?1 AND is_ignored = 0",
            params![source_id, target_id],
        )
        .map_err(|e| format!("轉移人臉失敗：{}", e))?;
        // Ensure any ignored faces referencing source are detached before deleting source
        conn.execute(
            "UPDATE faces SET person_id = NULL WHERE person_id = ?1 AND is_ignored = 1",
            params![source_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM persons WHERE id = ?1", params![source_id])
            .map_err(|e| format!("刪除來源人物失敗：{}", e))?;
        crate::ai::cluster::refresh_person_centroid_and_cover(conn, target_id)?;
        Ok(())
    })();

    match tx_res {
        Ok(()) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交合併人物交易失敗：{}", e))?;
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            return Err(e);
        }
    }

    get_person_by_id(conn, target_id)?.ok_or_else(|| "找不到合併後的目標人物".to_string())
}

pub fn toggle_hide_person(
    conn: &Connection,
    person_id: i64,
    is_hidden: bool,
) -> Result<(), String> {
    let changed = conn
        .execute(
            "UPDATE persons SET is_hidden = ?2 WHERE id = ?1",
            params![person_id, if is_hidden { 1 } else { 0 }],
        )
        .map_err(|e| format!("更新人物隱藏狀態失敗：{}", e))?;
    if changed == 0 {
        return Err("找不到指定的人物".to_string());
    }
    Ok(())
}

pub fn set_person_cover_face(
    conn: &Connection,
    person_id: i64,
    face_id: i64,
) -> Result<(), String> {
    let valid: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM faces WHERE id = ?1 AND person_id = ?2 AND is_ignored = 0",
            params![face_id, person_id],
            |r| r.get(0),
        )
        .map_err(|e| format!("驗證封面人臉失敗：{}", e))?;
    if valid == 0 {
        return Err("所選頭像不屬於此人物或已被忽略".to_string());
    }
    conn.execute(
        "UPDATE persons SET cover_face_id = ?2 WHERE id = ?1",
        params![person_id, face_id],
    )
    .map_err(|e| format!("更新人物封面失敗：{}", e))?;
    Ok(())
}

pub fn assign_face_to_person(
    conn: &Connection,
    face_id: i64,
    target_person_id: Option<i64>,
    new_name: Option<&str>,
) -> Result<i64, String> {
    let cleaned_name = new_name.map(str::trim).filter(|s| !s.is_empty());
    if target_person_id.is_none() && cleaned_name.is_none() {
        return Err("請選擇既有人物或輸入新人物名稱".to_string());
    }

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始指派人臉交易失敗：{}", e))?;

    let tx_res = (|| -> Result<i64, String> {
        let face_row: Option<(Option<i64>, Option<Vec<u8>>)> = conn
            .query_row(
                "SELECT person_id, embedding FROM faces WHERE id = ?1",
                params![face_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((old_person_id, emb_blob)) = face_row else {
            return Err("找不到指定的人臉".to_string());
        };

        let resolved_pid = if let Some(tid) = target_person_id {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM persons WHERE id = ?1",
                    params![tid],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if exists == 0 {
                return Err("目標人物不存在".to_string());
            }
            tid
        } else {
            let name = cleaned_name.unwrap();
            let now = now_iso();
            conn.execute(
                "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
                 VALUES (?1, ?2, 0, ?3, 0, ?4)",
                params![name, face_id, now, emb_blob],
            )
            .map_err(|e| format!("建立新人物失敗：{}", e))?;
            conn.last_insert_rowid()
        };

        conn.execute(
            "UPDATE faces SET person_id = ?2, is_manual = 1, is_ignored = 0 WHERE id = ?1",
            params![face_id, resolved_pid],
        )
        .map_err(|e| format!("更新人臉歸屬失敗：{}", e))?;

        crate::ai::cluster::refresh_person_centroid_and_cover(conn, resolved_pid)?;
        if let Some(old_pid) = old_person_id {
            if old_pid != resolved_pid {
                crate::ai::cluster::refresh_person_centroid_and_cover(conn, old_pid)?;
                crate::ai::cluster::cleanup_person_if_empty_unnamed(conn, old_pid)?;
            }
        }
        Ok(resolved_pid)
    })();

    match tx_res {
        Ok(pid) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交指派人臉交易失敗：{}", e))?;
            Ok(pid)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

pub fn unassign_face(conn: &Connection, face_id: i64) -> Result<i64, String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始拆出人臉交易失敗：{}", e))?;

    let tx_res = (|| -> Result<i64, String> {
        let face_row: Option<(Option<i64>, Option<Vec<u8>>)> = conn
            .query_row(
                "SELECT person_id, embedding FROM faces WHERE id = ?1",
                params![face_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((old_person_id, emb_blob)) = face_row else {
            return Err("找不到指定的人臉".to_string());
        };

        let now = now_iso();
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('未命名人物', ?1, 0, ?2, 1, ?3)",
            params![face_id, now, emb_blob],
        )
        .map_err(|e| format!("建立獨立未命名人物失敗：{}", e))?;
        let new_pid = conn.last_insert_rowid();
        conn.execute(
            "UPDATE persons SET name = ?2 WHERE id = ?1",
            params![new_pid, format!("未命名人物 #{}", new_pid)],
        )
        .map_err(|e| e.to_string())?;

        conn.execute(
            "UPDATE faces SET person_id = ?2, is_manual = 1, is_ignored = 0 WHERE id = ?1",
            params![face_id, new_pid],
        )
        .map_err(|e| format!("更新拆出人臉失敗：{}", e))?;

        if let Some(old_pid) = old_person_id {
            crate::ai::cluster::refresh_person_centroid_and_cover(conn, old_pid)?;
            crate::ai::cluster::cleanup_person_if_empty_unnamed(conn, old_pid)?;
        }
        Ok(new_pid)
    })();

    match tx_res {
        Ok(pid) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交拆出人臉交易失敗：{}", e))?;
            Ok(pid)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

pub fn ignore_face(conn: &Connection, face_id: i64, ignored: bool) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始忽略人臉交易失敗：{}", e))?;

    let tx_res = (|| -> Result<(), String> {
        let old_person_id: Option<Option<i64>> = conn
            .query_row(
                "SELECT person_id FROM faces WHERE id = ?1",
                params![face_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(old_pid_opt) = old_person_id else {
            return Err("找不到指定的人臉".to_string());
        };

        if ignored {
            conn.execute(
                "UPDATE faces SET is_ignored = 1, person_id = NULL, is_manual = 1 WHERE id = ?1",
                params![face_id],
            )
            .map_err(|e| format!("標記忽略人臉失敗：{}", e))?;
            if let Some(old_pid) = old_pid_opt {
                crate::ai::cluster::refresh_person_centroid_and_cover(conn, old_pid)?;
                crate::ai::cluster::cleanup_person_if_empty_unnamed(conn, old_pid)?;
            }
        } else {
            conn.execute(
                "UPDATE faces SET is_ignored = 0, is_manual = 0 WHERE id = ?1",
                params![face_id],
            )
            .map_err(|e| format!("還原忽略人臉失敗：{}", e))?;
        }
        Ok(())
    })();

    match tx_res {
        Ok(()) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交忽略人臉交易失敗：{}", e))?;
            Ok(())
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

fn dedup_person_ids(ids: &[i64]) -> Vec<i64> {
    let mut out = Vec::with_capacity(ids.len());
    for &id in ids {
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

pub fn count_media_by_persons(
    conn: &Connection,
    person_ids: &[i64],
    mode: &str,
) -> Result<u64, String> {
    let uniq = dedup_person_ids(person_ids);
    if uniq.is_empty() {
        return Ok(0);
    }
    let placeholders = std::iter::repeat("?")
        .take(uniq.len())
        .collect::<Vec<_>>()
        .join(", ");
    let is_and = mode.trim().eq_ignore_ascii_case("and");
    let sql = if is_and {
        format!(
            "SELECT COUNT(*) FROM (
                SELECT f.media_id
                FROM faces f
                WHERE f.is_ignored = 0 AND f.person_id IN ({})
                GROUP BY f.media_id
                HAVING COUNT(DISTINCT f.person_id) = ?
             )",
            placeholders
        )
    } else {
        format!(
            "SELECT COUNT(DISTINCT f.media_id)
             FROM faces f
             WHERE f.is_ignored = 0 AND f.person_id IN ({})",
            placeholders
        )
    };

    let mut params_vec: Vec<rusqlite::types::Value> = uniq
        .iter()
        .map(|&id| rusqlite::types::Value::Integer(id))
        .collect();
    if is_and {
        params_vec.push(rusqlite::types::Value::Integer(uniq.len() as i64));
    }

    let cnt: i64 = conn
        .query_row(&sql, rusqlite::params_from_iter(params_vec), |r| r.get(0))
        .map_err(|e| format!("統計人物篩選張數失敗：{}", e))?;
    Ok(cnt.max(0) as u64)
}

pub fn query_media_by_persons(
    conn: &Connection,
    person_ids: &[i64],
    mode: &str,
    sort_by: &str,
    limit: u32,
    offset: u32,
) -> Result<PersonMediaQueryResult, String> {
    let uniq = dedup_person_ids(person_ids);
    if uniq.is_empty() {
        return Ok(PersonMediaQueryResult {
            items: Vec::new(),
            total_count: 0,
        });
    }

    let total_count = count_media_by_persons(conn, &uniq, mode)?;
    if total_count == 0 {
        return Ok(PersonMediaQueryResult {
            items: Vec::new(),
            total_count: 0,
        });
    }

    let placeholders = std::iter::repeat("?")
        .take(uniq.len())
        .collect::<Vec<_>>()
        .join(", ");
    let is_and = mode.trim().eq_ignore_ascii_case("and");
    let order = order_clause(sort_by);
    let sub_query = if is_and {
        format!(
            "SELECT f.media_id
             FROM faces f
             WHERE f.is_ignored = 0 AND f.person_id IN ({})
             GROUP BY f.media_id
             HAVING COUNT(DISTINCT f.person_id) = ?",
            placeholders
        )
    } else {
        format!(
            "SELECT DISTINCT f.media_id
             FROM faces f
             WHERE f.is_ignored = 0 AND f.person_id IN ({})",
            placeholders
        )
    };

    let sql = format!(
        "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                r.steps_json, m.face_scan_status
         FROM media_items m
         LEFT JOIN edit_recipes r ON r.media_id = m.id
         WHERE m.id IN ({})
         ORDER BY {}
         LIMIT ? OFFSET ?",
        sub_query, order
    );

    let mut params_vec: Vec<rusqlite::types::Value> = uniq
        .iter()
        .map(|&id| rusqlite::types::Value::Integer(id))
        .collect();
    if is_and {
        params_vec.push(rusqlite::types::Value::Integer(uniq.len() as i64));
    }
    params_vec.push(rusqlite::types::Value::Integer(limit.clamp(1, 20000) as i64));
    params_vec.push(rusqlite::types::Value::Integer(offset as i64));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let iter = stmt
        .query_map(rusqlite::params_from_iter(params_vec), map_media_row)
        .map_err(|e| e.to_string())?;
    let items = iter
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(PersonMediaQueryResult { items, total_count })
}

pub fn get_face_scan_counts(conn: &Connection) -> Result<FaceScanCountsDto, String> {
    let (total_images, scanned_images, pending_images, error_images): (i64, i64, i64, i64) = conn
        .query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN face_scan_status IN (1, 2) THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN face_scan_status = 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN face_scan_status = 3 THEN 1 ELSE 0 END), 0)
             FROM media_items
             WHERE media_type = 'image'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| format!("Failed to count face scan statuses: {}", e))?;

    let total_faces: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM faces WHERE is_ignored = 0",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("Failed to count faces: {}", e))?;

    Ok(FaceScanCountsDto {
        total_images,
        scanned_images,
        pending_images,
        error_images,
        total_faces,
    })
}

/// Returns `(already_scanned, overall_total)` for images in the requested face-scan scope.
/// `already_scanned` counts statuses IN (1, 2, 3), aligned with `list_pending_face_scan_items`.
pub fn get_face_scan_scope_counts(
    conn: &Connection,
    scope: &str,
    folder_id: Option<i64>,
) -> Result<(usize, usize), String> {
    let (already_scanned, overall_total): (i64, i64) = if scope == "folder" {
        let fid = folder_id.ok_or_else(|| "folder_id is required for folder face scan".to_string())?;
        conn.query_row(
            "WITH RECURSIVE sub(id) AS (
                SELECT id FROM folders WHERE id = ?1
                UNION ALL
                SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
             )
             SELECT
                COALESCE(SUM(CASE WHEN m.face_scan_status IN (1, 2, 3) THEN 1 ELSE 0 END), 0),
                COUNT(*)
             FROM media_items m
             WHERE m.media_type = 'image'
               AND m.folder_id IN (SELECT id FROM sub)",
            params![fid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| format!("Failed to count folder face scan scope: {}", e))?
    } else {
        conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN face_scan_status IN (1, 2, 3) THEN 1 ELSE 0 END), 0),
                COUNT(*)
             FROM media_items
             WHERE media_type = 'image'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| format!("Failed to count all face scan scope: {}", e))?
    };

    Ok((already_scanned.max(0) as usize, overall_total.max(0) as usize))
}

pub fn list_pending_face_scan_items(
    conn: &Connection,
    scope: &str,
    folder_id: Option<i64>,
) -> Result<Vec<FaceScanTarget>, String> {
    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<FaceScanTarget> {
        Ok(FaceScanTarget {
            id: row.get(0)?,
            full_path: row.get(1)?,
            filename: row.get(2)?,
            ext: row.get(3)?,
            mtime: row.get(4)?,
            size: row.get(5)?,
        })
    };

    if scope == "folder" {
        let fid = folder_id.ok_or_else(|| "folder_id is required for folder face scan".to_string())?;
        let mut stmt = conn
            .prepare(
                "WITH RECURSIVE sub(id) AS (
                    SELECT id FROM folders WHERE id = ?1
                    UNION ALL
                    SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                 )
                 SELECT m.id, m.full_path, m.filename, m.ext, m.mtime, m.size
                 FROM media_items m
                 WHERE m.media_type = 'image'
                   AND m.face_scan_status = 0
                   AND m.folder_id IN (SELECT id FROM sub)
                 ORDER BY m.id ASC",
            )
            .map_err(|e| format!("Failed to prepare folder face scan queue: {}", e))?;
        let iter = stmt
            .query_map(params![fid], map_row)
            .map_err(|e| format!("Failed to query folder face scan queue: {}", e))?;
        return iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string());
    }

    let mut stmt = conn
        .prepare(
            "SELECT id, full_path, filename, ext, mtime, size
             FROM media_items
             WHERE media_type = 'image' AND face_scan_status = 0
             ORDER BY id ASC",
        )
        .map_err(|e| format!("Failed to prepare all face scan queue: {}", e))?;
    let iter = stmt
        .query_map([], map_row)
        .map_err(|e| format!("Failed to query all face scan queue: {}", e))?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn has_faces_from_other_model(conn: &Connection, target_profile: &str) -> Result<bool, String> {
    let exists: i64 = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM faces WHERE COALESCE(model_profile, '') != ?1)",
            params![target_profile],
            |r| r.get(0),
        )
        .map_err(|e| format!("Failed to check existing face model profile: {}", e))?;
    Ok(exists != 0)
}

/// Atomically clears all faces, persons, and resets `media_items.face_scan_status = 0`.
/// Optionally updates `ai_active_model_profile` in the same transaction when switching models.
pub fn clear_all_face_data_tx(
    conn: &Connection,
    new_active_model_profile: Option<&str>,
) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin clear face data transaction: {}", e))?;
    let res = (|| -> Result<(), rusqlite::Error> {
        conn.execute("DELETE FROM faces", [])?;
        conn.execute("DELETE FROM persons", [])?;
        conn.execute("UPDATE media_items SET face_scan_status = 0", [])?;
        if let Some(profile) = new_active_model_profile {
            let now = now_iso();
            conn.execute(
                "INSERT INTO app_settings (key, value, updated_at) VALUES ('ai_active_model_profile', ?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![profile, now],
            )?;
        }
        Ok(())
    })();
    match res {
        Ok(()) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("Failed to commit clear face data transaction: {}", e))?;
            Ok(())
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(format!("Failed to clear face data: {}", e))
        }
    }
}

pub fn reset_error_face_scans(conn: &Connection) -> Result<u64, String> {
    let changed = conn
        .execute(
            "UPDATE media_items SET face_scan_status = 0 WHERE face_scan_status = 3",
            [],
        )
        .map_err(|e| format!("Failed to reset error face scans: {}", e))?;
    Ok(changed as u64)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryRootStatusDto {
    pub root_id: i64,
    pub root_folder_id: Option<i64>,
    pub path: String,
    pub status: String, // "online" | "missing" | "timeout"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelocateRootResultDto {
    pub root_id: i64,
    pub old_path: String,
    pub new_path: String,
    pub updated_folders: u64,
    pub updated_media: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelocateFolderResultDto {
    pub folder_id: i64,
    pub root_id: i64,
    pub old_path: String,
    pub new_path: String,
    pub updated_folders: u64,
    pub updated_media: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRemovePersonMediaResultDto {
    pub removed_faces: u64,
    pub affected_media: u64,
    pub person_deleted: bool,
    pub new_person_id: Option<i64>,
}

/// Remaps `target` from `old_root` prefix to `new_root` prefix with Windows case-insensitive
/// boundary-safe matching and UTF-8 `char_indices` slicing (never splits multi-byte chars or
/// matches sibling prefixes like `D:\Photos` against `D:\Photos2\a.jpg`).
pub fn remap_path_prefix(old_root: &str, new_root: &str, target: &str) -> Option<String> {
    let old_norm = normalize_root_path(old_root);
    let new_norm = normalize_root_path(new_root);
    let target_norm = normalize_root_path(target);
    if old_norm.is_empty() || new_norm.is_empty() || target_norm.is_empty() {
        return None;
    }

    let mut target_iter = target_norm.char_indices().peekable();
    for oc in old_norm.chars() {
        let Some((_, tc)) = target_iter.next() else {
            return None;
        };
        if !oc.to_lowercase().eq(tc.to_lowercase()) {
            return None;
        }
    }

    let next_byte = target_iter
        .peek()
        .map(|&(i, _)| i)
        .unwrap_or(target_norm.len());
    let rest = &target_norm[next_byte..];
    if rest.is_empty() {
        return Some(new_norm);
    }

    let rel = if old_norm.ends_with('\\') {
        rest.trim_start_matches('\\')
    } else if rest.starts_with('\\') {
        rest.trim_start_matches('\\')
    } else {
        return None;
    };

    if rel.is_empty() {
        Some(new_norm)
    } else if new_norm.ends_with('\\') {
        Some(format!("{}{}", new_norm, rel))
    } else {
        Some(format!("{}\\{}", new_norm, rel))
    }
}

/// Atomically rewrites a library root's path, label, descendant `folders.full_path`,
/// `media_items.full_path`, and `media_fts.folder_path` inside `BEGIN IMMEDIATE ... COMMIT`.
/// Uses a two-phase sentinel prefix update to avoid transient `UNIQUE` collisions when
/// old and new paths overlap. Never alters `media_items.id`, `is_favorite`, `edit_recipes`,
/// `faces`, `persons`, or `face_scan_status`.
pub fn relocate_library_root_tx(
    conn: &Connection,
    root_id: i64,
    new_path_raw: &str,
) -> Result<RelocateRootResultDto, String> {
    let new_norm = normalize_root_path(new_path_raw);
    if new_norm.is_empty() {
        return Err("ERR_RELOCATE_NOT_DIR: 所選資料夾路徑無效".to_string());
    }

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("無法開始重新定位圖庫交易：{}", e))?;

    let tx_res = (|| -> Result<RelocateRootResultDto, String> {
        let old_path: Option<String> = conn
            .query_row(
                "SELECT path FROM library_roots WHERE id = ?1",
                params![root_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("查詢圖庫根目錄失敗：{}", e))?;

        let Some(old_path) = old_path else {
            return Err("ERR_RELOCATE_NOT_FOUND: 找不到指定的圖庫根目錄".to_string());
        };

        if old_path == new_norm {
            return Ok(RelocateRootResultDto {
                root_id,
                old_path,
                new_path: new_norm,
                updated_folders: 0,
                updated_media: 0,
            });
        }

        let new_label = Path::new(&new_norm)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| new_norm.clone());

        conn.execute(
            "UPDATE library_roots SET path = ?2, label = ?3 WHERE id = ?1",
            params![root_id, new_norm, new_label],
        )
        .map_err(|e| format!("更新圖庫根目錄路徑失敗：{}", e))?;

        conn.execute(
            "UPDATE folders SET name = ?2 WHERE root_id = ?1 AND parent_id IS NULL",
            params![root_id, new_label],
        )
        .map_err(|e| format!("更新根資料夾名稱失敗：{}", e))?;

        // 1. Collect & remap folders under this root
        let folder_rows: Vec<(i64, String)> = {
            let mut stmt = conn
                .prepare("SELECT id, full_path FROM folders WHERE root_id = ?1")
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![root_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            iter.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let mut remapped_folders: Vec<(i64, String)> = Vec::with_capacity(folder_rows.len());
        let mut folder_new_path_map: HashMap<i64, String> = HashMap::with_capacity(folder_rows.len());
        for (fid, old_fp) in folder_rows {
            let new_fp = remap_path_prefix(&old_path, &new_norm, &old_fp).unwrap_or(old_fp);
            folder_new_path_map.insert(fid, new_fp.clone());
            remapped_folders.push((fid, new_fp));
        }

        // Two-phase UNIQUE-safe update for folders.full_path
        for (fid, _) in &remapped_folders {
            let sentinel = format!("__bicasa_reloc_f_{}_{}", root_id, fid);
            conn.execute(
                "UPDATE folders SET full_path = ?2 WHERE id = ?1",
                params![fid, sentinel],
            )
            .map_err(|e| format!("暫存重寫資料夾路徑失敗：{}", e))?;
        }
        for (fid, new_fp) in &remapped_folders {
            conn.execute(
                "UPDATE folders SET full_path = ?2 WHERE id = ?1",
                params![fid, new_fp],
            )
            .map_err(|e| format!("更新資料夾路徑失敗：{}", e))?;
        }
        let updated_folders = remapped_folders.len() as u64;

        // 2. Capture existing media_fts extra columns before deleting them
        let fts_extras = crate::db::fts_store::capture_fts_extras_for_root(conn, root_id)?;

        // 3. Collect & remap media_items under this root
        let media_rows: Vec<(i64, i64, String, String)> = {
            let mut stmt = conn
                .prepare(
                    "SELECT m.id, m.folder_id, m.full_path, m.filename
                     FROM media_items m
                     JOIN folders f ON f.id = m.folder_id
                     WHERE f.root_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![root_id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .map_err(|e| e.to_string())?;
            iter.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let mut remapped_media: Vec<(i64, i64, String, String)> =
            Vec::with_capacity(media_rows.len());
        for (mid, fid, old_mp, filename) in media_rows {
            let new_mp = remap_path_prefix(&old_path, &new_norm, &old_mp).unwrap_or(old_mp);
            remapped_media.push((mid, fid, new_mp, filename));
        }

        // Two-phase UNIQUE-safe update for media_items.full_path
        for (mid, _, _, _) in &remapped_media {
            let sentinel = format!("__bicasa_reloc_m_{}_{}", root_id, mid);
            conn.execute(
                "UPDATE media_items SET full_path = ?2 WHERE id = ?1",
                params![mid, sentinel],
            )
            .map_err(|e| format!("暫存重寫媒體路徑失敗：{}", e))?;
        }
        for (mid, _, new_mp, _) in &remapped_media {
            conn.execute(
                "UPDATE media_items SET full_path = ?2 WHERE id = ?1",
                params![mid, new_mp],
            )
            .map_err(|e| format!("更新媒體路徑失敗：{}", e))?;
        }
        let updated_media = remapped_media.len() as u64;

        // 4. Rebuild media_fts rows for all affected media items so folder_path search stays fresh
        crate::db::fts_store::delete_fts_for_root(conn, root_id)?;

        for (mid, fid, _, filename) in &remapped_media {
            let folder_path = folder_new_path_map
                .get(fid)
                .map(|s| s.as_str())
                .unwrap_or(&new_norm);
            let (cam, tags, caption) = fts_extras
                .get(mid)
                .map(|(c, t, a)| (c.as_str(), t.as_str(), a.as_str()))
                .unwrap_or(("", "", ""));
            crate::db::fts_store::insert_fts_row(conn, *mid, filename, folder_path, cam, tags, caption)?;
        }

        Ok(RelocateRootResultDto {
            root_id,
            old_path,
            new_path: new_norm,
            updated_folders,
            updated_media,
        })
    })();

    match tx_res {
        Ok(result) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交重新定位圖庫交易失敗：{}", e))?;
            Ok(result)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

/// Atomically rewrites a non-root subfolder and its recursive subtree's `folders.full_path`,
/// `media_items.full_path`, and `media_fts.folder_path` inside `BEGIN IMMEDIATE ... COMMIT`.
/// Updates `name` and (if the new parent exists in the same root) `parent_id`.
/// Never modifies sibling folders, `media_items.id`, `is_favorite`, `edit_recipes`, `faces`, `persons`, or `face_scan_status`.
pub fn relocate_folder_tx(
    conn: &Connection,
    folder_id: i64,
    new_path_raw: &str,
) -> Result<RelocateFolderResultDto, String> {
    let new_norm = normalize_root_path(new_path_raw);
    if new_norm.is_empty() {
        return Err("ERR_RELOCATE_NOT_DIR: 所選資料夾路徑無效".to_string());
    }

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("無法開始重新定位資料夾交易：{}", e))?;

    let tx_res = (|| -> Result<RelocateFolderResultDto, String> {
        let row: Option<(i64, Option<i64>, String)> = conn
            .query_row(
                "SELECT root_id, parent_id, full_path FROM folders WHERE id = ?1",
                params![folder_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("查詢資料夾失敗：{}", e))?;

        let Some((root_id, parent_id, old_path)) = row else {
            return Err("ERR_FOLDER_NOT_FOUND: 找不到指定的資料夾".to_string());
        };
        if parent_id.is_none() {
            return Err("ERR_RELOCATE_FOLDER_IS_ROOT: 此項目為圖庫根目錄，請改用根目錄重新定位功能".to_string());
        }

        if old_path == new_norm {
            return Ok(RelocateFolderResultDto {
                folder_id,
                root_id,
                old_path,
                new_path: new_norm,
                updated_folders: 0,
                updated_media: 0,
            });
        }

        let new_name = Path::new(&new_norm)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| new_norm.clone());

        // 1. Collect all folders in recursive subtree
        let folder_rows: Vec<(i64, String)> = {
            let mut stmt = conn
                .prepare(
                    "WITH RECURSIVE sub(id) AS (
                        SELECT ?1
                        UNION ALL
                        SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                     )
                     SELECT f.id, f.full_path FROM folders f JOIN sub s ON f.id = s.id",
                )
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![folder_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            iter.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let subtree_ids: std::collections::HashSet<i64> =
            folder_rows.iter().map(|(id, _)| *id).collect();

        conn.execute(
            "UPDATE folders SET name = ?2 WHERE id = ?1",
            params![folder_id, new_name],
        )
        .map_err(|e| format!("更新資料夾名稱失敗：{}", e))?;

        // Reparent if new path's parent directory maps to an existing folder in the same root outside the subtree
        if let Some(new_parent_path) = Path::new(&new_norm).parent() {
            let np_norm = normalize_root_path(&new_parent_path.to_string_lossy()).to_lowercase();
            let mut candidate_parent: Option<i64> = None;
            {
                let mut stmt = conn
                    .prepare("SELECT id, full_path FROM folders WHERE root_id = ?1")
                    .map_err(|e| e.to_string())?;
                let iter = stmt
                    .query_map(params![root_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                for r in iter.flatten() {
                    if !subtree_ids.contains(&r.0)
                        && normalize_root_path(&r.1).to_lowercase() == np_norm
                    {
                        candidate_parent = Some(r.0);
                        break;
                    }
                }
            }
            if let Some(new_pid) = candidate_parent {
                if parent_id != Some(new_pid) {
                    conn.execute(
                        "UPDATE folders SET parent_id = ?2 WHERE id = ?1",
                        params![folder_id, new_pid],
                    )
                    .map_err(|e| format!("更新資料夾父層關聯失敗：{}", e))?;
                    conn.execute(
                        "UPDATE folders SET has_subfolders = 1 WHERE id = ?1",
                        params![new_pid],
                    )
                    .map_err(|e| format!("更新父層資料夾標記失敗：{}", e))?;
                    if let Some(old_pid) = parent_id {
                        conn.execute(
                            "UPDATE folders SET has_subfolders = EXISTS(SELECT 1 FROM folders WHERE parent_id = ?1) WHERE id = ?1",
                            params![old_pid],
                        )
                        .map_err(|e| format!("更新舊父層資料夾標記失敗：{}", e))?;
                    }
                }
            }
        }

        let mut remapped_folders: Vec<(i64, String)> = Vec::with_capacity(folder_rows.len());
        let mut folder_new_path_map: HashMap<i64, String> = HashMap::with_capacity(folder_rows.len());
        for (fid, old_fp) in folder_rows {
            let new_fp = remap_path_prefix(&old_path, &new_norm, &old_fp).unwrap_or(old_fp);
            folder_new_path_map.insert(fid, new_fp.clone());
            remapped_folders.push((fid, new_fp));
        }

        for (fid, _) in &remapped_folders {
            let sentinel = format!("__bicasa_reloc_sf_{}_{}", folder_id, fid);
            conn.execute(
                "UPDATE folders SET full_path = ?2 WHERE id = ?1",
                params![fid, sentinel],
            )
            .map_err(|e| format!("暫存重寫子資料夾路徑失敗：{}", e))?;
        }
        for (fid, new_fp) in &remapped_folders {
            conn.execute(
                "UPDATE folders SET full_path = ?2 WHERE id = ?1",
                params![fid, new_fp],
            )
            .map_err(|e| format!("更新子資料夾路徑失敗：{}", e))?;
        }
        let updated_folders = remapped_folders.len() as u64;

        // 2. Capture existing media_fts extras for subtree media
        let fts_extras = crate::db::fts_store::capture_fts_extras_for_subtree(conn, folder_id)?;

        // 3. Collect & remap media_items inside subtree
        let media_rows: Vec<(i64, i64, String, String)> = {
            let mut stmt = conn
                .prepare(
                    "WITH RECURSIVE sub(id) AS (
                        SELECT ?1
                        UNION ALL
                        SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                     )
                     SELECT m.id, m.folder_id, m.full_path, m.filename
                     FROM media_items m
                     WHERE m.folder_id IN (SELECT id FROM sub)",
                )
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![folder_id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .map_err(|e| e.to_string())?;
            iter.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let mut remapped_media: Vec<(i64, i64, String, String)> =
            Vec::with_capacity(media_rows.len());
        for (mid, fid, old_mp, filename) in media_rows {
            let new_mp = remap_path_prefix(&old_path, &new_norm, &old_mp).unwrap_or(old_mp);
            remapped_media.push((mid, fid, new_mp, filename));
        }

        for (mid, _, _, _) in &remapped_media {
            let sentinel = format!("__bicasa_reloc_sm_{}_{}", folder_id, mid);
            conn.execute(
                "UPDATE media_items SET full_path = ?2 WHERE id = ?1",
                params![mid, sentinel],
            )
            .map_err(|e| format!("暫存重寫媒體路徑失敗：{}", e))?;
        }
        for (mid, _, new_mp, _) in &remapped_media {
            conn.execute(
                "UPDATE media_items SET full_path = ?2 WHERE id = ?1",
                params![mid, new_mp],
            )
            .map_err(|e| format!("更新媒體路徑失敗：{}", e))?;
        }
        let updated_media = remapped_media.len() as u64;

        // 4. Rebuild media_fts rows for subtree media items
        crate::db::fts_store::delete_fts_for_folder_subtree(conn, folder_id)?;

        for (mid, fid, _, filename) in &remapped_media {
            let folder_path = folder_new_path_map
                .get(fid)
                .map(|s| s.as_str())
                .unwrap_or(&new_norm);
            let (cam, tags, caption) = fts_extras
                .get(mid)
                .map(|(c, t, a)| (c.as_str(), t.as_str(), a.as_str()))
                .unwrap_or(("", "", ""));
            crate::db::fts_store::insert_fts_row(conn, *mid, filename, folder_path, cam, tags, caption)?;
        }

        Ok(RelocateFolderResultDto {
            folder_id,
            root_id,
            old_path,
            new_path: new_norm,
            updated_folders,
            updated_media,
        })
    })();

    match tx_res {
        Ok(result) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交重新定位資料夾交易失敗：{}", e))?;
            Ok(result)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

/// Detaches all non-ignored faces belonging to `person_id` on the given `media_ids` and groups
/// them into ONE newly created unnamed person (`is_manual = 1`), so they appear cleanly as a single
/// card in People for quick renaming/cleanup without being reabsorbed by clustering.
/// Never modifies other persons' faces on the same group photo.
pub fn batch_remove_media_from_person(
    conn: &Connection,
    person_id: i64,
    media_ids: &[i64],
) -> Result<BatchRemovePersonMediaResultDto, String> {
    let mut uniq_ids: Vec<i64> = Vec::with_capacity(media_ids.len());
    for &id in media_ids {
        if !uniq_ids.contains(&id) {
            uniq_ids.push(id);
        }
    }
    if uniq_ids.is_empty() {
        return Ok(BatchRemovePersonMediaResultDto {
            removed_faces: 0,
            affected_media: 0,
            person_deleted: false,
            new_person_id: None,
        });
    }

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始批次移出人臉交易失敗：{}", e))?;

    let tx_res = (|| -> Result<BatchRemovePersonMediaResultDto, String> {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM persons WHERE id = ?1)",
                params![person_id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| format!("驗證人物是否存在失敗：{}", e))?
            != 0;
        if !exists {
            return Err("找不到指定的人物".to_string());
        }

        let mut matched_faces: Vec<(i64, i64, f64, Option<Vec<u8>>)> = Vec::new();
        for chunk in uniq_ids.chunks(500) {
            let placeholders = std::iter::repeat("?")
                .take(chunk.len())
                .collect::<Vec<_>>()
                .join(", ");

            let mut query_params: Vec<rusqlite::types::Value> =
                Vec::with_capacity(chunk.len() + 1);
            query_params.push(rusqlite::types::Value::Integer(person_id));
            for &mid in chunk {
                query_params.push(rusqlite::types::Value::Integer(mid));
            }

            let select_sql = format!(
                "SELECT id, media_id, confidence, embedding
                 FROM faces
                 WHERE person_id = ? AND is_ignored = 0 AND media_id IN ({})",
                placeholders
            );
            let mut stmt = conn
                .prepare(&select_sql)
                .map_err(|e| format!("查詢待移出人臉失敗：{}", e))?;
            let iter = stmt
                .query_map(rusqlite::params_from_iter(query_params), |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .map_err(|e| format!("讀取待移出人臉失敗：{}", e))?;
            for row in iter {
                matched_faces.push(row.map_err(|e| e.to_string())?);
            }
        }

        if matched_faces.is_empty() {
            return Ok(BatchRemovePersonMediaResultDto {
                removed_faces: 0,
                affected_media: 0,
                person_deleted: false,
                new_person_id: None,
            });
        }

        // Order highest confidence first so cover_face_id picks the sharpest face
        matched_faces.sort_by(|a, b| {
            b.2.partial_cmp(&a.2)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });

        let cover_face_id = matched_faces[0].0;
        let affected_media_set: std::collections::HashSet<i64> =
            matched_faces.iter().map(|(_, mid, _, _)| *mid).collect();
        let affected_media = affected_media_set.len() as u64;
        let removed_faces = matched_faces.len() as u64;

        let decoded_embs: Vec<Vec<f32>> = matched_faces
            .iter()
            .filter_map(|(_, _, _, blob)| blob.as_deref())
            .filter_map(|b| crate::ai::pipeline::embedding_from_le_bytes(b).ok())
            .collect();
        let emb_refs: Vec<&[f32]> = decoded_embs.iter().map(|v| v.as_slice()).collect();
        let centroid_blob = crate::ai::cluster::compute_normalized_centroid(&emb_refs)
            .map(|c| crate::ai::pipeline::embedding_to_le_bytes(&c));

        let now = now_iso();
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('未命名人物', ?1, 0, ?2, 1, ?3)",
            params![cover_face_id, now, centroid_blob],
        )
        .map_err(|e| format!("建立新未命名人物失敗：{}", e))?;
        let new_pid = conn.last_insert_rowid();
        conn.execute(
            "UPDATE persons SET name = ?2 WHERE id = ?1",
            params![new_pid, format!("未命名人物 #{}", new_pid)],
        )
        .map_err(|e| format!("更新未命名人物名稱失敗：{}", e))?;

        let face_ids: Vec<i64> = matched_faces.iter().map(|(fid, _, _, _)| *fid).collect();
        for chunk in face_ids.chunks(500) {
            let placeholders = std::iter::repeat("?")
                .take(chunk.len())
                .collect::<Vec<_>>()
                .join(", ");
            let mut update_params: Vec<rusqlite::types::Value> =
                Vec::with_capacity(chunk.len() + 1);
            update_params.push(rusqlite::types::Value::Integer(new_pid));
            for &fid in chunk {
                update_params.push(rusqlite::types::Value::Integer(fid));
            }
            let update_sql = format!(
                "UPDATE faces SET person_id = ?, is_manual = 1 WHERE id IN ({})",
                placeholders
            );
            conn.execute(&update_sql, rusqlite::params_from_iter(update_params))
                .map_err(|e| format!("更新移出人臉歸屬失敗：{}", e))?;
        }

        crate::ai::cluster::refresh_person_centroid_and_cover(conn, person_id)?;
        let person_deleted =
            crate::ai::cluster::cleanup_person_if_empty_unnamed(conn, person_id)?;

        Ok(BatchRemovePersonMediaResultDto {
            removed_faces,
            affected_media,
            person_deleted,
            new_person_id: Some(new_pid),
        })
    })();

    match tx_res {
        Ok(res) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交批次移出人臉交易失敗：{}", e))?;
            Ok(res)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema;

    fn setup_mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        schema::run_migrations(&conn).unwrap();
        conn
    }

    #[test]
    fn migrations_are_idempotent() {
        let conn = setup_mem_db();
        schema::run_migrations(&conn).unwrap();
        let ver: i64 = conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 6);
    }

    #[test]
    fn migration_v1_to_v2_preserves_existing_data() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(
            "
            CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE library_roots (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, label TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
            CREATE TABLE folders (id INTEGER PRIMARY KEY AUTOINCREMENT, root_id INTEGER NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE, parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE, name TEXT NOT NULL, full_path TEXT NOT NULL UNIQUE, has_subfolders INTEGER NOT NULL DEFAULT 0, last_scanned_at TEXT);
            CREATE TABLE media_items (id INTEGER PRIMARY KEY AUTOINCREMENT, folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE, full_path TEXT NOT NULL UNIQUE, filename TEXT NOT NULL, ext TEXT NOT NULL, media_type TEXT NOT NULL, decoder_plugin_id TEXT, size INTEGER NOT NULL, mtime INTEGER NOT NULL, width INTEGER, height INTEGER, duration_ms INTEGER, taken_at TEXT, exif_json TEXT, is_favorite INTEGER NOT NULL DEFAULT 0, rating INTEGER NOT NULL DEFAULT 0, face_scan_status INTEGER NOT NULL DEFAULT 0, semantic_scan_status INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
            CREATE VIRTUAL TABLE media_fts USING fts5(media_id UNINDEXED, filename, folder_path, camera_model, tags_text, ai_caption, tokenize='unicode61');
            CREATE TABLE persons (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, cover_face_id INTEGER, is_hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
            CREATE TABLE faces (id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE, person_id INTEGER REFERENCES persons(id) ON DELETE SET NULL, bbox_json TEXT NOT NULL, confidence REAL NOT NULL, embedding BLOB, thumb_path TEXT);
            CREATE TABLE edit_recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL UNIQUE REFERENCES media_items(id) ON DELETE CASCADE, steps_json TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE plugin_configs (plugin_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, config_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);
            PRAGMA user_version = 1;
            ",
        ).unwrap();

        conn.execute("INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Photos', 'Photos', '2026-01-01')", []).unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute("INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Photos', 'C:\\\\Photos')", params![rid]).unwrap();
        let fid = conn.last_insert_rowid();
        conn.execute("INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at, face_scan_status) VALUES (?1, 'C:\\\\Photos\\\\a.jpg', 'a.jpg', '.jpg', 'image', 100, 100, '2026-01-01', 1)", params![fid]).unwrap();
        let mid = conn.last_insert_rowid();
        conn.execute("INSERT INTO persons (name, created_at) VALUES ('Alice', '2026-01-01')", []).unwrap();
        let pid = conn.last_insert_rowid();
        conn.execute("INSERT INTO faces (media_id, person_id, bbox_json, confidence, thumb_path) VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.2,\"w\":0.3,\"h\":0.4}', 0.92, '01/1.webp')", params![mid, pid]).unwrap();

        schema::run_migrations(&conn).unwrap();
        // Idempotent second run must not fail
        schema::run_migrations(&conn).unwrap();

        let ver: i64 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
        assert_eq!(ver, 6);

        let (person_name, is_unnamed, centroid): (String, i64, Option<Vec<u8>>) = conn
            .query_row("SELECT name, is_unnamed, centroid FROM persons WHERE id = ?1", params![pid], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(person_name, "Alice");
        assert_eq!(is_unnamed, 1);
        assert!(centroid.is_none());

        let (conf, is_manual, is_ignored, model_profile): (f64, i64, i64, Option<String>) = conn
            .query_row("SELECT confidence, is_manual, is_ignored, model_profile FROM faces WHERE media_id = ?1", params![mid], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .unwrap();
        assert!((conf - 0.92).abs() < 1e-6);
        assert_eq!(is_manual, 0);
        assert_eq!(is_ignored, 0);
        assert!(model_profile.is_none());

        let idx_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_faces_ignored_person_media', 'idx_fts_map_rowid', 'idx_media_type_face_status', 'idx_media_taken_at_filename')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx_count, 4);
    }

    #[test]
    fn remove_library_root_cascades_folders_media_fts_and_recipes() {
        let conn = setup_mem_db();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_db_cascade_{}_{}",
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let root = insert_library_root(&conn, &dir.to_string_lossy()).unwrap();
        let rfid = root.root_folder_id.unwrap();
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, ?2, 'sunset.jpg', '.jpg', 'image', 1000, 100, '2026-01-01T00:00:00', '2026-01-01T00:00:00')",
            params![rfid, dir.join("sunset.jpg").to_string_lossy().to_string()],
        )
        .unwrap();
        let mid = conn.last_insert_rowid();
        crate::db::fts_store::insert_fts_row(
            &conn,
            mid,
            "sunset.jpg",
            &dir.to_string_lossy(),
            "",
            "",
            "",
        )
        .unwrap();
        save_edit_recipe(&conn, mid, r#"{"x":0.1,"y":0.1,"w":0.8,"h":0.8,"rotate90":0}"#).unwrap();

        remove_library_root(&conn, root.id).unwrap();

        let folders_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM folders", [], |r| r.get(0)).unwrap();
        let media_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0)).unwrap();
        let fts_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get(0)).unwrap();
        let recipe_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM edit_recipes", [], |r| r.get(0)).unwrap();
        assert_eq!((folders_cnt, media_cnt, fts_cnt, recipe_cnt), (0, 0, 0, 0));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_media_fts_matches_english_and_traditional_chinese() {
        let conn = setup_mem_db();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir()
            .join(format!("bicasa_fts_{}_{}", std::process::id(), nanos))
            .join("大屯山賞花");
        std::fs::create_dir_all(&dir).unwrap();

        let root = insert_library_root(&conn, &dir.to_string_lossy()).unwrap();
        let rfid = root.root_folder_id.unwrap();
        let fp = dir.join("sunrise_view.jpg").to_string_lossy().to_string();
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, ?2, 'sunrise_view.jpg', '.jpg', 'image', 2048, 200, '2026-05-01T06:00:00', '2026-05-01T06:00:00')",
            params![rfid, fp],
        )
        .unwrap();
        let mid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'sunrise_view.jpg', ?2, 'Canon EOS R6', '', '')",
            params![mid.to_string(), dir.to_string_lossy().to_string()],
        )
        .unwrap();

        let en_hits = search_media_fts(&conn, "sunrise", 20).unwrap();
        assert_eq!(en_hits.len(), 1);
        assert_eq!(en_hits[0].filename, "sunrise_view.jpg");

        let zh_hits = search_media_fts(&conn, "大屯山", 20).unwrap();
        assert_eq!(zh_hits.len(), 1);
        assert_eq!(zh_hits[0].id, mid);

        if let Some(parent) = dir.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn search_media_fts_merges_fts_and_exif_taken_at_without_duplicates() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Photos', 'Photos', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Photos', 'C:\\\\Photos')",
            params![rid],
        )
        .unwrap();
        let root_fid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, '2019 Trip', 'C:\\\\Photos\\\\2019 Trip')",
            params![rid, root_fid],
        )
        .unwrap();
        let f_2019 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, 'Unsorted', 'C:\\\\Photos\\\\Unsorted')",
            params![rid, root_fid],
        )
        .unwrap();
        let f_other = conn.last_insert_rowid();

        // 1. Matches folder path FTS only (taken_at is 2024)
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\2019 Trip\\\\a.jpg', 'a.jpg', '.jpg', 'image', 100, 100, '2024-01-01T10:00:00', '2024-01-01')",
            params![f_2019],
        )
        .unwrap();
        let m_fts = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'a.jpg', 'C:\\\\Photos\\\\2019 Trip', '', '', '')",
            params![m_fts.to_string()],
        )
        .unwrap();

        // 2. Matches taken_at LIKE only (filename & folder have NO '2019')
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\Unsorted\\\\b.jpg', 'b.jpg', '.jpg', 'image', 100, 100, '2019-06-15T10:00:00', '2024-01-01')",
            params![f_other],
        )
        .unwrap();
        let m_date = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'b.jpg', 'C:\\\\Photos\\\\Unsorted', '', '', '')",
            params![m_date.to_string()],
        )
        .unwrap();

        // 3. Matches BOTH FTS and taken_at -> must NOT duplicate
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\2019 Trip\\\\c.jpg', 'c.jpg', '.jpg', 'image', 100, 100, '2019-09-01T10:00:00', '2024-01-01')",
            params![f_2019],
        )
        .unwrap();
        let m_both = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'c.jpg', 'C:\\\\Photos\\\\2019 Trip', '', '', '')",
            params![m_both.to_string()],
        )
        .unwrap();

        let hits = search_media_fts(&conn, "2019", 20).unwrap();
        let ids: Vec<i64> = hits.iter().map(|m| m.id).collect();
        assert_eq!(ids.len(), 3, "expected 3 unique hits, got {:?}", ids);
        assert!(ids.contains(&m_fts));
        assert!(ids.contains(&m_date));
        assert!(ids.contains(&m_both));
    }

    #[test]
    fn search_media_fts_escapes_like_wildcards() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Photos', 'Photos', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Photos', 'C:\\\\Photos')",
            params![rid],
        )
        .unwrap();
        let fid = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\IMG_2019.jpg', 'IMG_2019.jpg', '.jpg', 'image', 100, 100, '2024-01-01')",
            params![fid],
        )
        .unwrap();
        let m_under = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'IMG_2019.jpg', 'C:\\\\Photos', '', '', '')",
            params![m_under.to_string()],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\IMGX2019.jpg', 'IMGX2019.jpg', '.jpg', 'image', 100, 100, '2024-01-01')",
            params![fid],
        )
        .unwrap();
        let m_alpha = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'IMGX2019.jpg', 'C:\\\\Photos', '', '', '')",
            params![m_alpha.to_string()],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, exif_json, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\discount.jpg', 'discount.jpg', '.jpg', 'image', 100, 100, '{\"note\":\"50%off\"}', '2024-01-01')",
            params![fid],
        )
        .unwrap();
        let m_pct = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'discount.jpg', 'C:\\\\Photos', '', '', '')",
            params![m_pct.to_string()],
        )
        .unwrap();

        // Underscore must not behave as a single-char wildcard
        let hits_under = search_media_fts(&conn, "IMG_2019", 20).unwrap();
        let under_ids: Vec<i64> = hits_under.iter().map(|m| m.id).collect();
        assert_eq!(under_ids, vec![m_under], "expected only IMG_2019.jpg, got {:?}", under_ids);

        // Percent must not behave as a multi-char wildcard
        let hits_pct = search_media_fts(&conn, "%", 20).unwrap();
        let pct_ids: Vec<i64> = hits_pct.iter().map(|m| m.id).collect();
        assert_eq!(pct_ids, vec![m_pct], "expected only discount.jpg, got {:?}", pct_ids);

        // Backslash literal must not crash or match unrelated rows
        let hits_bs = search_media_fts(&conn, "\\\\Nope", 20).unwrap();
        assert!(hits_bs.is_empty(), "expected no matches for backslash query");
    }

    #[test]
    fn relocate_folder_cross_parent_updates_has_subfolders() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\Photos', 'Photos', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders)
             VALUES (?1, NULL, 'Photos', 'C:\\Photos', 1)",
            params![rid],
        )
        .unwrap();
        let root_fid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders)
             VALUES (?1, ?2, 'A', 'C:\\Photos\\A', 1)",
            params![rid, root_fid],
        )
        .unwrap();
        let fid_a = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders)
             VALUES (?1, ?2, 'B', 'C:\\Photos\\B', 0)",
            params![rid, root_fid],
        )
        .unwrap();
        let fid_b = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders)
             VALUES (?1, ?2, 'Sub', 'C:\\Photos\\A\\Sub', 0)",
            params![rid, fid_a],
        )
        .unwrap();
        let fid_sub = conn.last_insert_rowid();

        // Move A\Sub -> B\Sub (A becomes empty of subfolders, B gains one)
        relocate_folder_tx(&conn, fid_sub, "C:\\Photos\\B\\Sub").unwrap();

        let a_has: i64 = conn
            .query_row(
                "SELECT has_subfolders FROM folders WHERE id = ?1",
                params![fid_a],
                |r| r.get(0),
            )
            .unwrap();
        let b_has: i64 = conn
            .query_row(
                "SELECT has_subfolders FROM folders WHERE id = ?1",
                params![fid_b],
                |r| r.get(0),
            )
            .unwrap();
        let sub_parent: i64 = conn
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                params![fid_sub],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(a_has, 0, "old parent A should have has_subfolders = 0");
        assert_eq!(b_has, 1, "new parent B should have has_subfolders = 1");
        assert_eq!(sub_parent, fid_b);
    }

    #[test]
    fn person_crud_merge_assign_unassign_ignore_and_cover() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Photos', 'Photos', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Photos', 'C:\\\\Photos')",
            params![rid],
        )
        .unwrap();
        let fid = conn.last_insert_rowid();

        let mut mids = Vec::new();
        for i in 0..4 {
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at, face_scan_status)
                 VALUES (?1, ?2, ?3, '.jpg', 'image', 100, 100, '2026-01-01', 1)",
                params![fid, format!("C:\\\\Photos\\\\p{}.jpg", i), format!("p{}.jpg", i)],
            )
            .unwrap();
            mids.push(conn.last_insert_rowid());
        }

        let unit = |axis: usize| -> Vec<u8> {
            let mut v = vec![0.0f32; 512];
            v[axis] = 1.0;
            crate::ai::pipeline::embedding_to_le_bytes(&v)
        };

        // Create two unnamed persons with 2 faces total
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('未命名人物 #1', NULL, 0, '2026-01-01', 1, ?1)",
            params![unit(0)],
        )
        .unwrap();
        let p1 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('未命名人物 #2', NULL, 0, '2026-01-01', 1, ?1)",
            params![unit(1)],
        )
        .unwrap();
        let p2 = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, is_manual, is_ignored)
             VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.95, ?3, 0, 0)",
            params![mids[0], p1, unit(0)],
        )
        .unwrap();
        let f1 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, is_manual, is_ignored)
             VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.92, ?3, 0, 0)",
            params![mids[1], p2, unit(1)],
        )
        .unwrap();
        let f2 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, is_manual, is_ignored)
             VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.88, ?3, 0, 0)",
            params![mids[2], p2, unit(1)],
        )
        .unwrap();
        let f3 = conn.last_insert_rowid();

        // Rename p1
        let renamed = rename_person(&conn, p1, " 姊姊 ").unwrap();
        assert_eq!(renamed.name, "姊姊");
        assert!(!renamed.is_unnamed);

        // Cannot merge into self
        assert!(merge_persons(&conn, p1, p1).is_err());

        // Merge p2 into p1
        let merged = merge_persons(&conn, p2, p1).unwrap();
        assert_eq!(merged.id, p1);
        assert_eq!(merged.face_count, 3);
        assert_eq!(merged.photo_count, 3);
        assert!(get_person_by_id(&conn, p2).unwrap().is_none());

        // Invalid cover face rejected; valid cover face accepted
        let foreign_pid = unassign_face(&conn, f3).unwrap();
        assert!(set_person_cover_face(&conn, p1, f3).is_err());
        set_person_cover_face(&conn, p1, f2).unwrap();
        assert_eq!(get_person_by_id(&conn, p1).unwrap().unwrap().cover_face_id, Some(f2));

        // Ignore f2 (which was p1's cover) -> p1 cover must auto-repair to f1
        ignore_face(&conn, f2, true).unwrap();
        let p1_after = get_person_by_id(&conn, p1).unwrap().unwrap();
        assert_eq!(p1_after.face_count, 1);
        assert_eq!(p1_after.cover_face_id, Some(f1));

        // Assign f3 to a brand new named person "妹妹" -> old unnamed foreign_pid should be cleaned up
        let mei_id = assign_face_to_person(&conn, f3, None, Some("妹妹")).unwrap();
        assert_ne!(mei_id, foreign_pid);
        assert!(get_person_by_id(&conn, foreign_pid).unwrap().is_none());
        let mei = get_person_by_id(&conn, mei_id).unwrap().unwrap();
        assert_eq!(mei.name, "妹妹");
        assert!(!mei.is_unnamed);
        assert_eq!(mei.cover_face_id, Some(f3));

        // List persons orders named first
        let list = list_persons(&conn, false).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "姊姊");
        assert_eq!(list[1].name, "妹妹");

        // search_persons must escape LIKE wildcards (% and _)
        assert!(search_persons(&conn, "%", 10).unwrap().is_empty());
        assert!(search_persons(&conn, "_", 10).unwrap().is_empty());
        assert_eq!(search_persons(&conn, "姊", 10).unwrap().len(), 1);
    }

    #[test]
    fn query_media_by_persons_and_or_and_ignored_exclusion() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Photos', 'Photos', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Photos', 'C:\\\\Photos')",
            params![rid],
        )
        .unwrap();
        let fid = conn.last_insert_rowid();

        let mut mids = Vec::new();
        for i in 0..4 {
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
                 VALUES (?1, ?2, ?3, '.jpg', 'image', 100, 100, ?4, '2026-01-01')",
                params![
                    fid,
                    format!("C:\\\\Photos\\\\m{}.jpg", i),
                    format!("m{}.jpg", i),
                    format!("2026-01-0{}T12:00:00Z", i + 1)
                ],
            )
            .unwrap();
            mids.push(conn.last_insert_rowid());
        }

        conn.execute("INSERT INTO persons (name, is_unnamed, created_at) VALUES ('A', 0, '2026-01-01')", []).unwrap();
        let pa = conn.last_insert_rowid();
        conn.execute("INSERT INTO persons (name, is_unnamed, created_at) VALUES ('B', 0, '2026-01-01')", []).unwrap();
        let pb = conn.last_insert_rowid();

        let add_face = |mid: i64, pid: i64, ignored: bool| {
            conn.execute(
                "INSERT INTO faces (media_id, person_id, bbox_json, confidence, is_manual, is_ignored)
                 VALUES (?1, ?2, '{\"x\":0,\"y\":0,\"w\":0.1,\"h\":0.1}', 0.9, 0, ?3)",
                params![mid, pid, if ignored { 1 } else { 0 }],
            )
            .unwrap();
        };

        // m0: A only
        add_face(mids[0], pa, false);
        // m1: A + B (group photo)
        add_face(mids[1], pa, false);
        add_face(mids[1], pb, false);
        // m2: B only (plus an ignored face of A!)
        add_face(mids[2], pb, false);
        add_face(mids[2], pa, true);
        // m3: neither (ignored A only)
        add_face(mids[3], pa, true);

        // AND must return ONLY m1 (m2's A is ignored!)
        assert_eq!(count_media_by_persons(&conn, &[pa, pb], "and").unwrap(), 1);
        let and_res = query_media_by_persons(&conn, &[pa, pb, pa], "and", "date-desc", 100, 0).unwrap();
        assert_eq!(and_res.total_count, 1);
        assert_eq!(and_res.items.len(), 1);
        assert_eq!(and_res.items[0].id, mids[1]);

        // OR must return m0, m1, m2 (m3 excluded because ignored)
        assert_eq!(count_media_by_persons(&conn, &[pa, pb], "or").unwrap(), 3);
        let or_res = query_media_by_persons(&conn, &[pa, pb], "or", "date-asc", 100, 0).unwrap();
        assert_eq!(or_res.total_count, 3);
        let or_ids: Vec<i64> = or_res.items.iter().map(|m| m.id).collect();
        assert_eq!(or_ids, vec![mids[0], mids[1], mids[2]]);

        // Empty list returns empty
        assert_eq!(count_media_by_persons(&conn, &[], "and").unwrap(), 0);
        assert!(query_media_by_persons(&conn, &[], "or", "date-desc", 10, 0).unwrap().items.is_empty());
    }

    #[test]
    fn remap_path_prefix_covers_drive_roots_subfolders_cjk_and_sibling_prefixes() {
        // 1. E:\ -> D:\Backup
        assert_eq!(
            remap_path_prefix(r"E:\", r"D:\Backup", r"E:\").as_deref(),
            Some(r"D:\Backup")
        );
        assert_eq!(
            remap_path_prefix(r"E:\", r"D:\Backup", r"E:\2026\a.jpg").as_deref(),
            Some(r"D:\Backup\2026\a.jpg")
        );
        // 2. D:\Photos -> E:\ (no double backslash E:\\2026)
        assert_eq!(
            remap_path_prefix(r"D:\Photos", r"E:\", r"D:\Photos").as_deref(),
            Some(r"E:\")
        );
        assert_eq!(
            remap_path_prefix(r"D:\Photos", r"E:\", r"D:\Photos\2026\a.jpg").as_deref(),
            Some(r"E:\2026\a.jpg")
        );
        // 3. D:\Old -> D:\New (case-insensitive & forward slashes)
        assert_eq!(
            remap_path_prefix(r"D:\Old", r"D:\New", "d:/old/sub/pic.jpg").as_deref(),
            Some(r"D:\New\sub\pic.jpg")
        );
        // 4. Traditional Chinese path
        assert_eq!(
            remap_path_prefix(r"D:\照片\家族", r"E:\備份\家族", r"D:\照片\家族\2026\過年.jpg")
                .as_deref(),
            Some(r"E:\備份\家族\2026\過年.jpg")
        );
        // 5. Sibling prefix must NOT match
        assert_eq!(remap_path_prefix(r"D:\Photos", r"E:\Photos", r"D:\Photos2\a.jpg"), None);
        assert_eq!(remap_path_prefix(r"D:\Photos", r"E:\Photos", r"D:\Photos_Backup"), None);
    }

    #[test]
    fn batch_remove_media_from_person_preserves_group_others_updates_cover_and_cleans_empty_unnamed()
    {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Photos', 'Photos', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Photos', 'C:\\\\Photos')",
            params![rid],
        )
        .unwrap();
        let fid = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\group.jpg', 'group.jpg', '.jpg', 'image', 100, 100, '2026-01-01')",
            params![fid],
        )
        .unwrap();
        let m_group = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at)
             VALUES (?1, 'C:\\\\Photos\\\\solo_a.jpg', 'solo_a.jpg', '.jpg', 'image', 100, 100, '2026-01-01')",
            params![fid],
        )
        .unwrap();
        let m_solo_a = conn.last_insert_rowid();

        let unit = |axis: usize| -> Vec<u8> {
            let mut v = vec![0.0f32; 512];
            v[axis] = 1.0;
            crate::ai::pipeline::embedding_to_le_bytes(&v)
        };

        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('人物A', NULL, 0, '2026-01-01', 0, ?1)",
            params![unit(0)],
        )
        .unwrap();
        let pa = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('未命名人物 #2', NULL, 0, '2026-01-01', 1, ?1)",
            params![unit(1)],
        )
        .unwrap();
        let pb = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, is_manual, is_ignored)
             VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.99, ?3, 0, 0)",
            params![m_group, pa, unit(0)],
        )
        .unwrap();
        let fa_group = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, is_manual, is_ignored)
             VALUES (?1, ?2, '{\"x\":0.5,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.95, ?3, 0, 0)",
            params![m_group, pb, unit(1)],
        )
        .unwrap();
        let fb_group = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, is_manual, is_ignored)
             VALUES (?1, ?2, '{\"x\":0.2,\"y\":0.2,\"w\":0.2,\"h\":0.2}', 0.90, ?3, 0, 0)",
            params![m_solo_a, pa, unit(2)],
        )
        .unwrap();
        let fa_solo = conn.last_insert_rowid();

        // Set pa's cover to the group photo face
        set_person_cover_face(&conn, pa, fa_group).unwrap();

        // Empty list returns zeros
        let empty_res = batch_remove_media_from_person(&conn, pa, &[]).unwrap();
        assert_eq!(
            (
                empty_res.removed_faces,
                empty_res.affected_media,
                empty_res.person_deleted,
                empty_res.new_person_id
            ),
            (0, 0, false, None)
        );

        // Remove group photo (with duplicate ID) from A -> grouped into 1 new unnamed person (is_manual=1),
        // B intact, A's cover updated
        let res_a = batch_remove_media_from_person(&conn, pa, &[m_group, m_group]).unwrap();
        assert_eq!(res_a.removed_faces, 1);
        assert_eq!(res_a.affected_media, 1);
        assert!(!res_a.person_deleted);
        let new_pid_a = res_a.new_person_id.expect("expected new unnamed person id");
        assert_ne!(new_pid_a, pa);
        assert_ne!(new_pid_a, pb);

        let new_person_a = get_person_by_id(&conn, new_pid_a).unwrap().unwrap();
        assert!(new_person_a.is_unnamed);
        assert_eq!(new_person_a.cover_face_id, Some(fa_group));
        assert_eq!(new_person_a.face_count, 1);

        let fa_state: (Option<i64>, i64) = conn
            .query_row(
                "SELECT person_id, is_manual FROM faces WHERE id = ?1",
                params![fa_group],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(fa_state, (Some(new_pid_a), 1));

        let fb_state: (Option<i64>, i64) = conn
            .query_row(
                "SELECT person_id, is_manual FROM faces WHERE id = ?1",
                params![fb_group],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(fb_state, (Some(pb), 0));

        let pa_after = get_person_by_id(&conn, pa).unwrap().unwrap();
        assert_eq!(pa_after.cover_face_id, Some(fa_solo));
        assert_eq!(pa_after.face_count, 1);

        // Remove group photo from unnamed B -> empties B, deletes B, creates 1 new unnamed person for B's face
        let res_b = batch_remove_media_from_person(&conn, pb, &[m_group]).unwrap();
        assert_eq!(res_b.removed_faces, 1);
        assert_eq!(res_b.affected_media, 1);
        assert!(res_b.person_deleted);
        let new_pid_b = res_b.new_person_id.expect("expected new unnamed person id for B");
        assert!(get_person_by_id(&conn, pb).unwrap().is_none());
        let fb_after: (Option<i64>, i64) = conn
            .query_row(
                "SELECT person_id, is_manual FROM faces WHERE id = ?1",
                params![fb_group],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(fb_after, (Some(new_pid_b), 1));
    }

    #[test]
    fn get_face_scan_scope_counts_all_and_nested_folder() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Lib', 'Lib', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Parent', 'C:\\\\Lib\\\\Parent')",
            params![rid],
        )
        .unwrap();
        let parent_fid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, 'Child', 'C:\\\\Lib\\\\Parent\\\\Child')",
            params![rid, parent_fid],
        )
        .unwrap();
        let child_fid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'Other', 'C:\\\\Lib\\\\Other')",
            params![rid],
        )
        .unwrap();
        let other_fid = conn.last_insert_rowid();

        let insert_media = |fid: i64, name: &str, mtype: &str, status: i64| {
            let path = format!("C:\\\\Lib\\\\{}\\\\{}", fid, name);
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at, face_scan_status)
                 VALUES (?1, ?2, ?3, '.jpg', ?4, 100, 100, '2026-01-01', ?5)",
                params![fid, path, name, mtype, status],
            )
            .unwrap();
        };

        // Parent: status 0 (pending), 1 (found), video status 0 (ignored)
        insert_media(parent_fid, "p0.jpg", "image", 0);
        insert_media(parent_fid, "p1.jpg", "image", 1);
        insert_media(parent_fid, "pv.mp4", "video", 0);
        // Child: status 2 (no faces), 3 (error)
        insert_media(child_fid, "c2.jpg", "image", 2);
        insert_media(child_fid, "c3.jpg", "image", 3);
        // Other: status 0 (pending), 1 (found)
        insert_media(other_fid, "o0.jpg", "image", 0);
        insert_media(other_fid, "o1.jpg", "image", 1);

        // 'all' scope counts all 6 images (4 already scanned: statuses 1,2,3,1)
        assert_eq!(get_face_scan_scope_counts(&conn, "all", None).unwrap(), (4, 6));
        // 'folder' scope for parent includes child subfolder (3 already scanned: statuses 1,2,3 out of 4 images)
        assert_eq!(
            get_face_scan_scope_counts(&conn, "folder", Some(parent_fid)).unwrap(),
            (3, 4)
        );
        // 'folder' scope for child only (2 already scanned out of 2 images)
        assert_eq!(
            get_face_scan_scope_counts(&conn, "folder", Some(child_fid)).unwrap(),
            (2, 2)
        );
        // 'folder' scope for other only (1 already scanned out of 2 images)
        assert_eq!(
            get_face_scan_scope_counts(&conn, "folder", Some(other_fid)).unwrap(),
            (1, 2)
        );
    }

    #[test]
    fn batch_set_media_favorite_updates_chunks_and_preserves_others() {
        let conn = setup_mem_db();
        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\FavTest', 'FavTest', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'FavTest', 'C:\\\\FavTest')",
            params![rid],
        )
        .unwrap();
        let rfid = conn.last_insert_rowid();
        let mut ids = Vec::new();
        for i in 0..5 {
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, is_favorite, updated_at)
                 VALUES (?1, ?2, ?3, '.jpg', 'image', 100, 100, 0, '2026-01-01')",
                params![rfid, format!("C:\\FavTest\\{}.jpg", i), format!("{}.jpg", i)],
            )
            .unwrap();
            ids.push(conn.last_insert_rowid());
        }

        // Empty slice is a safe no-op
        assert_eq!(batch_set_media_favorite(&conn, &[], true).unwrap(), 0);

        // Favorite first 3 items (including duplicate ID safely handled by IN)
        let n = batch_set_media_favorite(&conn, &[ids[0], ids[1], ids[2], ids[0]], true).unwrap();
        assert_eq!(n, 3);
        let fav_cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_items WHERE is_favorite = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fav_cnt, 3);

        // Unfavorite subset
        let n2 = batch_set_media_favorite(&conn, &[ids[1], ids[2]], false).unwrap();
        assert_eq!(n2, 2);
        let fav_remaining: i64 = conn
            .query_row("SELECT id FROM media_items WHERE is_favorite = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fav_remaining, ids[0]);
    }

    #[test]
    fn albums_crud_cascades_and_person_favorite() {
        let conn = setup_mem_db();

        // Verify idx_media_taken_mmdd expression index exists
        let has_mmdd_idx: i64 = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_media_taken_mmdd')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has_mmdd_idx, 1);

        // Verify Migration v4 composite & partial indexes exist (and do not include embedding BLOB)
        for idx_name in [
            "idx_faces_person_ignored_conf",
            "idx_faces_person_ignored_media",
            "idx_faces_unassigned_auto",
        ] {
            let sql_opt: Option<String> = conn
                .query_row(
                    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?1",
                    params![idx_name],
                    |r| r.get(0),
                )
                .optional()
                .unwrap();
            let sql = sql_opt.unwrap_or_else(|| panic!("missing index {}", idx_name));
            assert!(!sql.to_lowercase().contains("embedding"), "index {} must not contain embedding BLOB", idx_name);
        }

        conn.execute(
            "INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Lib', 'Lib', '2026-01-01')",
            [],
        )
        .unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'F', 'C:\\\\Lib\\\\F')",
            params![rid],
        )
        .unwrap();
        let fid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, 'C:\\\\Lib\\\\F\\\\a.jpg', 'a.jpg', '.jpg', 'image', 100, 111, '2025-12-31T10:00:00', '2026-01-01')",
            params![fid],
        )
        .unwrap();
        let m1 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, taken_at, updated_at)
             VALUES (?1, 'C:\\\\Lib\\\\F\\\\b.jpg', 'b.jpg', '.jpg', 'image', 200, 222, '2025-12-30T10:00:00', '2026-01-01')",
            params![fid],
        )
        .unwrap();
        let m2 = conn.last_insert_rowid();

        // Name validation
        assert!(create_album(&conn, "   ", None).unwrap_err().starts_with("ERR_ALBUM_NAME_EMPTY"));
        let long_name = "a".repeat(121);
        assert!(create_album(&conn, &long_name, None).unwrap_err().starts_with("ERR_ALBUM_NAME_TOO_LONG"));

        // Create album with initial media (duplicate ignored)
        let alb = create_album(&conn, "  Kyoto 2026  ", Some(vec![m1, m1])).unwrap();
        assert_eq!(alb.name, "Kyoto 2026");
        assert_eq!(alb.item_count, 1);
        assert!(alb.cover_media_id.is_none());
        assert!(alb.cover_thumb_url.as_deref().unwrap().contains(&format!("/thumb/{}", m1)));

        // Add duplicate m1 and new m2 -> only 1 actually inserted
        assert_eq!(add_media_to_album(&conn, alb.id, &[m1, m2]).unwrap(), 1);
        assert_eq!(list_media_albums(&conn, m2).unwrap(), vec![alb.id]);

        // Set explicit cover: reject non-member, accept member
        assert!(set_album_cover(&conn, alb.id, Some(99999)).unwrap_err().starts_with("ERR_ALBUM_COVER_NOT_MEMBER"));
        let alb_cov = set_album_cover(&conn, alb.id, Some(m2)).unwrap();
        assert_eq!(alb_cov.cover_media_id, Some(m2));
        assert!(alb_cov.cover_thumb_url.as_deref().unwrap().contains(&format!("/thumb/{}", m2)));

        // Ordered media lookup skips missing IDs
        let ordered = get_media_items_by_ids_ordered(&conn, &[m2, 99999, m1]).unwrap();
        assert_eq!(ordered.iter().map(|m| m.id).collect::<Vec<_>>(), vec![m2, m1]);

        // Remove cover media clears cover_media_id to NULL while keeping m1
        assert_eq!(remove_media_from_album(&conn, alb.id, &[m2]).unwrap(), 1);
        let alb_after_rm = get_album_by_id(&conn, alb.id).unwrap().unwrap();
        assert_eq!(alb_after_rm.cover_media_id, None);
        assert_eq!(alb_after_rm.item_count, 1);

        // Deleting media item cascades album_items & clears cover_media_id
        set_album_cover(&conn, alb.id, Some(m1)).unwrap();
        conn.execute("DELETE FROM media_items WHERE id = ?1", params![m1]).unwrap();
        let alb_after_del_media = get_album_by_id(&conn, alb.id).unwrap().unwrap();
        assert_eq!(alb_after_del_media.cover_media_id, None);
        assert_eq!(alb_after_del_media.item_count, 0);

        // Rename & delete album never removes media_items
        let renamed = rename_album(&conn, alb.id, "Renamed").unwrap();
        assert_eq!(renamed.name, "Renamed");
        assert_eq!(list_albums(&conn).unwrap().len(), 1);
        delete_album(&conn, alb.id).unwrap();
        assert!(list_albums(&conn).unwrap().is_empty());
        let m2_exists: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_items WHERE id = ?1", params![m2], |r| r.get(0))
            .unwrap();
        assert_eq!(m2_exists, 1);

        // Person favorite flag
        conn.execute(
            "INSERT INTO persons (name, is_unnamed, is_hidden, created_at) VALUES ('Alice', 0, 0, '2026-01-01')",
            [],
        )
        .unwrap();
        let pid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, is_ignored) VALUES (?1, ?2, '{}', 0.9, 0)",
            params![m2, pid],
        )
        .unwrap();
        assert!(!get_person_by_id(&conn, pid).unwrap().unwrap().is_favorite);
        set_person_favorite(&conn, pid, true).unwrap();
        assert!(get_person_by_id(&conn, pid).unwrap().unwrap().is_favorite);
        assert!(list_persons(&conn, false).unwrap()[0].is_favorite);
    }
}

pub fn set_person_favorite(
    conn: &Connection,
    person_id: i64,
    is_favorite: bool,
) -> Result<(), String> {
    conn.execute(
        "UPDATE persons SET is_favorite = ?2 WHERE id = ?1",
        params![person_id, if is_favorite { 1 } else { 0 }],
    )
    .map_err(|e| format!("Failed to update person favorite flag: {}", e))?;
    Ok(())
}

fn validate_album_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("ERR_ALBUM_NAME_EMPTY: 相簿名稱不可為空".to_string());
    }
    if trimmed.chars().count() > 120 {
        return Err("ERR_ALBUM_NAME_TOO_LONG: 相簿名稱不可超過 120 個字元".to_string());
    }
    Ok(trimmed.to_string())
}

fn map_album_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AlbumDto> {
    let id: i64 = row.get(0)?;
    let name: String = row.get(1)?;
    let cover_media_id: Option<i64> = row.get(2)?;
    let effective_cover_id: Option<i64> = row.get(3)?;
    let effective_cover_mtime: Option<i64> = row.get(4)?;
    let item_count: i64 = row.get(5)?;
    let created_at: String = row.get(6)?;
    let updated_at: String = row.get(7)?;
    let cover_thumb_url = effective_cover_id.map(|mid| {
        let v = effective_cover_mtime.unwrap_or(0);
        format!("bicasa://thumb/{}?size=384&v={}", mid, v)
    });
    Ok(AlbumDto {
        id,
        name,
        cover_media_id,
        cover_thumb_url,
        item_count,
        created_at,
        updated_at,
    })
}

const ALBUM_SELECT_SQL: &str = "
    SELECT a.id, a.name, a.cover_media_id,
           COALESCE(
               (SELECT m_exp.id FROM album_items ai_exp JOIN media_items m_exp ON m_exp.id = ai_exp.media_id
                WHERE ai_exp.album_id = a.id AND ai_exp.media_id = a.cover_media_id LIMIT 1),
               (SELECT m_first.id FROM album_items ai_first JOIN media_items m_first ON m_first.id = ai_first.media_id
                WHERE ai_first.album_id = a.id ORDER BY ai_first.sort_order ASC, ai_first.added_at ASC, ai_first.media_id ASC LIMIT 1)
           ) AS effective_cover_id,
           COALESCE(
               (SELECT m_exp.mtime FROM album_items ai_exp JOIN media_items m_exp ON m_exp.id = ai_exp.media_id
                WHERE ai_exp.album_id = a.id AND ai_exp.media_id = a.cover_media_id LIMIT 1),
               (SELECT m_first.mtime FROM album_items ai_first JOIN media_items m_first ON m_first.id = ai_first.media_id
                WHERE ai_first.album_id = a.id ORDER BY ai_first.sort_order ASC, ai_first.added_at ASC, ai_first.media_id ASC LIMIT 1)
           ) AS effective_cover_mtime,
           (SELECT COUNT(*) FROM album_items ai_cnt WHERE ai_cnt.album_id = a.id) AS item_count,
           a.created_at,
           a.updated_at
    FROM albums a
";

pub fn list_albums(conn: &Connection) -> Result<Vec<AlbumDto>, String> {
    let sql = format!("{} ORDER BY a.updated_at DESC, a.id DESC", ALBUM_SELECT_SQL);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to prepare list_albums: {}", e))?;
    let iter = stmt
        .query_map([], map_album_row)
        .map_err(|e| format!("Failed to query list_albums: {}", e))?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn get_album_by_id(conn: &Connection, album_id: i64) -> Result<Option<AlbumDto>, String> {
    let sql = format!("{} WHERE a.id = ?1", ALBUM_SELECT_SQL);
    conn.query_row(&sql, params![album_id], map_album_row)
        .optional()
        .map_err(|e| format!("Failed to load album {}: {}", album_id, e))
}

pub fn create_album(
    conn: &Connection,
    name: &str,
    initial_media_ids: Option<Vec<i64>>,
) -> Result<AlbumDto, String> {
    let clean_name = validate_album_name(name)?;
    let now = now_iso();
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin create_album transaction: {}", e))?;
    let tx_res = (|| -> Result<i64, String> {
        conn.execute(
            "INSERT INTO albums (name, cover_media_id, created_at, updated_at) VALUES (?1, NULL, ?2, ?2)",
            params![clean_name, now],
        )
        .map_err(|e| format!("Failed to insert album: {}", e))?;
        let album_id = conn.last_insert_rowid();
        if let Some(media_ids) = initial_media_ids {
            let mut order = 0i64;
            for mid in media_ids {
                let inserted = conn
                    .execute(
                        "INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at)
                         SELECT ?1, id, ?3, ?4 FROM media_items WHERE id = ?2",
                        params![album_id, mid, order, now],
                    )
                    .map_err(|e| format!("Failed to add initial media to album: {}", e))?;
                if inserted > 0 {
                    order += 1;
                }
            }
        }
        Ok(album_id)
    })();
    match tx_res {
        Ok(album_id) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("Failed to commit create_album: {}", e))?;
            get_album_by_id(conn, album_id)?
                .ok_or_else(|| "ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string())
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

pub fn rename_album(conn: &Connection, album_id: i64, name: &str) -> Result<AlbumDto, String> {
    let clean_name = validate_album_name(name)?;
    let now = now_iso();
    let updated = conn
        .execute(
            "UPDATE albums SET name = ?2, updated_at = ?3 WHERE id = ?1",
            params![album_id, clean_name, now],
        )
        .map_err(|e| format!("Failed to rename album {}: {}", album_id, e))?;
    if updated == 0 {
        return Err("ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string());
    }
    get_album_by_id(conn, album_id)?
        .ok_or_else(|| "ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string())
}

pub fn delete_album(conn: &Connection, album_id: i64) -> Result<(), String> {
    let deleted = conn
        .execute("DELETE FROM albums WHERE id = ?1", params![album_id])
        .map_err(|e| format!("Failed to delete album {}: {}", album_id, e))?;
    if deleted == 0 {
        return Err("ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string());
    }
    Ok(())
}

pub fn set_album_cover(
    conn: &Connection,
    album_id: i64,
    media_id: Option<i64>,
) -> Result<AlbumDto, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM albums WHERE id = ?1)",
            params![album_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string());
    }
    if let Some(mid) = media_id {
        let in_album: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM album_items WHERE album_id = ?1 AND media_id = ?2)",
                params![album_id, mid],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !in_album {
            return Err("ERR_ALBUM_COVER_NOT_MEMBER: 指定的封面照片不在此相簿內".to_string());
        }
    }
    let now = now_iso();
    conn.execute(
        "UPDATE albums SET cover_media_id = ?2, updated_at = ?3 WHERE id = ?1",
        params![album_id, media_id, now],
    )
    .map_err(|e| format!("Failed to set album cover: {}", e))?;
    get_album_by_id(conn, album_id)?
        .ok_or_else(|| "ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string())
}

pub fn add_media_to_album(
    conn: &Connection,
    album_id: i64,
    media_ids: &[i64],
) -> Result<usize, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM albums WHERE id = ?1)",
            params![album_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("ERR_ALBUM_NOT_FOUND: 找不到相簿".to_string());
    }
    if media_ids.is_empty() {
        return Ok(0);
    }
    let now = now_iso();
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin add_media_to_album transaction: {}", e))?;
    let tx_res = (|| -> Result<usize, String> {
        let mut next_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM album_items WHERE album_id = ?1",
                params![album_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut added = 0usize;
        for &mid in media_ids {
            let n = conn
                .execute(
                    "INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at)
                     SELECT ?1, id, ?3, ?4 FROM media_items WHERE id = ?2",
                    params![album_id, mid, next_order, now],
                )
                .map_err(|e| format!("Failed to add media {} to album {}: {}", mid, album_id, e))?;
            if n > 0 {
                added += n;
                next_order += 1;
            }
        }
        if added > 0 {
            conn.execute(
                "UPDATE albums SET updated_at = ?2 WHERE id = ?1",
                params![album_id, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(added)
    })();
    match tx_res {
        Ok(added) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("Failed to commit add_media_to_album: {}", e))?;
            Ok(added)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

pub fn remove_media_from_album(
    conn: &Connection,
    album_id: i64,
    media_ids: &[i64],
) -> Result<usize, String> {
    if media_ids.is_empty() {
        return Ok(0);
    }
    let now = now_iso();
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin remove_media_from_album transaction: {}", e))?;
    let tx_res = (|| -> Result<usize, String> {
        let mut removed = 0usize;
        for &mid in media_ids {
            let n = conn
                .execute(
                    "DELETE FROM album_items WHERE album_id = ?1 AND media_id = ?2",
                    params![album_id, mid],
                )
                .map_err(|e| e.to_string())?;
            removed += n;
        }
        if removed > 0 {
            let current_cover: Option<i64> = conn
                .query_row(
                    "SELECT cover_media_id FROM albums WHERE id = ?1",
                    params![album_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();
            if let Some(cov) = current_cover {
                if media_ids.contains(&cov) {
                    conn.execute(
                        "UPDATE albums SET cover_media_id = NULL, updated_at = ?2 WHERE id = ?1",
                        params![album_id, now],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    conn.execute(
                        "UPDATE albums SET updated_at = ?2 WHERE id = ?1",
                        params![album_id, now],
                    )
                    .map_err(|e| e.to_string())?;
                }
            } else {
                conn.execute(
                    "UPDATE albums SET updated_at = ?2 WHERE id = ?1",
                    params![album_id, now],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(removed)
    })();
    match tx_res {
        Ok(removed) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("Failed to commit remove_media_from_album: {}", e))?;
            Ok(removed)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

pub fn list_album_media(
    conn: &Connection,
    album_id: i64,
    sort: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<MediaItemDto>, String> {
    let order = match sort {
        Some("manual") | Some("added-asc") => "ai.sort_order ASC, ai.added_at ASC, m.id ASC",
        Some("added-desc") => "ai.added_at DESC, m.id DESC",
        Some(other) => order_clause(other),
        None => order_clause("date-desc"),
    };
    let lim = limit.unwrap_or(5000).clamp(1, 20000);
    let off = offset.unwrap_or(0).max(0);
    let sql = format!(
        "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                r.steps_json, m.face_scan_status
         FROM album_items ai
         JOIN media_items m ON m.id = ai.media_id
         LEFT JOIN edit_recipes r ON r.media_id = m.id
         WHERE ai.album_id = ?1
         ORDER BY {}
         LIMIT ?2 OFFSET ?3",
        order
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to prepare list_album_media: {}", e))?;
    let iter = stmt
        .query_map(params![album_id, lim, off], map_media_row)
        .map_err(|e| format!("Failed to query list_album_media: {}", e))?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn list_media_albums(conn: &Connection, media_id: i64) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare("SELECT album_id FROM album_items WHERE media_id = ?1 ORDER BY album_id ASC")
        .map_err(|e| format!("Failed to prepare list_media_albums: {}", e))?;
    let iter = stmt
        .query_map(params![media_id], |r| r.get::<_, i64>(0))
        .map_err(|e| format!("Failed to query list_media_albums: {}", e))?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn get_media_items_by_ids_ordered(
    conn: &Connection,
    media_ids: &[i64],
) -> Result<Vec<MediaItemDto>, String> {
    if media_ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut by_id: std::collections::HashMap<i64, MediaItemDto> =
        std::collections::HashMap::with_capacity(media_ids.len());
    for chunk in media_ids.chunks(500) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                    m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                    m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                    r.steps_json, m.face_scan_status
             FROM media_items m
             LEFT JOIN edit_recipes r ON r.media_id = m.id
             WHERE m.id IN ({})",
            placeholders
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Failed to prepare get_media_items_by_ids_ordered: {}", e))?;
        let params_iter = chunk.iter().map(|&id| rusqlite::types::Value::Integer(id));
        let iter = stmt
            .query_map(rusqlite::params_from_iter(params_iter), map_media_row)
            .map_err(|e| format!("Failed to query get_media_items_by_ids_ordered: {}", e))?;
        for row in iter {
            let item = row.map_err(|e| e.to_string())?;
            by_id.insert(item.id, item);
        }
    }
    let mut ordered: Vec<MediaItemDto> = Vec::with_capacity(media_ids.len());
    for &id in media_ids {
        if let Some(item) = by_id.remove(&id) {
            ordered.push(item);
        }
    }
    Ok(ordered)
}

pub fn get_folder_ancestors(
    conn: &Connection,
    folder_id: i64,
) -> Result<Vec<FolderAncestorDto>, String> {
    let mut stmt = conn
        .prepare(
            "WITH RECURSIVE anc(id, parent_id, name, full_path, depth) AS (
                 SELECT id, parent_id, name, full_path, 0
                 FROM folders
                 WHERE id = ?1
                 UNION ALL
                 SELECT f.id, f.parent_id, f.name, f.full_path, a.depth + 1
                 FROM folders f
                 JOIN anc a ON f.id = a.parent_id
                 WHERE a.depth < 64
             )
             SELECT id, parent_id, name, full_path
             FROM anc
             ORDER BY depth DESC",
        )
        .map_err(|e| format!("Failed to prepare get_folder_ancestors: {}", e))?;

    let iter = stmt
        .query_map(params![folder_id], |row| {
            Ok(FolderAncestorDto {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
                full_path: row.get(3)?,
            })
        })
        .map_err(|e| format!("Failed to query get_folder_ancestors: {}", e))?;

    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}
