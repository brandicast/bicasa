pub mod backup;
pub mod fts_store;
pub mod queries;
pub mod schema;

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

pub fn open_connection(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(db_path)
        .map_err(|e| format!("Failed to open SQLite DB {}: {}", db_path.display(), e))?;
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|e| format!("Failed to set busy_timeout: {}", e))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -65536;",
    )
    .map_err(|e| format!("Failed to configure SQLite PRAGMAs: {}", e))?;
    Ok(conn)
}

/// Lightweight read-only SQLite connection for pooled `bicasa://` requests.
/// Skips `journal_mode = WAL` since the writer connection initializes WAL on startup.
pub fn open_read_connection(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Failed to open read-only SQLite DB {}: {}", db_path.display(), e))?;
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|e| format!("Failed to set read-only busy_timeout: {}", e))?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -8192;",
    )
    .map_err(|e| format!("Failed to configure read-only SQLite PRAGMAs: {}", e))?;
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writer_and_reader_apply_bounded_cache_sizes() {
        let path = std::env::temp_dir().join(format!(
            "bicasa_cache_pragma_test_{}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let writer = open_connection(&path).unwrap();
        let writer_cache: i64 = writer
            .query_row("PRAGMA cache_size;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(writer_cache, -65536);

        let reader = open_read_connection(&path).unwrap();
        let reader_cache: i64 = reader
            .query_row("PRAGMA cache_size;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(reader_cache, -8192);

        drop(reader);
        drop(writer);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }
}
