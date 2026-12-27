use rusqlite::Connection;

pub fn run_migrations(conn: &Connection) -> Result<(), String> {
    let current_version: i64 = conn
        .query_row("PRAGMA user_version;", [], |row| row.get(0))
        .map_err(|e| format!("Failed to query user_version: {}", e))?;

    if current_version < 1 {
        conn.execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| format!("Failed to begin DB migration v1 transaction: {}", e))?;
        let migration_res = conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS app_settings (
                key        TEXT PRIMARY KEY,
                value      TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS library_roots (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                path       TEXT NOT NULL UNIQUE,
                label      TEXT NOT NULL,
                enabled    INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS folders (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                root_id         INTEGER NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
                parent_id       INTEGER REFERENCES folders(id) ON DELETE CASCADE,
                name            TEXT NOT NULL,
                full_path       TEXT NOT NULL UNIQUE,
                has_subfolders  INTEGER NOT NULL DEFAULT 0,
                last_scanned_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);
            CREATE INDEX IF NOT EXISTS idx_folders_root_id ON folders(root_id);

            CREATE TABLE IF NOT EXISTS media_items (
                id                   INTEGER PRIMARY KEY AUTOINCREMENT,
                folder_id            INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
                full_path            TEXT NOT NULL UNIQUE,
                filename             TEXT NOT NULL,
                ext                  TEXT NOT NULL,
                media_type           TEXT NOT NULL,
                decoder_plugin_id    TEXT,
                size                 INTEGER NOT NULL,
                mtime                INTEGER NOT NULL,
                width                INTEGER,
                height               INTEGER,
                duration_ms          INTEGER,
                taken_at             TEXT,
                exif_json            TEXT,
                is_favorite          INTEGER NOT NULL DEFAULT 0,
                rating               INTEGER NOT NULL DEFAULT 0,
                face_scan_status     INTEGER NOT NULL DEFAULT 0,
                semantic_scan_status INTEGER NOT NULL DEFAULT 0,
                updated_at           TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_media_folder ON media_items(folder_id, taken_at);
            CREATE INDEX IF NOT EXISTS idx_media_taken_at ON media_items(taken_at);
            CREATE INDEX IF NOT EXISTS idx_media_face_status ON media_items(face_scan_status);
            CREATE INDEX IF NOT EXISTS idx_media_favorite ON media_items(is_favorite);

            CREATE VIRTUAL TABLE IF NOT EXISTS media_fts USING fts5(
                media_id UNINDEXED,
                filename,
                folder_path,
                camera_model,
                tags_text,
                ai_caption,
                tokenize='unicode61'
            );

            CREATE TABLE IF NOT EXISTS persons (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                name          TEXT NOT NULL,
                cover_face_id INTEGER,
                is_hidden     INTEGER NOT NULL DEFAULT 0,
                created_at    TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS faces (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                media_id   INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
                person_id  INTEGER REFERENCES persons(id) ON DELETE SET NULL,
                bbox_json  TEXT NOT NULL,
                confidence REAL NOT NULL,
                embedding  BLOB,
                thumb_path TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_faces_media ON faces(media_id);
            CREATE INDEX IF NOT EXISTS idx_faces_person ON faces(person_id);

            CREATE TABLE IF NOT EXISTS edit_recipes (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                media_id   INTEGER NOT NULL UNIQUE REFERENCES media_items(id) ON DELETE CASCADE,
                steps_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS plugin_configs (
                plugin_id   TEXT PRIMARY KEY,
                enabled     INTEGER NOT NULL DEFAULT 1,
                config_json TEXT NOT NULL DEFAULT '{}',
                updated_at  TEXT NOT NULL
            );

            PRAGMA user_version = 1;
            ",
        );
        match migration_res {
            Ok(()) => {
                conn.execute_batch("COMMIT;")
                    .map_err(|e| format!("Failed to commit DB migration v1: {}", e))?;
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(format!("Failed to run DB migration v1: {}", e));
            }
        }
    }

    if current_version < 2 {
        conn.execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| format!("Failed to begin DB migration v2 transaction: {}", e))?;
        let migration_res = conn.execute_batch(
            "
            ALTER TABLE faces ADD COLUMN is_manual INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE faces ADD COLUMN is_ignored INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE faces ADD COLUMN model_profile TEXT;
            ALTER TABLE persons ADD COLUMN is_unnamed INTEGER NOT NULL DEFAULT 1;
            ALTER TABLE persons ADD COLUMN centroid BLOB;
            CREATE INDEX IF NOT EXISTS idx_faces_ignored ON faces(is_ignored);
            PRAGMA user_version = 2;
            ",
        );
        match migration_res {
            Ok(()) => {
                conn.execute_batch("COMMIT;")
                    .map_err(|e| format!("Failed to commit DB migration v2: {}", e))?;
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(format!("Failed to run DB migration v2: {}", e));
            }
        }
    }

    Ok(())
}
