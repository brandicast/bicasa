//! Single gateway module for all `media_fts` mutations and relocation metadata captures.
//!
//! Stage 4A2 uses `media_fts_map(media_id, fts_rowid)` so every delete and metadata capture
//! addresses `media_fts` directly by its native B-tree `rowid` (`O(log N)`), completely
//! eliminating full-table scans on the `UNINDEXED` `media_id` column.

use std::collections::HashMap;

use rusqlite::{params, types::Value, Connection};

const FTS_CHUNK_SIZE: usize = 500;

/// Fast `O(log N)` B-tree tail self-heal: compares `MAX(id)` on `media_fts_docsize` (true PK)
/// against `MAX(fts_rowid)` on `media_fts_map` (`idx_fts_map_rowid`).
/// Intended to run once on startup inside `schema::run_migrations`.
pub fn ensure_fts_map_caught_up(conn: &Connection) -> Result<usize, String> {
    let fts_max: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(id), 0) FROM media_fts_docsize",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("查詢搜尋索引尾端失敗：{}", e))?;
    let map_max: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(fts_rowid), 0) FROM media_fts_map",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("查詢搜尋對照表尾端失敗：{}", e))?;

    if fts_max <= map_max {
        return Ok(0);
    }

    let pending: Vec<(i64, i64)> = {
        let mut stmt = conn
            .prepare("SELECT rowid, media_id FROM media_fts WHERE rowid > ?1")
            .map_err(|e| format!("準備補齊搜尋對照表失敗：{}", e))?;
        let rows = stmt
            .query_map(params![map_max], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| format!("讀取待補齊搜尋對照表失敗：{}", e))?;
        rows.filter_map(|r| r.ok())
            .filter_map(|(rowid, mid_raw)| {
                let mid = mid_raw.trim().parse::<i64>().ok()?;
                if mid > 0 {
                    Some((mid, rowid))
                } else {
                    None
                }
            })
            .collect()
    };

    if pending.is_empty() {
        return Ok(0);
    }

    let mut stmt = conn
        .prepare("INSERT OR IGNORE INTO media_fts_map (media_id, fts_rowid) VALUES (?1, ?2)")
        .map_err(|e| format!("準備寫入搜尋對照表失敗：{}", e))?;
    for (mid, fts_rowid) in &pending {
        stmt.execute(params![mid, fts_rowid])
            .map_err(|e| format!("補齊搜尋對照表失敗：{}", e))?;
    }
    Ok(pending.len())
}

/// Inserts a single `media_fts` row for `media_id` and records its `rowid` in `media_fts_map`.
pub fn insert_fts_row(
    conn: &Connection,
    media_id: i64,
    filename: &str,
    folder_path: &str,
    camera_model: &str,
    tags_text: &str,
    ai_caption: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            media_id.to_string(),
            filename,
            folder_path,
            camera_model,
            tags_text,
            ai_caption
        ],
    )
    .map_err(|e| format!("寫入搜尋索引失敗：{}", e))?;
    let fts_rowid = conn.last_insert_rowid();
    conn.execute(
        "INSERT OR IGNORE INTO media_fts_map (media_id, fts_rowid) VALUES (?1, ?2)",
        params![media_id, fts_rowid],
    )
    .map_err(|e| format!("寫入搜尋對照表失敗：{}", e))?;
    Ok(())
}

fn delete_fts_rows_and_map_by_media_ids(
    conn: &Connection,
    media_ids: &[i64],
) -> Result<(), String> {
    if media_ids.is_empty() {
        return Ok(());
    }

    // 1. Resolve `fts_rowid` list via `idx_fts_map_media`
    let mut rowids: Vec<i64> = Vec::with_capacity(media_ids.len());
    for chunk in media_ids.chunks(FTS_CHUNK_SIZE) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT fts_rowid FROM media_fts_map WHERE media_id IN ({})",
            placeholders
        );
        let params_iter = chunk.iter().map(|&id| Value::Integer(id));
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map(rusqlite::params_from_iter(params_iter), |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        for rid in iter.flatten() {
            rowids.push(rid);
        }
    }

    // 2. Delete from `media_fts` directly by native B-tree `rowid` PK (O(log N))
    for chunk in rowids.chunks(FTS_CHUNK_SIZE) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("DELETE FROM media_fts WHERE rowid IN ({})", placeholders);
        let params_iter = chunk.iter().map(|&rid| Value::Integer(rid));
        conn.execute(&sql, rusqlite::params_from_iter(params_iter))
            .map_err(|e| format!("批次清除搜尋索引失敗：{}", e))?;
    }

    // 3. Delete corresponding rows from `media_fts_map` via `idx_fts_map_media`
    for chunk in media_ids.chunks(FTS_CHUNK_SIZE) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "DELETE FROM media_fts_map WHERE media_id IN ({})",
            placeholders
        );
        let params_iter = chunk.iter().map(|&id| Value::Integer(id));
        conn.execute(&sql, rusqlite::params_from_iter(params_iter))
            .map_err(|e| format!("批次清除搜尋對照表失敗：{}", e))?;
    }

    Ok(())
}

/// Deletes `media_fts` rows matching `media_ids` via `media_fts_map` (`rowid IN (...)` chunks ≤ 500).
pub fn delete_fts_by_media_ids(conn: &Connection, media_ids: &[i64]) -> Result<(), String> {
    if media_ids.is_empty() {
        return Ok(());
    }
    delete_fts_rows_and_map_by_media_ids(conn, media_ids)
}

/// Deletes all `media_fts` rows belonging to `folder_id` and its nested subfolders.
pub fn delete_fts_for_folder_subtree(conn: &Connection, folder_id: i64) -> Result<(), String> {
    let media_ids: Vec<i64> = {
        let mut stmt = conn
            .prepare(
                "WITH RECURSIVE sub(id) AS (
                    SELECT ?1
                    UNION ALL
                    SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                 )
                 SELECT id FROM media_items WHERE folder_id IN (SELECT id FROM sub)",
            )
            .map_err(|e| format!("查詢子資料夾媒體清單失敗：{}", e))?;
        let iter = stmt
            .query_map(params![folder_id], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("讀取子資料夾媒體清單失敗：{}", e))?;
        iter.filter_map(|r| r.ok()).collect()
    };
    delete_fts_rows_and_map_by_media_ids(conn, &media_ids)
}

/// Deletes all `media_fts` rows belonging to `root_id`.
pub fn delete_fts_for_root(conn: &Connection, root_id: i64) -> Result<(), String> {
    let media_ids: Vec<i64> = {
        let mut stmt = conn
            .prepare(
                "SELECT m.id
                 FROM media_items m
                 JOIN folders f ON m.folder_id = f.id
                 WHERE f.root_id = ?1",
            )
            .map_err(|e| format!("查詢圖庫媒體清單失敗：{}", e))?;
        let iter = stmt
            .query_map(params![root_id], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("讀取圖庫媒體清單失敗：{}", e))?;
        iter.filter_map(|r| r.ok()).collect()
    };
    delete_fts_rows_and_map_by_media_ids(conn, &media_ids)
}

/// Captures `(camera_model, tags_text, ai_caption)` extras for all media under `root_id`
/// via `media_fts_map` (`rowid` join) before rebuilding `media_fts` rows during root relocation.
pub fn capture_fts_extras_for_root(
    conn: &Connection,
    root_id: i64,
) -> Result<HashMap<i64, (String, String, String)>, String> {
    let mut fts_extras: HashMap<i64, (String, String, String)> = HashMap::new();
    let mut stmt = conn
        .prepare(
            "SELECT fm.media_id, fts.camera_model, fts.tags_text, fts.ai_caption
             FROM media_items m
             JOIN folders f ON f.id = m.folder_id
             JOIN media_fts_map fm ON fm.media_id = m.id
             JOIN media_fts fts ON fts.rowid = fm.fts_rowid
             WHERE f.root_id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let iter = stmt
        .query_map(params![root_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                (
                    r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                ),
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in iter.flatten() {
        fts_extras.insert(row.0, row.1);
    }
    Ok(fts_extras)
}

/// Captures `(camera_model, tags_text, ai_caption)` extras for all media under `folder_id`
/// (recursively) via `media_fts_map` (`rowid` join) before rebuilding `media_fts` rows during relocation.
pub fn capture_fts_extras_for_subtree(
    conn: &Connection,
    folder_id: i64,
) -> Result<HashMap<i64, (String, String, String)>, String> {
    let mut fts_extras: HashMap<i64, (String, String, String)> = HashMap::new();
    let mut stmt = conn
        .prepare(
            "WITH RECURSIVE sub(id) AS (
                SELECT ?1
                UNION ALL
                SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
             )
             SELECT fm.media_id, fts.camera_model, fts.tags_text, fts.ai_caption
             FROM media_items m
             JOIN media_fts_map fm ON fm.media_id = m.id
             JOIN media_fts fts ON fts.rowid = fm.fts_rowid
             WHERE m.folder_id IN (SELECT id FROM sub)",
        )
        .map_err(|e| e.to_string())?;
    let iter = stmt
        .query_map(params![folder_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                (
                    r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                ),
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in iter.flatten() {
        fts_extras.insert(row.0, row.1);
    }
    Ok(fts_extras)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema;
    use std::path::{Path, PathBuf};

    fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_rs_files(&path, out);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    fn strip_test_module(content: &str) -> &str {
        if let Some(pos) = content.find("#[cfg(test)]") {
            let tail = &content[pos..];
            if tail.contains("mod tests") {
                return &content[..pos];
            }
        }
        content
    }

    fn strip_line_comments_preserving_lines(src: &str) -> Vec<String> {
        src.lines()
            .map(|line| {
                let trimmed = line.trim_start();
                if trimmed.starts_with("//") {
                    String::new()
                } else {
                    line.to_string()
                }
            })
            .collect()
    }

    fn setup_v5_mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        schema::run_migrations(&conn).unwrap();
        conn
    }

    /// Automated Architecture Guard #1:
    /// All production `INSERT/UPDATE/DELETE` mutations on `media_fts` must flow through `db::fts_store`.
    #[test]
    fn arch_guard_fts_single_gateway() {
        let src_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        collect_rs_files(&src_root, &mut files);
        assert!(!files.is_empty(), "Expected Rust source files under {}", src_root.display());

        let mut violations: Vec<String> = Vec::new();
        for file in files {
            let rel = file
                .strip_prefix(&src_root)
                .unwrap_or(&file)
                .to_string_lossy()
                .replace('\\', "/");
            if rel == "db/fts_store.rs" || rel == "db/schema.rs" {
                continue;
            }
            let raw = std::fs::read_to_string(&file).expect("read rs file");
            let prod = strip_test_module(&raw);
            for (idx, line) in strip_line_comments_preserving_lines(prod).iter().enumerate() {
                let upper = line.to_ascii_uppercase();
                let compact = upper.split_whitespace().collect::<Vec<_>>().join(" ");
                if compact.contains("INSERT INTO MEDIA_FTS")
                    || compact.contains("DELETE FROM MEDIA_FTS")
                    || compact.contains("UPDATE MEDIA_FTS")
                {
                    violations.push(format!("{}:{}: {}", rel, idx + 1, line.trim()));
                }
            }
        }

        assert!(
            violations.is_empty(),
            "Direct media_fts mutation outside db/fts_store.rs detected:\n{}",
            violations.join("\n")
        );
    }

    /// Automated Architecture Guard #3:
    /// Forbids unindexed `WHERE media_id` or `CAST(media_id` predicates on `media_fts`
    /// outside `db/schema.rs` migration backfill (and permits only `search_media_fts`'s
    /// `JOIN media_items m ON m.id = CAST(media_fts.media_id AS INTEGER)` on `MATCH` top-K).
    #[test]
    fn arch_guard_no_unindexed_fts_predicates() {
        let src_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        collect_rs_files(&src_root, &mut files);

        let mut violations: Vec<String> = Vec::new();
        for file in files {
            let rel = file
                .strip_prefix(&src_root)
                .unwrap_or(&file)
                .to_string_lossy()
                .replace('\\', "/");
            if rel == "db/schema.rs" {
                continue;
            }
            let raw = std::fs::read_to_string(&file).expect("read rs file");
            let prod = strip_test_module(&raw);
            for (idx, line) in strip_line_comments_preserving_lines(prod).iter().enumerate() {
                let upper = line.to_ascii_uppercase();
                let compact = upper.split_whitespace().collect::<Vec<_>>().join(" ");
                let without_map = compact.replace("MEDIA_FTS_MAP", "");
                if without_map.contains("WHERE MEDIA_ID") && without_map.contains("MEDIA_FTS") {
                    violations.push(format!("{}:{}: {}", rel, idx + 1, line.trim()));
                } else if compact.contains("CAST(MEDIA_ID") {
                    violations.push(format!("{}:{}: {}", rel, idx + 1, line.trim()));
                }
            }
        }

        assert!(
            violations.is_empty(),
            "Unindexed media_fts predicate detected:\n{}",
            violations.join("\n")
        );
    }

    #[test]
    fn fts_map_lifecycle_duplicates_downgrade_heal_and_query_plan() {
        let conn = setup_v5_mem_db();
        let ver: i64 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0)).unwrap();
        assert_eq!(ver, 6);

        // Seed root -> parent folder -> child folder -> 3 media rows
        conn.execute("INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\Lib', 'Lib', '2026-01-01')", []).unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute("INSERT INTO folders (root_id, parent_id, name, full_path, dir_mtime) VALUES (?1, NULL, 'Lib', 'C:\\\\Lib', 1700000000)", params![rid]).unwrap();
        let root_fid = conn.last_insert_rowid();
        conn.execute("INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, 'Sub', 'C:\\\\Lib\\\\Sub')", params![rid, root_fid]).unwrap();
        let sub_fid = conn.last_insert_rowid();

        conn.execute("INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at) VALUES (?1, 'C:\\\\Lib\\\\a.jpg', 'a.jpg', '.jpg', 'image', 100, 100, '2026-01-01')", params![root_fid]).unwrap();
        let m1 = conn.last_insert_rowid();
        conn.execute("INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at) VALUES (?1, 'C:\\\\Lib\\\\Sub\\\\b.jpg', 'b.jpg', '.jpg', 'image', 100, 100, '2026-01-01')", params![sub_fid]).unwrap();
        let m2 = conn.last_insert_rowid();
        conn.execute("INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at) VALUES (?1, 'C:\\\\Lib\\\\c.jpg', 'c.jpg', '.jpg', 'image', 100, 100, '2026-01-01')", params![root_fid]).unwrap();
        let m3 = conn.last_insert_rowid();

        // Insert including duplicate media_id rows (must NOT fail PK (media_id, fts_rowid))
        insert_fts_row(&conn, m1, "a.jpg", "C:\\Lib", "Sony", "beach", "sunset").unwrap();
        insert_fts_row(&conn, m1, "a.jpg", "C:\\Lib", "SonyA7", "beach", "sunset").unwrap();
        insert_fts_row(&conn, m2, "b.jpg", "C:\\Lib\\Sub", "Canon", "cat", "").unwrap();
        insert_fts_row(&conn, m3, "c.jpg", "C:\\Lib", "Fuji", "", "").unwrap();

        let map_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_fts_map", [], |r| r.get(0)).unwrap();
        assert_eq!(map_cnt, 4);

        // Capture extras via rowid join
        let root_extras = capture_fts_extras_for_root(&conn, rid).unwrap();
        assert_eq!(root_extras.len(), 3);
        assert_eq!(root_extras.get(&m2).unwrap().0, "Canon");
        let sub_extras = capture_fts_extras_for_subtree(&conn, sub_fid).unwrap();
        assert_eq!(sub_extras.len(), 1);
        assert_eq!(sub_extras.get(&m2).unwrap().1, "cat");

        // Verify EXPLAIN QUERY PLAN for `DELETE FROM media_fts WHERE rowid IN (?, ?)` uses FTS5 rowid seek (`INDEX 0:=`)
        let mut plan_stmt = conn
            .prepare("EXPLAIN QUERY PLAN DELETE FROM media_fts WHERE rowid IN (?1, ?2)")
            .unwrap();
        let plan_details: Vec<String> = plan_stmt
            .query_map(params![1i64, 2i64], |r| r.get::<_, String>(3))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        let joined_plan = plan_details.join(" | ").to_ascii_uppercase();
        assert!(
            joined_plan.contains("VIRTUAL TABLE INDEX 0:="),
            "Expected FTS5 rowid B-tree lookup (INDEX 0:=), got: {}",
            joined_plan
        );

        // Delete m1 (removes BOTH duplicate rows cleanly)
        delete_fts_by_media_ids(&conn, &[m1]).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get::<_, i64>(0)).unwrap(),
            2
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM media_fts_map", [], |r| r.get::<_, i64>(0)).unwrap(),
            2
        );

        // Delete subtree (m2)
        delete_fts_for_folder_subtree(&conn, sub_fid).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get::<_, i64>(0)).unwrap(),
            1
        );

        // Simulate v0.3.4 downgrade direct insert bypassing media_fts_map + invalid garbage media_id
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES (?1, 'legacy.jpg', 'C:\\Lib', 'Nikon', '', '')",
            params![m1.to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
             VALUES ('not-an-int', 'bad.jpg', 'C:\\Lib', '', '', '')",
            [],
        )
        .unwrap();
        // Tail self-heal must index m1 and safely ignore 'not-an-int'
        let healed = ensure_fts_map_caught_up(&conn).unwrap();
        assert_eq!(healed, 1);

        // Running migrations again is idempotent and preserves healed mapping
        schema::run_migrations(&conn).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM media_fts_map WHERE media_id = ?1", params![m1], |r| r.get::<_, i64>(0)).unwrap(),
            1
        );

        // Verify media_fts_docsize MAX(id) stays in sync with media_fts MAX(rowid) after inserts
        let doc_max: i64 = conn
            .query_row("SELECT COALESCE(MAX(id), 0) FROM media_fts_docsize", [], |r| r.get(0))
            .unwrap();
        let fts_max: i64 = conn
            .query_row("SELECT COALESCE(MAX(rowid), 0) FROM media_fts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(doc_max, fts_max);

        // Delete root cleans m1 & m3 cleanly
        delete_fts_for_root(&conn, rid).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM media_fts_map", [], |r| r.get::<_, i64>(0)).unwrap(),
            0
        );
        // Only the pre-existing garbage row 'not-an-int' remains untouched
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get::<_, i64>(0)).unwrap(),
            1
        );
    }

    /// Automated Architecture Guard #4:
    /// Verifies 6 critical hot-path queries hit covering/B-tree indexes via `EXPLAIN QUERY PLAN`
    /// to permanently prevent 1.14 GB DB page-thrashing regressions.
    #[test]
    fn arch_guard_eqp_hot_queries_indexed() {
        let conn = setup_v5_mem_db();

        let explain = |sql: &str| -> String {
            let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {}", sql)).unwrap();
            let lines: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .filter_map(|r| r.ok())
                .collect();
            lines.join(" | ").to_ascii_uppercase()
        };

        // 1. media_fts_docsize MAX(id) -> SEARCH, no SCAN
        let p1 = explain("SELECT COALESCE(MAX(id), 0) FROM media_fts_docsize");
        assert!(p1.contains("SEARCH") && !p1.contains("SCAN"), "EQP #1 failed: {}", p1);

        // 2. media_fts_map MAX(fts_rowid) -> idx_fts_map_rowid, no SCAN
        let p2 = explain("SELECT COALESCE(MAX(fts_rowid), 0) FROM media_fts_map");
        assert!(p2.contains("IDX_FTS_MAP_ROWID") && !p2.contains("SCAN"), "EQP #2 failed: {}", p2);

        // 3. init_running_clusters_lightweight SQL -> COVERING INDEX idx_faces_ignored_person_media, no TEMP B-TREE
        let p3 = explain(
            "SELECT person_id, COUNT(*) FROM faces WHERE person_id IS NOT NULL AND is_ignored = 0 GROUP BY person_id",
        );
        assert!(
            p3.contains("COVERING INDEX IDX_FACES_IGNORED_PERSON_MEDIA")
                && !p3.contains("USE TEMP B-TREE"),
            "EQP #3 failed: {}",
            p3
        );

        // 4. list_persons SQL -> faces access uses COVERING INDEX, never legacy idx_faces_ignored
        let p4 = explain(
            "SELECT p.id, COUNT(f.id), COUNT(DISTINCT f.media_id)
             FROM persons p
             JOIN faces f ON f.person_id = p.id AND f.is_ignored = 0
             GROUP BY p.id",
        );
        assert!(
            p4.contains("COVERING INDEX") && !p4.contains("IDX_FACES_IGNORED "),
            "EQP #4 failed: {}",
            p4
        );

        // 5. list_media (scope="all", date-desc) -> idx_media_taken_at_filename, no TEMP B-TREE FOR ORDER BY
        let p5 = explain(
            "SELECT m.id FROM media_items m ORDER BY m.taken_at DESC, m.filename ASC LIMIT 200",
        );
        assert!(
            p5.contains("IDX_MEDIA_TAKEN_AT_FILENAME")
                && !p5.contains("USE TEMP B-TREE FOR ORDER BY"),
            "EQP #5 failed: {}",
            p5
        );

        // 6. get_face_scan_counts & list_pending_face_scan_items -> idx_media_type_face_status
        let p6a = explain(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN face_scan_status IN (1, 2) THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN face_scan_status = 0 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN face_scan_status = 3 THEN 1 ELSE 0 END), 0)
             FROM media_items
             WHERE media_type = 'image'",
        );
        assert!(
            p6a.contains("COVERING INDEX IDX_MEDIA_TYPE_FACE_STATUS"),
            "EQP #6a failed: {}",
            p6a
        );
        let p6b = explain(
            "SELECT id, full_path FROM media_items WHERE media_type = 'image' AND face_scan_status = 0 ORDER BY id ASC",
        );
        assert!(
            p6b.contains("IDX_MEDIA_TYPE_FACE_STATUS") && !p6b.contains("SCAN MEDIA_ITEMS"),
            "EQP #6b failed: {}",
            p6b
        );
    }
}
