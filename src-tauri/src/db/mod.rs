pub mod backup;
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
         PRAGMA temp_store = MEMORY;",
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
         PRAGMA temp_store = MEMORY;",
    )
    .map_err(|e| format!("Failed to configure read-only SQLite PRAGMAs: {}", e))?;
    Ok(conn)
}
