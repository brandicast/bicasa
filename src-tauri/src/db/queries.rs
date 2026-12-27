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

    // Delete associated FTS rows first
    conn.execute(
        "DELETE FROM media_fts WHERE CAST(media_id AS INTEGER) IN (
            SELECT m.id FROM media_items m JOIN folders f ON m.folder_id = f.id WHERE f.root_id = ?1
        )",
        params![root_id],
    )
    .map_err(|e| format!("Failed to clean media_fts for root: {}", e))?;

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
        "date-asc" => "COALESCE(m.taken_at, '') ASC, m.filename ASC",
        "name-asc" => "m.filename COLLATE NOCASE ASC",
        "size-desc" => "m.size DESC, m.filename ASC",
        _ => "COALESCE(m.taken_at, '') DESC, m.filename ASC",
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
                                r.steps_json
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

    // Build prefix-safe FTS5 query tokens, plus fallback LIKE for CJK substrings
    let like_pattern = format!("%{}%", cleaned);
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
                        r.steps_json
                 FROM media_fts
                 JOIN media_items m ON m.id = CAST(media_fts.media_id AS INTEGER)
                 LEFT JOIN edit_recipes r ON r.media_id = m.id
                 WHERE media_fts MATCH ?1
                 ORDER BY rank, COALESCE(m.taken_at, '') DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;

        let results: Vec<MediaItemDto> = match stmt.query_map(params![fts_query, limit], map_media_row) {
            Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
            Err(_) => Vec::new(),
        };
        if !results.is_empty() {
            return Ok(results);
        }
    }

    // Fallback substring LIKE (especially helpful for CJK multi-character paths like 旅遊照片 or 1963)
    let mut stmt = conn
        .prepare(
            "SELECT m.id, m.folder_id, m.full_path, m.filename, m.ext, m.media_type,
                    m.decoder_plugin_id, m.size, m.mtime, m.width, m.height,
                    m.duration_ms, m.taken_at, m.exif_json, m.is_favorite,
                    r.steps_json
             FROM media_items m
             LEFT JOIN edit_recipes r ON r.media_id = m.id
             WHERE m.filename LIKE ?1
                OR m.full_path LIKE ?1
                OR COALESCE(m.taken_at, '') LIKE ?1
                OR COALESCE(m.exif_json, '') LIKE ?1
             ORDER BY COALESCE(m.taken_at, '') DESC
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;

    let iter = stmt
        .query_map(params![like_pattern, limit], map_media_row)
        .map_err(|e| e.to_string())?;
    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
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
    pub bbox: FaceBboxDto,
    pub confidence: f32,
    pub thumb_path: Option<String>,
    pub model_profile: Option<String>,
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
            "SELECT id, media_id, person_id, bbox_json, confidence, thumb_path, model_profile
             FROM faces
             WHERE media_id = ?1 AND is_ignored = 0
             ORDER BY confidence DESC, id ASC",
        )
        .map_err(|e| format!("Failed to prepare list_media_faces: {}", e))?;

    let iter = stmt
        .query_map(params![media_id], |row| {
            let bbox_json: String = row.get(3)?;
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
                bbox,
                confidence: row.get(4)?,
                thumb_path: row.get(5)?,
                model_profile: row.get(6)?,
            })
        })
        .map_err(|e| format!("Failed to query list_media_faces: {}", e))?;

    iter.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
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
        assert_eq!(ver, 2);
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
        assert_eq!(ver, 2);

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
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_faces_ignored'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(idx_count, 1);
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
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'sunset.jpg', ?2, '', '', '')",
            params![mid.to_string(), dir.to_string_lossy().to_string()],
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
