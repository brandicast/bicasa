use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::ai::pipeline::{embedding_from_le_bytes, embedding_to_le_bytes};
use crate::db::queries;

pub const CLUSTER_STRICTNESS_KEY: &str = "ai_cluster_strictness";

pub const THRESHOLD_STRICT: f32 = 0.56;
pub const THRESHOLD_BALANCED: f32 = 0.50;
pub const THRESHOLD_LOOSE: f32 = 0.44;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterStatsDto {
    pub total_faces: usize,
    pub assigned_faces: usize,
    pub person_count: usize,
    pub strictness: String,
    pub threshold: f32,
    pub elapsed_ms: u64,
}

pub fn normalize_strictness(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "strict" => "strict",
        "loose" => "loose",
        _ => "balanced",
    }
}

pub fn threshold_for_strictness(strictness: &str) -> f32 {
    match normalize_strictness(strictness) {
        "strict" => THRESHOLD_STRICT,
        "loose" => THRESHOLD_LOOSE,
        _ => THRESHOLD_BALANCED,
    }
}

#[allow(dead_code)]
pub fn get_cluster_strictness(conn: &Connection) -> String {
    queries::get_setting(conn, CLUSTER_STRICTNESS_KEY)
        .ok()
        .flatten()
        .map(|s| normalize_strictness(&s).to_string())
        .unwrap_or_else(|| "balanced".to_string())
}

pub fn set_cluster_strictness(conn: &Connection, strictness: &str) -> Result<String, String> {
    let norm = normalize_strictness(strictness).to_string();
    queries::set_setting(conn, CLUSTER_STRICTNESS_KEY, &norm)?;
    Ok(norm)
}

/// Computes cosine similarity (dot product) between two L2-normalized embedding vectors
/// using safe 4-way unrolled `f32` accumulation (zero `unsafe`).
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() {
        return -1.0;
    }
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let mut ca = a.chunks_exact(4);
    let mut cb = b.chunks_exact(4);
    for (xa, xb) in ca.by_ref().zip(cb.by_ref()) {
        s0 += xa[0] * xb[0];
        s1 += xa[1] * xb[1];
        s2 += xa[2] * xb[2];
        s3 += xa[3] * xb[3];
    }
    let mut dot = (s0 + s1) + (s2 + s3);
    for (&x, &y) in ca.remainder().iter().zip(cb.remainder().iter()) {
        dot += x * y;
    }
    if dot.is_finite() {
        dot
    } else {
        -1.0
    }
}

/// Computes an L2-normalized centroid vector by averaging embeddings in `f64`.
pub fn compute_normalized_centroid(embeddings: &[&[f32]]) -> Option<Vec<f32>> {
    let first = embeddings.first()?;
    let dim = first.len();
    if dim == 0 {
        return None;
    }
    let mut sum = vec![0.0f64; dim];
    let mut valid_count = 0usize;
    for emb in embeddings {
        if emb.len() != dim {
            continue;
        }
        for (s, &v) in sum.iter_mut().zip(emb.iter()) {
            *s += v as f64;
        }
        valid_count += 1;
    }
    if valid_count == 0 {
        return None;
    }
    let inv_count = 1.0 / (valid_count as f64);
    let mut norm_sq = 0.0f64;
    for s in &mut sum {
        *s *= inv_count;
        norm_sq += *s * *s;
    }
    let norm = norm_sq.sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return None;
    }
    let inv_norm = 1.0 / norm;
    Some(sum.into_iter().map(|v| (v * inv_norm) as f32).collect())
}

#[derive(Debug, Clone)]
struct RunningCluster {
    person_id: i64,
    sum: Vec<f64>,
    count: usize,
    centroid: Vec<f32>,
}

impl RunningCluster {
    fn from_single(person_id: i64, emb: Vec<f32>) -> Self {
        let sum = emb.iter().map(|&v| v as f64).collect();
        Self {
            person_id,
            sum,
            count: 1,
            centroid: emb,
        }
    }

    fn from_anchor_centroid(person_id: i64, centroid: Vec<f32>) -> Self {
        let sum = centroid.iter().map(|&v| v as f64).collect();
        Self {
            person_id,
            sum,
            count: 1,
            centroid,
        }
    }

    fn from_weighted_centroid(person_id: i64, centroid: Vec<f32>, count: usize) -> Self {
        let w = count.max(1);
        let wf = w as f64;
        let sum = centroid.iter().map(|&v| (v as f64) * wf).collect();
        Self {
            person_id,
            sum,
            count: w,
            centroid,
        }
    }

    fn add(&mut self, emb: &[f32]) {
        if self.sum.len() != emb.len() {
            return;
        }
        for (s, &v) in self.sum.iter_mut().zip(emb.iter()) {
            *s += v as f64;
        }
        self.count += 1;
        let inv = 1.0 / (self.count as f64);
        let mut norm_sq = 0.0f64;
        for &s in &self.sum {
            let m = s * inv;
            norm_sq += m * m;
        }
        let norm = norm_sq.sqrt();
        if norm.is_finite() && norm > 1e-12 {
            let inv_norm = inv / norm;
            self.centroid = self.sum.iter().map(|&s| (s * inv_norm) as f32).collect();
        }
    }
}

fn insert_unnamed_person(conn: &Connection, cover_face_id: i64, centroid_blob: &[u8]) -> Result<i64, String> {
    let now = queries::now_iso();
    conn.execute(
        "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
         VALUES ('未命名人物', ?1, 0, ?2, 1, ?3)",
        params![cover_face_id, now, centroid_blob],
    )
    .map_err(|e| format!("建立未命名人物失敗：{}", e))?;
    let pid = conn.last_insert_rowid();
    let display_name = format!("未命名人物 #{}", pid);
    conn.execute(
        "UPDATE persons SET name = ?2 WHERE id = ?1",
        params![pid, display_name],
    )
    .map_err(|e| format!("更新未命名人物序號失敗：{}", e))?;
    Ok(pid)
}

/// Recomputes a person's normalized centroid and validates/repairs `cover_face_id`
/// (prefers existing cover if still assigned to this person & not ignored, else highest confidence).
/// Preserves stored centroid anchor if a named person (`is_unnamed = 0`) temporarily has 0 faces.
pub fn refresh_person_centroid_and_cover(conn: &Connection, person_id: i64) -> Result<usize, String> {
    let person_row: Option<(Option<i64>, i64)> = conn
        .query_row(
            "SELECT cover_face_id, is_unnamed FROM persons WHERE id = ?1",
            params![person_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("查詢人物 {} 失敗：{}", person_id, e))?;

    let Some((current_cover_id, is_unnamed)) = person_row else {
        return Ok(0);
    };

    let mut stmt = conn
        .prepare(
            "SELECT id, embedding FROM faces
             WHERE person_id = ?1 AND is_ignored = 0
             ORDER BY confidence DESC, id ASC",
        )
        .map_err(|e| format!("準備查詢人物人臉失敗：{}", e))?;
    let rows: Vec<(i64, Option<Vec<u8>>)> = stmt
        .query_map(params![person_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| format!("查詢人物人臉失敗：{}", e))?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    if rows.is_empty() {
        if is_unnamed == 0 {
            conn.execute(
                "UPDATE persons SET cover_face_id = NULL WHERE id = ?1",
                params![person_id],
            )
            .map_err(|e| format!("更新空已命名人物封面失敗：{}", e))?;
        } else {
            conn.execute(
                "UPDATE persons SET cover_face_id = NULL, centroid = NULL WHERE id = ?1",
                params![person_id],
            )
            .map_err(|e| format!("更新空未命名人物失敗：{}", e))?;
        }
        return Ok(0);
    }

    let valid_ids: HashSet<i64> = rows.iter().map(|(id, _)| *id).collect();
    let next_cover_id = match current_cover_id {
        Some(cid) if valid_ids.contains(&cid) => cid,
        _ => rows[0].0,
    };

    let decoded: Vec<Vec<f32>> = rows
        .iter()
        .filter_map(|(_, blob)| blob.as_deref())
        .filter_map(|b| embedding_from_le_bytes(b).ok())
        .collect();
    let refs: Vec<&[f32]> = decoded.iter().map(|v| v.as_slice()).collect();
    let centroid_blob = compute_normalized_centroid(&refs).map(|c| embedding_to_le_bytes(&c));

    if let Some(blob) = centroid_blob {
        conn.execute(
            "UPDATE persons SET centroid = ?2, cover_face_id = ?3 WHERE id = ?1",
            params![person_id, blob, next_cover_id],
        )
        .map_err(|e| format!("更新人物質心與封面失敗：{}", e))?;
    } else {
        conn.execute(
            "UPDATE persons SET cover_face_id = ?2 WHERE id = ?1",
            params![person_id, next_cover_id],
        )
        .map_err(|e| format!("更新人物封面失敗：{}", e))?;
    }

    Ok(rows.len())
}

/// Deletes an unnamed person if it has 0 valid non-ignored faces; for named persons, clears cover_face_id.
/// Returns `Ok(true)` when an empty unnamed person row was deleted.
pub fn cleanup_person_if_empty_unnamed(conn: &Connection, person_id: i64) -> Result<bool, String> {
    let info: Option<(i64, i64)> = conn
        .query_row(
            "SELECT p.is_unnamed,
                    (SELECT COUNT(*) FROM faces f WHERE f.person_id = p.id AND f.is_ignored = 0)
             FROM persons p
             WHERE p.id = ?1",
            params![person_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("檢查人物 {} 是否為空失敗：{}", person_id, e))?;

    if let Some((is_unnamed, face_count)) = info {
        if face_count == 0 {
            if is_unnamed != 0 {
                conn.execute("DELETE FROM persons WHERE id = ?1", params![person_id])
                    .map_err(|e| format!("清理空未命名人物失敗：{}", e))?;
                return Ok(true);
            } else {
                conn.execute(
                    "UPDATE persons SET cover_face_id = NULL WHERE id = ?1",
                    params![person_id],
                )
                .map_err(|e| format!("清除空已命名人物封面失敗：{}", e))?;
            }
        }
    }
    Ok(false)
}

/// Incrementally assigns a newly detected face to the closest existing person centroid
/// (if cosine similarity >= current strictness threshold), otherwise creates a new unnamed person.
pub fn assign_new_face_to_cluster(
    conn: &Connection,
    face_id: i64,
    embedding: &[f32],
    strictness: &str,
) -> Result<i64, String> {
    let threshold = threshold_for_strictness(strictness);
    let mut stmt = conn
        .prepare("SELECT id, centroid FROM persons WHERE centroid IS NOT NULL ORDER BY id ASC")
        .map_err(|e| format!("準備載入人物質心失敗：{}", e))?;
    let candidates: Vec<(i64, Vec<u8>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| format!("讀取人物質心失敗：{}", e))?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    let mut best: Option<(i64, f32)> = None;
    for (pid, blob) in candidates {
        let Ok(centroid) = embedding_from_le_bytes(&blob) else {
            continue;
        };
        if centroid.len() != embedding.len() {
            continue;
        }
        let sim = cosine_similarity(embedding, &centroid);
        if sim >= threshold {
            match best {
                Some((_, best_sim)) if sim <= best_sim => {}
                _ => best = Some((pid, sim)),
            }
        }
    }

    if let Some((best_pid, _)) = best {
        conn.execute(
            "UPDATE faces SET person_id = ?2 WHERE id = ?1",
            params![face_id, best_pid],
        )
        .map_err(|e| format!("指派新人臉至人物 {} 失敗：{}", best_pid, e))?;
        refresh_person_centroid_and_cover(conn, best_pid)?;
        Ok(best_pid)
    } else {
        let blob = embedding_to_le_bytes(embedding);
        let new_pid = insert_unnamed_person(conn, face_id, &blob)?;
        conn.execute(
            "UPDATE faces SET person_id = ?2 WHERE id = ?1",
            params![face_id, new_pid],
        )
        .map_err(|e| format!("指派新人臉至新人物 {} 失敗：{}", new_pid, e))?;
        Ok(new_pid)
    }
}

fn read_cluster_counts(conn: &Connection) -> Result<(usize, usize, usize), String> {
    let total_faces: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM faces WHERE is_ignored = 0 AND embedding IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let assigned_faces: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM faces WHERE is_ignored = 0 AND person_id IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let person_count: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT person_id) FROM faces WHERE is_ignored = 0 AND person_id IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok((
        total_faces.max(0) as usize,
        assigned_faces.max(0) as usize,
        person_count.max(0) as usize,
    ))
}

pub fn current_cluster_stats(
    conn: &Connection,
    strictness: &str,
) -> Result<ClusterStatsDto, String> {
    let norm = normalize_strictness(strictness);
    let threshold = threshold_for_strictness(norm);
    let (total_faces, assigned_faces, person_count) = read_cluster_counts(conn)?;
    Ok(ClusterStatsDto {
        total_faces,
        assigned_faces,
        person_count,
        strictness: norm.to_string(),
        threshold,
        elapsed_ms: 0,
    })
}

pub const CLUSTER_BATCH_SIZE: usize = 48;

fn init_running_clusters_lightweight(
    conn: &Connection,
) -> Result<(Vec<RunningCluster>, HashSet<i64>), String> {
    let mut face_counts: HashMap<i64, usize> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT person_id, COUNT(*)
                 FROM faces
                 WHERE person_id IS NOT NULL AND is_ignored = 0
                 GROUP BY person_id",
            )
            .map_err(|e| format!("統計人物臉數失敗：{}", e))?;
        let iter = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in iter.flatten() {
            if row.1 > 0 {
                face_counts.insert(row.0, row.1 as usize);
            }
        }
    }

    let mut stmt = conn
        .prepare("SELECT id, centroid, cover_face_id FROM persons ORDER BY id ASC")
        .map_err(|e| format!("載入人物質心清單失敗：{}", e))?;
    let rows: Vec<(i64, Option<Vec<u8>>, Option<i64>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    let mut clusters: Vec<RunningCluster> = Vec::with_capacity(rows.len());
    let mut has_cover: HashSet<i64> = HashSet::with_capacity(rows.len());
    for (pid, stored_centroid, cover_face_id) in rows {
        if cover_face_id.is_some() {
            has_cover.insert(pid);
        }
        if let Some(blob) = stored_centroid {
            if let Ok(cvec) = embedding_from_le_bytes(&blob) {
                let count = face_counts.get(&pid).copied().unwrap_or(1);
                clusters.push(RunningCluster::from_weighted_centroid(pid, cvec, count));
            }
        }
    }
    Ok((clusters, has_cover))
}

/// Processes a single batch (up to `batch_size`) of unassigned automatic faces inside a short
/// `BEGIN IMMEDIATE ... COMMIT` transaction. Never loads historical `faces.embedding` BLOBs and
/// updates only affected persons' centroids & `COALESCE(cover_face_id, first_face_id)`.
fn cluster_unassigned_batch_tx(
    conn: &Connection,
    threshold: f32,
    batch_size: usize,
    clusters: &mut Vec<RunningCluster>,
    has_cover: &mut HashSet<i64>,
) -> Result<usize, String> {
    let lim = batch_size.clamp(1, 2000) as i64;
    let unassigned: Vec<(i64, Vec<u8>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, embedding FROM faces
                 WHERE person_id IS NULL AND is_ignored = 0 AND is_manual = 0 AND embedding IS NOT NULL
                 ORDER BY id ASC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map(params![lim], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))
            .map_err(|e| e.to_string())?;
        iter.filter_map(|r| r.ok()).collect()
    };

    if unassigned.is_empty() {
        return Ok(0);
    }

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始未分群批次交易失敗：{}", e))?;

    let tx_res = (|| -> Result<usize, String> {
        let mut assigned_count = 0usize;
        // Map cluster index -> first newly assigned face_id (used for COALESCE cover_face_id)
        let mut touched_first_face: HashMap<usize, i64> = HashMap::new();

        for (face_id, blob) in unassigned {
            let Ok(emb) = embedding_from_le_bytes(&blob) else {
                continue;
            };
            let mut best_idx: Option<(usize, f32)> = None;
            for (idx, cluster) in clusters.iter().enumerate() {
                if cluster.centroid.len() != emb.len() {
                    continue;
                }
                let sim = cosine_similarity(&emb, &cluster.centroid);
                if sim >= threshold {
                    match best_idx {
                        Some((_, best_sim)) if sim <= best_sim => {}
                        _ => best_idx = Some((idx, sim)),
                    }
                }
            }

            if let Some((idx, _)) = best_idx {
                let target_pid = clusters[idx].person_id;
                conn.execute(
                    "UPDATE faces SET person_id = ?2 WHERE id = ?1",
                    params![face_id, target_pid],
                )
                .map_err(|e| e.to_string())?;
                clusters[idx].add(&emb);
                touched_first_face.entry(idx).or_insert(face_id);
                assigned_count += 1;
            } else {
                let new_pid = insert_unnamed_person(conn, face_id, &blob)?;
                conn.execute(
                    "UPDATE faces SET person_id = ?2 WHERE id = ?1",
                    params![face_id, new_pid],
                )
                .map_err(|e| e.to_string())?;
                has_cover.insert(new_pid);
                clusters.push(RunningCluster::from_single(new_pid, emb));
                assigned_count += 1;
            }
        }

        for (idx, first_face_id) in touched_first_face {
            let cluster = &clusters[idx];
            let blob = embedding_to_le_bytes(&cluster.centroid);
            if has_cover.contains(&cluster.person_id) {
                conn.execute(
                    "UPDATE persons SET centroid = ?2 WHERE id = ?1",
                    params![cluster.person_id, blob],
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "UPDATE persons SET centroid = ?2, cover_face_id = COALESCE(cover_face_id, ?3) WHERE id = ?1",
                    params![cluster.person_id, blob, first_face_id],
                )
                .map_err(|e| e.to_string())?;
                has_cover.insert(cluster.person_id);
            }
        }

        Ok(assigned_count)
    })();

    match tx_res {
        Ok(assigned) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交未分群批次交易失敗：{}", e))?;
            Ok(assigned)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

/// Clusters only unassigned non-ignored, non-manual faces (`person_id IS NULL AND is_ignored = 0 AND is_manual = 0`)
/// using lightweight weighted centroids from `persons` and batched short transactions.
#[cfg(test)]
pub fn cluster_unassigned_faces(
    conn: &Connection,
    strictness: &str,
) -> Result<ClusterStatsDto, String> {
    let started = Instant::now();
    let norm = normalize_strictness(strictness);
    let threshold = threshold_for_strictness(norm);

    let (mut clusters, mut has_cover) = init_running_clusters_lightweight(conn)?;
    loop {
        let assigned = cluster_unassigned_batch_tx(
            conn,
            threshold,
            CLUSTER_BATCH_SIZE,
            &mut clusters,
            &mut has_cover,
        )?;
        if assigned == 0 {
            break;
        }
    }

    let (total_faces, assigned_faces, person_count) = read_cluster_counts(conn)?;
    Ok(ClusterStatsDto {
        total_faces,
        assigned_faces,
        person_count,
        strictness: norm.to_string(),
        threshold,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Background-friendly batched incremental clustering that releases the SQLite write mutex
/// between small batches, checks `should_stop()`, and aborts safely if `persons_delete_gen`
/// changed. Unlike `cluster_unassigned_faces_batched`, NEVER calls `read_cluster_counts`
/// (avoiding full `faces` table scans during background face scanning).
pub fn cluster_unassigned_faces_batched_quiet<F>(
    db: &Mutex<Connection>,
    strictness: &str,
    batch_size: usize,
    persons_delete_gen: &AtomicU64,
    should_stop: F,
) -> Result<usize, String>
where
    F: Fn() -> bool,
{
    let norm = normalize_strictness(strictness);
    let threshold = threshold_for_strictness(norm);
    let effective_batch = batch_size.clamp(1, 2000);

    let (start_gen, mut clusters, mut has_cover) = {
        if should_stop() {
            return Ok(0);
        }
        let conn = db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let gen = persons_delete_gen.load(Ordering::Relaxed);
        let pending: i64 = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM faces WHERE person_id IS NULL AND is_ignored = 0 AND is_manual = 0 AND embedding IS NOT NULL)",
                [],
                |r| r.get(0),
            )
            .map_err(|e| format!("檢查未分群人臉失敗：{}", e))?;
        if pending == 0 {
            return Ok(0);
        }
        let (c, h) = init_running_clusters_lightweight(&conn)?;
        (gen, c, h)
    };

    let mut total_assigned = 0usize;
    loop {
        if should_stop() || persons_delete_gen.load(Ordering::Relaxed) != start_gen {
            break;
        }
        let assigned = {
            let conn = db.lock().map_err(|_| "DB lock poisoned".to_string())?;
            if should_stop() || persons_delete_gen.load(Ordering::Relaxed) != start_gen {
                break;
            }
            cluster_unassigned_batch_tx(
                &conn,
                threshold,
                effective_batch,
                &mut clusters,
                &mut has_cover,
            )?
        };
        if assigned == 0 {
            break;
        }
        total_assigned += assigned;
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    Ok(total_assigned)
}

/// Background-friendly batched incremental clustering that releases the SQLite write mutex
/// between small batches, checks `should_stop()`, and aborts safely if `persons_delete_gen`
/// changed (preventing stale deleted `person_id` foreign-key errors).
pub fn cluster_unassigned_faces_batched<F>(
    db: &Mutex<Connection>,
    strictness: &str,
    batch_size: usize,
    persons_delete_gen: &AtomicU64,
    should_stop: F,
) -> Result<ClusterStatsDto, String>
where
    F: Fn() -> bool,
{
    let started = Instant::now();
    let norm = normalize_strictness(strictness);
    let threshold = threshold_for_strictness(norm);
    let _ = cluster_unassigned_faces_batched_quiet(
        db,
        norm,
        batch_size,
        persons_delete_gen,
        should_stop,
    )?;
    let conn = db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let (total_faces, assigned_faces, person_count) = read_cluster_counts(&conn)?;
    Ok(ClusterStatsDto {
        total_faces,
        assigned_faces,
        person_count,
        strictness: norm.to_string(),
        threshold,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Re-clusters all automatic non-ignored faces (`is_manual = 0 AND is_ignored = 0`) in a single
/// transaction while strictly preserving `is_manual = 1`, `is_ignored = 1`, and named (`is_unnamed = 0`)
/// person anchors & names. Uses live running-mean centroids to prevent single-linkage chain drift.
pub fn recluster_faces(conn: &Connection, strictness: &str) -> Result<ClusterStatsDto, String> {
    let started = Instant::now();
    let norm = normalize_strictness(strictness);
    let threshold = threshold_for_strictness(norm);

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("開始重新分群交易失敗：{}", e))?;

    let tx_res = (|| -> Result<(), String> {
        let mut person_rows_stmt = conn
            .prepare("SELECT id, is_unnamed, centroid FROM persons ORDER BY is_unnamed ASC, id ASC")
            .map_err(|e| e.to_string())?;
        let person_rows: Vec<(i64, bool, Option<Vec<u8>>)> = person_rows_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(person_rows_stmt);

        // Store each embedding once (no duplicate .clone() copy across manual + all maps)
        let mut embs_by_person: HashMap<i64, Vec<(bool, Vec<f32>)>> = HashMap::new();
        let mut manual_count_by_person: HashMap<i64, usize> = HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT person_id, is_manual, embedding FROM faces
                     WHERE person_id IS NOT NULL AND is_ignored = 0",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)? != 0,
                        r.get::<_, Option<Vec<u8>>>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                let (pid, is_manual, opt_blob) = row;
                if is_manual {
                    *manual_count_by_person.entry(pid).or_insert(0) += 1;
                }
                if let Some(blob) = opt_blob {
                    if let Ok(emb) = embedding_from_le_bytes(&blob) {
                        embs_by_person.entry(pid).or_default().push((is_manual, emb));
                    }
                }
            }
        }

        // Build anchor clusters:
        // 1) Any person with >= 1 manual face (seed from its manual faces).
        // 2) Any named person (is_unnamed == false) even with 0 manual faces (seed from current centroid/faces).
        let mut clusters: Vec<RunningCluster> = Vec::new();
        for (pid, is_unnamed, stored_centroid) in person_rows {
            let has_manual = manual_count_by_person.get(&pid).copied().unwrap_or(0) > 0;
            if has_manual {
                if let Some(entries) = embs_by_person.remove(&pid) {
                    let mut iter = entries
                        .into_iter()
                        .filter_map(|(is_manual, emb)| if is_manual { Some(emb) } else { None });
                    if let Some(first) = iter.next() {
                        let mut c = RunningCluster::from_single(pid, first);
                        for e in iter {
                            c.add(&e);
                        }
                        clusters.push(c);
                        continue;
                    }
                }
                if let Some(blob) = stored_centroid {
                    if let Ok(cvec) = embedding_from_le_bytes(&blob) {
                        clusters.push(RunningCluster::from_anchor_centroid(pid, cvec));
                    }
                }
            } else if !is_unnamed {
                // Named anchor without manual faces: compute seed centroid from its current faces (or stored centroid)
                if let Some(entries) = embs_by_person.remove(&pid) {
                    let refs: Vec<&[f32]> = entries.iter().map(|(_, v)| v.as_slice()).collect();
                    if let Some(seed) = compute_normalized_centroid(&refs) {
                        clusters.push(RunningCluster::from_anchor_centroid(pid, seed));
                        continue;
                    }
                }
                if let Some(blob) = stored_centroid {
                    if let Ok(cvec) = embedding_from_le_bytes(&blob) {
                        clusters.push(RunningCluster::from_anchor_centroid(pid, cvec));
                    }
                }
            }
        }
        drop(embs_by_person);

        // Reset ONLY automatic non-ignored faces
        conn.execute(
            "UPDATE faces SET person_id = NULL WHERE is_manual = 0 AND is_ignored = 0",
            [],
        )
        .map_err(|e| format!("重置自動分群人臉失敗：{}", e))?;

        // Re-assign ordered by confidence DESC to pick high-quality cluster seeds first
        let auto_faces: Vec<(i64, Vec<u8>)> = {
            let mut stmt = conn
                .prepare(
                    "SELECT id, embedding FROM faces
                     WHERE person_id IS NULL AND is_ignored = 0 AND is_manual = 0 AND embedding IS NOT NULL
                     ORDER BY confidence DESC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))
                .map_err(|e| e.to_string())?;
            iter.filter_map(|r| r.ok()).collect()
        };

        for (face_id, blob) in auto_faces {
            let Ok(emb) = embedding_from_le_bytes(&blob) else {
                continue;
            };
            let mut best_idx: Option<(usize, f32)> = None;
            for (idx, cluster) in clusters.iter().enumerate() {
                if cluster.centroid.len() != emb.len() {
                    continue;
                }
                let sim = cosine_similarity(&emb, &cluster.centroid);
                if sim >= threshold {
                    match best_idx {
                        Some((_, best_sim)) if sim <= best_sim => {}
                        _ => best_idx = Some((idx, sim)),
                    }
                }
            }

            if let Some((idx, _)) = best_idx {
                let target_pid = clusters[idx].person_id;
                conn.execute(
                    "UPDATE faces SET person_id = ?2 WHERE id = ?1",
                    params![face_id, target_pid],
                )
                .map_err(|e| e.to_string())?;
                clusters[idx].add(&emb);
            } else {
                let new_pid = insert_unnamed_person(conn, face_id, &blob)?;
                conn.execute(
                    "UPDATE faces SET person_id = ?2 WHERE id = ?1",
                    params![face_id, new_pid],
                )
                .map_err(|e| e.to_string())?;
                clusters.push(RunningCluster::from_single(new_pid, emb));
            }
        }

        // Remove empty unnamed persons; keep named anchors with cover_face_id cleared if empty
        conn.execute(
            "DELETE FROM persons
             WHERE is_unnamed = 1
               AND NOT EXISTS (
                   SELECT 1 FROM faces f WHERE f.person_id = persons.id AND f.is_ignored = 0
               )",
            [],
        )
        .map_err(|e| format!("清理空未命名人物失敗：{}", e))?;

        let all_surviving_pids: Vec<i64> = {
            let mut stmt = conn
                .prepare("SELECT id FROM persons")
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            iter.filter_map(|r| r.ok()).collect()
        };
        for pid in all_surviving_pids {
            refresh_person_centroid_and_cover(conn, pid)?;
        }

        // Persist the strictness used
        let now = queries::now_iso();
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![CLUSTER_STRICTNESS_KEY, norm, now],
        )
        .map_err(|e| e.to_string())?;

        Ok(())
    })();

    match tx_res {
        Ok(()) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| format!("提交重新分群交易失敗：{}", e))?;
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            return Err(e);
        }
    }

    let (total_faces, assigned_faces, person_count) = read_cluster_counts(conn)?;
    Ok(ClusterStatsDto {
        total_faces,
        assigned_faces,
        person_count,
        strictness: norm.to_string(),
        threshold,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::pipeline::{embedding_to_le_bytes, l2_normalize};
    use crate::db::schema;

    fn setup_db_with_media(count: usize) -> (Connection, Vec<i64>) {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        schema::run_migrations(&conn).unwrap();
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

        let mut media_ids = Vec::new();
        for i in 0..count {
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at, face_scan_status)
                 VALUES (?1, ?2, ?3, '.jpg', 'image', 1000, 100, '2026-01-01', 1)",
                params![fid, format!("C:\\\\Photos\\\\img_{}.jpg", i), format!("img_{}.jpg", i)],
            )
            .unwrap();
            media_ids.push(conn.last_insert_rowid());
        }
        (conn, media_ids)
    }

    fn basis_vec(axis: usize) -> Vec<f32> {
        let mut v = vec![0.0f32; 512];
        v[axis] = 1.0;
        v
    }

    /// Creates a unit vector in the (axis_a, axis_b) plane having exact cosine similarity `cos_sim`
    /// with `basis_vec(axis_a)`.
    fn vec_at_cos(axis_a: usize, axis_b: usize, cos_sim: f32) -> Vec<f32> {
        let mut v = vec![0.0f32; 512];
        v[axis_a] = cos_sim;
        v[axis_b] = (1.0 - cos_sim * cos_sim).max(0.0).sqrt();
        l2_normalize(&mut v).unwrap();
        v
    }

    fn insert_face(
        conn: &Connection,
        media_id: i64,
        person_id: Option<i64>,
        emb: &[f32],
        conf: f32,
        is_manual: bool,
        is_ignored: bool,
    ) -> i64 {
        let blob = embedding_to_le_bytes(emb);
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding, thumb_path, is_manual, is_ignored, model_profile)
             VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', ?3, ?4, NULL, ?5, ?6, 'buffalo_l')",
            params![
                media_id,
                person_id,
                conf,
                blob,
                if is_manual { 1 } else { 0 },
                if is_ignored { 1 } else { 0 }
            ],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn strictness_thresholds_and_orthogonal_split() {
        assert_eq!(threshold_for_strictness("strict"), 0.56);
        assert_eq!(threshold_for_strictness("balanced"), 0.50);
        assert_eq!(threshold_for_strictness("loose"), 0.44);
        assert_eq!(threshold_for_strictness("unknown"), 0.50);

        let (conn, mids) = setup_db_with_media(4);
        let a1 = basis_vec(0);
        let a2 = vec_at_cos(0, 1, 0.90); // very close to a1
        let b1 = basis_vec(2); // orthogonal to a1/a2
        let b2 = vec_at_cos(2, 3, 0.85); // close to b1

        let f_a1 = insert_face(&conn, mids[0], None, &a1, 0.98, false, false);
        let f_a2 = insert_face(&conn, mids[1], None, &a2, 0.95, false, false);
        let f_b1 = insert_face(&conn, mids[2], None, &b1, 0.92, false, false);
        let f_b2 = insert_face(&conn, mids[3], None, &b2, 0.90, false, false);

        let stats = cluster_unassigned_faces(&conn, "balanced").unwrap();
        assert_eq!(stats.total_faces, 4);
        assert_eq!(stats.assigned_faces, 4);
        assert_eq!(stats.person_count, 2);

        let p_of = |fid: i64| -> i64 {
            conn.query_row("SELECT person_id FROM faces WHERE id = ?1", params![fid], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(p_of(f_a1), p_of(f_a2));
        assert_eq!(p_of(f_b1), p_of(f_b2));
        assert_ne!(p_of(f_a1), p_of(f_b1));
    }

    #[test]
    fn strictness_levels_control_borderline_merge() {
        // Pair with cosine similarity 0.48: merges under loose (0.44), splits under balanced (0.50) & strict (0.56)
        let (conn, mids) = setup_db_with_media(2);
        let a = basis_vec(0);
        let b = vec_at_cos(0, 1, 0.48);
        insert_face(&conn, mids[0], None, &a, 0.95, false, false);
        insert_face(&conn, mids[1], None, &b, 0.90, false, false);

        let s_strict = recluster_faces(&conn, "strict").unwrap();
        assert_eq!(s_strict.person_count, 2);

        let s_balanced = recluster_faces(&conn, "balanced").unwrap();
        assert_eq!(s_balanced.person_count, 2);

        let s_loose = recluster_faces(&conn, "loose").unwrap();
        assert_eq!(s_loose.person_count, 1);

        // Pair with cosine similarity 0.53: splits under strict (0.56), merges under balanced (0.50)
        let (conn2, mids2) = setup_db_with_media(2);
        let c = basis_vec(0);
        let d = vec_at_cos(0, 1, 0.53);
        insert_face(&conn2, mids2[0], None, &c, 0.95, false, false);
        insert_face(&conn2, mids2[1], None, &d, 0.90, false, false);
        assert_eq!(recluster_faces(&conn2, "strict").unwrap().person_count, 2);
        assert_eq!(recluster_faces(&conn2, "balanced").unwrap().person_count, 1);
    }

    #[test]
    fn running_mean_centroid_prevents_chain_drift() {
        // Construct A at angle 0°, B at angle 55° (cos=0.573 >= 0.50), C at angle 110° (cos(B,C)=0.573, cos(A,C)=-0.342).
        // Under single-linkage chaining A-B-C would merge into 1 cluster.
        // Under running-mean centroid: A+B centroid sits at 27.5°, so cos(centroid(A,B), C) = cos(82.5°) ≈ 0.130 < 0.50 -> splits!
        let (conn, mids) = setup_db_with_media(3);
        let angle_vec = |deg: f32| -> Vec<f32> {
            let rad = deg.to_radians();
            let mut v = vec![0.0f32; 512];
            v[0] = rad.cos();
            v[1] = rad.sin();
            v
        };
        let f_a = insert_face(&conn, mids[0], None, &angle_vec(0.0), 0.99, false, false);
        let f_b = insert_face(&conn, mids[1], None, &angle_vec(55.0), 0.95, false, false);
        let f_c = insert_face(&conn, mids[2], None, &angle_vec(110.0), 0.90, false, false);

        let stats = recluster_faces(&conn, "balanced").unwrap();
        assert_eq!(stats.person_count, 2, "chain drift must NOT merge A, B, C into one group");

        let p_of = |fid: i64| -> i64 {
            conn.query_row("SELECT person_id FROM faces WHERE id = ?1", params![fid], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(p_of(f_a), p_of(f_b));
        assert_ne!(p_of(f_a), p_of(f_c));
    }

    #[test]
    fn recluster_protects_manual_ignored_and_named_anchors() {
        let (conn, mids) = setup_db_with_media(5);
        let v_mom = basis_vec(0);
        let v_mom_close = vec_at_cos(0, 1, 0.88);
        let v_dad = basis_vec(4);
        let v_manual_outlier = vec_at_cos(0, 5, 0.20); // intentionally pinned manually to Mom
        let v_ignored = basis_vec(0); // false detection matching Mom's vector

        // Seed named anchor "媽媽"
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('媽媽', NULL, 0, '2026-01-01', 0, ?1)",
            params![embedding_to_le_bytes(&v_mom)],
        )
        .unwrap();
        let mom_id = conn.last_insert_rowid();

        let f_manual = insert_face(&conn, mids[0], Some(mom_id), &v_manual_outlier, 0.91, true, false);
        let f_mom_auto = insert_face(&conn, mids[1], None, &v_mom, 0.97, false, false);
        let f_mom_close = insert_face(&conn, mids[2], Some(mom_id), &v_mom_close, 0.94, false, false);
        let f_dad = insert_face(&conn, mids[3], None, &v_dad, 0.93, false, false);
        let f_ignored = insert_face(&conn, mids[4], None, &v_ignored, 0.80, true, true);

        let stats = recluster_faces(&conn, "balanced").unwrap();
        assert_eq!(stats.total_faces, 4); // ignored excluded
        assert_eq!(stats.assigned_faces, 4);

        // Manual face stays pinned to Mom
        let (m_pid, m_manual): (Option<i64>, i64) = conn
            .query_row("SELECT person_id, is_manual FROM faces WHERE id = ?1", params![f_manual], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(m_pid, Some(mom_id));
        assert_eq!(m_manual, 1);

        // Ignored face remains ignored and unassigned
        let (ig_pid, ig_flag): (Option<i64>, i64) = conn
            .query_row("SELECT person_id, is_ignored FROM faces WHERE id = ?1", params![f_ignored], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(ig_pid, None);
        assert_eq!(ig_flag, 1);

        // Named anchor name & is_unnamed=0 preserved
        let (mom_name, mom_unnamed, mom_cover): (String, i64, Option<i64>) = conn
            .query_row(
                "SELECT name, is_unnamed, cover_face_id FROM persons WHERE id = ?1",
                params![mom_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(mom_name, "媽媽");
        assert_eq!(mom_unnamed, 0);
        assert!(mom_cover.is_some());
        let cover_valid: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM faces WHERE id = ?1 AND person_id = ?2 AND is_ignored = 0",
                params![mom_cover.unwrap(), mom_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cover_valid, 1);

        // Dad is in a distinct group from Mom's auto faces
        let mom_auto_pid: i64 = conn
            .query_row("SELECT person_id FROM faces WHERE id = ?1", params![f_mom_auto], |r| r.get(0))
            .unwrap();
        let mom_close_pid: i64 = conn
            .query_row("SELECT person_id FROM faces WHERE id = ?1", params![f_mom_close], |r| r.get(0))
            .unwrap();
        let dad_pid: i64 = conn
            .query_row("SELECT person_id FROM faces WHERE id = ?1", params![f_dad], |r| r.get(0))
            .unwrap();
        assert_eq!(mom_auto_pid, mom_close_pid);
        assert_ne!(dad_pid, mom_id);
        assert_ne!(dad_pid, mom_auto_pid);
    }

    #[test]
    fn incremental_assign_matches_existing_or_creates_new() {
        let (conn, mids) = setup_db_with_media(3);
        let v1 = basis_vec(0);
        let v1_near = vec_at_cos(0, 1, 0.85);
        let v2 = basis_vec(8);

        let f1 = insert_face(&conn, mids[0], None, &v1, 0.96, false, false);
        let f2 = insert_face(&conn, mids[1], None, &v1_near, 0.95, false, false);
        let f3 = insert_face(&conn, mids[2], None, &v2, 0.94, false, false);

        let p1 = assign_new_face_to_cluster(&conn, f1, &v1, "balanced").unwrap();
        let p2 = assign_new_face_to_cluster(&conn, f2, &v1_near, "balanced").unwrap();
        let p3 = assign_new_face_to_cluster(&conn, f3, &v2, "balanced").unwrap();

        assert_eq!(p1, p2);
        assert_ne!(p1, p3);
    }

    #[test]
    fn named_anchor_centroid_preserves_weight_and_resists_drift() {
        // Named anchor at 0° with 0 manual faces.
        // Auto face f1 at 50° has cos(0°, 50°) ≈ 0.643 >= 0.50 (matches anchor).
        // Auto face f2 at 100° has cos(50°, 100°) ≈ 0.643 >= 0.50 (would wrongly merge if anchor centroid
        // were discarded on f1!), whereas cos(avg(0°, 50°)=25°, 100°) = cos(75°) ≈ 0.259 < 0.50 -> must split!
        let (conn, mids) = setup_db_with_media(2);
        let angle_vec = |deg: f32| -> Vec<f32> {
            let rad = deg.to_radians();
            let mut v = vec![0.0f32; 512];
            v[0] = rad.cos();
            v[1] = rad.sin();
            v
        };
        let anchor_vec = angle_vec(0.0);
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('錨點人物', NULL, 0, '2026-01-01', 0, ?1)",
            params![embedding_to_le_bytes(&anchor_vec)],
        )
        .unwrap();
        let anchor_pid = conn.last_insert_rowid();

        let f1 = insert_face(&conn, mids[0], None, &angle_vec(50.0), 0.98, false, false);
        let f2 = insert_face(&conn, mids[1], None, &angle_vec(100.0), 0.95, false, false);

        let stats = recluster_faces(&conn, "balanced").unwrap();
        assert_eq!(stats.person_count, 2, "anchor centroid weight must prevent drift into 100° face");

        let p_of = |fid: i64| -> i64 {
            conn.query_row("SELECT person_id FROM faces WHERE id = ?1", params![fid], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(p_of(f1), anchor_pid);
        assert_ne!(p_of(f2), anchor_pid);
    }

    #[test]
    fn batch_removed_manual_unassigned_faces_are_not_reabsorbed() {
        let (conn, mids) = setup_db_with_media(3);
        let v_a1 = basis_vec(0);
        let v_a2 = vec_at_cos(0, 1, 0.96); // very close to a1 — would re-merge if not protected
        let v_a3 = vec_at_cos(0, 2, 0.94);

        let f1 = insert_face(&conn, mids[0], None, &v_a1, 0.98, false, false);
        let f2 = insert_face(&conn, mids[1], None, &v_a2, 0.96, false, false);
        let f3 = insert_face(&conn, mids[2], None, &v_a3, 0.94, false, false);

        let initial = cluster_unassigned_faces(&conn, "balanced").unwrap();
        assert_eq!(initial.person_count, 1);

        let pid: i64 = conn
            .query_row("SELECT person_id FROM faces WHERE id = ?1", params![f1], |r| r.get(0))
            .unwrap();
        // Name the source person so recluster_faces keeps it as an anchor (matches removing a
        // misclassified photo from a named album; otherwise the removed manual face would be the only anchor).
        conn.execute(
            "UPDATE persons SET name = '原人物', is_unnamed = 0 WHERE id = ?1",
            params![pid],
        )
        .unwrap();

        let res = queries::batch_remove_media_from_person(&conn, pid, &[mids[1]]).unwrap();
        assert_eq!(res.removed_faces, 1);
        assert_eq!(res.affected_media, 1);
        assert!(!res.person_deleted);
        let new_pid = res.new_person_id.expect("Option 5A must create 1 new unnamed person");
        assert_ne!(new_pid, pid);

        let check_removed = || -> (Option<i64>, i64) {
            conn.query_row(
                "SELECT person_id, is_manual FROM faces WHERE id = ?1",
                params![f2],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };
        assert_eq!(check_removed(), (Some(new_pid), 1));

        // Running cluster_unassigned_faces (even loose) must NOT reabsorb manually moved face back into pid
        let _ = cluster_unassigned_faces(&conn, "loose").unwrap();
        assert_eq!(check_removed(), (Some(new_pid), 1));

        // Running recluster_faces (even loose) must NOT reabsorb manually moved face back into pid
        let _ = recluster_faces(&conn, "loose").unwrap();
        assert_eq!(check_removed(), (Some(new_pid), 1));

        // Remaining automatic faces stay clustered in original person, separate from new_pid
        let p1: Option<i64> = conn
            .query_row("SELECT person_id FROM faces WHERE id = ?1", params![f1], |r| r.get(0))
            .unwrap();
        let p3: Option<i64> = conn
            .query_row("SELECT person_id FROM faces WHERE id = ?1", params![f3], |r| r.get(0))
            .unwrap();
        assert_eq!(p1, Some(pid));
        assert_eq!(p3, Some(pid));
        assert_ne!(p1, Some(new_pid));
    }

    #[test]
    fn weighted_centroid_and_batched_clustering_over_500_faces() {
        // Weighted centroid preserves inertia of large existing cluster against 1 outlier
        let base = basis_vec(0);
        let mut weighted = RunningCluster::from_weighted_centroid(1, base.clone(), 100);
        weighted.add(&basis_vec(1));
        assert!(
            cosine_similarity(&weighted.centroid, &base) > 0.999,
            "100-face weighted centroid must barely move from 1 new face"
        );

        // Insert 560 faces spanning > 1 batch (batch_size = 500): 280 of person A, 280 of person B
        let (conn, mids) = setup_db_with_media(560);
        let v_a = basis_vec(0);
        conn.execute(
            "INSERT INTO persons (name, cover_face_id, is_hidden, created_at, is_unnamed, centroid)
             VALUES ('SeedA', NULL, 0, '2026-01-01', 0, ?1)",
            params![embedding_to_le_bytes(&v_a)],
        )
        .unwrap();
        let pid_a = conn.last_insert_rowid();
        // Pin an explicit cover face on SeedA to verify COALESCE preserves it
        let cover_a = insert_face(&conn, mids[0], Some(pid_a), &v_a, 0.99, true, false);
        conn.execute(
            "UPDATE persons SET cover_face_id = ?2 WHERE id = ?1",
            params![pid_a, cover_a],
        )
        .unwrap();

        for i in 1..280 {
            let v = vec_at_cos(0, 1 + (i % 4), 0.92);
            insert_face(&conn, mids[i], None, &v, 0.90, false, false);
        }
        for i in 280..560 {
            let v = vec_at_cos(3, 5 + (i % 4), 0.92);
            insert_face(&conn, mids[i], None, &v, 0.88, false, false);
        }

        let stats = cluster_unassigned_faces(&conn, "balanced").unwrap();
        assert_eq!(stats.total_faces, 560);
        assert_eq!(stats.assigned_faces, 560);
        assert_eq!(stats.person_count, 2);

        // Explicit cover_face_id must be preserved on SeedA
        let kept_cover: Option<i64> = conn
            .query_row("SELECT cover_face_id FROM persons WHERE id = ?1", params![pid_a], |r| r.get(0))
            .unwrap();
        assert_eq!(kept_cover, Some(cover_a));
    }

    #[test]
    fn cosine_similarity_unrolled_f32_accuracy_and_edges() {
        assert_eq!(cosine_similarity(&[], &[]), -1.0);
        assert_eq!(cosine_similarity(&[1.0, 0.0], &[1.0]), -1.0);
        assert!((cosine_similarity(&basis_vec(0), &basis_vec(0)) - 1.0).abs() < 1e-6);
        assert!(cosine_similarity(&basis_vec(0), &basis_vec(1)).abs() < 1e-6);
        let neg: Vec<f32> = basis_vec(0).into_iter().map(|v| -v).collect();
        assert!((cosine_similarity(&basis_vec(0), &neg) + 1.0).abs() < 1e-6);

        // Non-multiple-of-4 length checks remainder loop
        let a = [0.6f32, 0.8, 0.0, 0.0, 0.0];
        let b = [0.6f32, 0.8, 0.0, 0.0, 0.0];
        assert!((cosine_similarity(&a, &b) - 1.0).abs() < 1e-6);

        // 512-dim normalized comparison against f64 dot product
        let mut v1 = (0..512).map(|i| ((i as f32) * 0.13).sin()).collect::<Vec<_>>();
        let mut v2 = (0..512).map(|i| ((i as f32) * 0.27).cos()).collect::<Vec<_>>();
        l2_normalize(&mut v1).unwrap();
        l2_normalize(&mut v2).unwrap();
        let ref_dot: f64 = v1.iter().zip(v2.iter()).map(|(&x, &y)| (x as f64) * (y as f64)).sum();
        assert!((cosine_similarity(&v1, &v2) - (ref_dot as f32)).abs() < 1e-5);
    }

    #[test]
    fn batched_clustering_aborts_safely_when_persons_delete_gen_changes() {
        let (conn, mids) = setup_db_with_media(10);
        let v_a = basis_vec(0);
        for &mid in &mids {
            insert_face(&conn, mid, None, &v_a, 0.90, false, false);
        }
        let db = Mutex::new(conn);
        let gen = AtomicU64::new(1);

        // Simulate persons_delete_gen changing after 1st check -> breaks without error or FK failure
        let check_calls = std::cell::Cell::new(0usize);
        let stats = cluster_unassigned_faces_batched(&db, "balanced", 2, &gen, || {
            let n = check_calls.get() + 1;
            check_calls.set(n);
            if n == 2 {
                gen.fetch_add(1, Ordering::Relaxed);
            }
            false
        })
        .unwrap();
        assert_eq!(stats.total_faces, 10);
        assert_eq!(stats.assigned_faces, 0);
    }
}
