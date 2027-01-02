use std::collections::{HashMap, HashSet};

use chrono::{Datelike, Local, NaiveDate, NaiveDateTime};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::db::queries;

pub const SETTING_MEMORIES_ENABLED: &str = "memories_enabled";
pub const SETTING_MEMORIES_LAST_SEEN_DATE: &str = "memories_last_seen_date";

const MIN_LONG_EDGE_PX: i64 = 600;
const MAX_ASPECT_RATIO: f64 = 3.5;
const BURST_DAY_NO_EXIF_THRESHOLD: usize = 100;
const ANTI_BURST_WINDOW_SECS: i64 = 300;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoriesSettingsDto {
    pub enabled: bool,
    pub last_seen_date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCardDto {
    pub id: String,
    pub slot: String,
    pub title_key: String,
    pub title_params: HashMap<String, String>,
    pub person_id: Option<i64>,
    pub person_name: Option<String>,
    pub folder_id: Option<i64>,
    pub folder_name: Option<String>,
    pub year: Option<i32>,
    pub month: Option<i32>,
    pub span_years: Option<i32>,
    pub subtitle_hint: Option<String>,
    pub cover_media_id: i64,
    pub media_ids: Vec<i64>,
    pub item_count: usize,
    pub can_shuffle: bool,
    pub date_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoriesOverviewDto {
    pub enabled: bool,
    pub date_key: String,
    pub last_seen_date: String,
    pub has_unseen: bool,
    pub cards: Vec<MemoryCardDto>,
}

#[derive(Debug, Clone)]
struct CandidateImage {
    id: i64,
    folder_id: i64,
    folder_name: String,
    folder_last_scanned_year: Option<i32>,
    mtime: i64,
    taken_date: Option<NaiveDate>,
    taken_ts_secs: Option<i64>,
    has_camera_exif: bool,
    is_burst_copy_day: bool,
    base_score: i32,
}

#[derive(Debug, Clone)]
struct PersonCandidate {
    id: i64,
    name: String,
    is_favorite: bool,
}

fn fnv1a_hash(input: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

#[derive(Clone)]
struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    }

    fn shuffle<T>(&mut self, slice: &mut [T]) {
        if slice.len() <= 1 {
            return;
        }
        for i in (1..slice.len()).rev() {
            let j = (self.next_u64() as usize) % (i + 1);
            slice.swap(i, j);
        }
    }
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn parse_exif_has_camera(exif_json: Option<&str>) -> bool {
    let Some(raw) = exif_json else {
        return false;
    };
    let bytes = raw.as_bytes();
    let needle = b"\"camera\"";
    let mut search_from = 0usize;

    while let Some(rel) = raw[search_from..].find("\"camera\"") {
        let start = search_from + rel;
        let end = start + needle.len();
        search_from = end;

        // Verify previous non-whitespace byte is '{' or ',' so we match a JSON object key
        let prev_non_ws = bytes[..start]
            .iter()
            .rev()
            .find(|b| !b.is_ascii_whitespace())
            .copied();
        if !matches!(prev_non_ws, Some(b'{') | Some(b',')) {
            continue;
        }

        // Skip optional whitespace before ':'
        let mut idx = end;
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx >= bytes.len() || bytes[idx] != b':' {
            continue;
        }
        idx += 1;

        // Skip optional whitespace after ':'
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx >= bytes.len() || bytes[idx] != b'"' {
            return false;
        }
        idx += 1;

        // Scan JSON string value until closing unescaped quote
        let mut has_non_ws = false;
        let mut chars = raw[idx..].char_indices();
        while let Some((_, ch)) = chars.next() {
            if ch == '\\' {
                let Some((_, escaped)) = chars.next() else {
                    return false;
                };
                match escaped {
                    't' | 'r' | 'n' => {}
                    'u' => {
                        let mut hex_buf = String::with_capacity(4);
                        for _ in 0..4 {
                            if let Some((_, h)) = chars.next() {
                                hex_buf.push(h);
                            }
                        }
                        if let Ok(code) = u32::from_str_radix(&hex_buf, 16) {
                            if let Some(decoded) = char::from_u32(code) {
                                if !decoded.is_whitespace() {
                                    has_non_ws = true;
                                }
                            }
                        }
                    }
                    other => {
                        if !other.is_whitespace() {
                            has_non_ws = true;
                        }
                    }
                }
            } else if ch == '"' {
                return has_non_ws;
            } else if !ch.is_whitespace() {
                has_non_ws = true;
            }
        }
        return false;
    }

    false
}

fn parse_taken_date(taken_at: Option<&str>) -> Option<NaiveDate> {
    let s = taken_at?;
    if s.len() < 10 {
        return None;
    }
    NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d").ok()
}

fn parse_taken_ts_secs(taken_at: Option<&str>) -> Option<i64> {
    let s = taken_at?.trim();
    if s.len() >= 19 {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&s[..19], "%Y-%m-%dT%H:%M:%S") {
            return Some(dt.and_utc().timestamp());
        }
        if let Ok(dt) = NaiveDateTime::parse_from_str(&s[..19], "%Y-%m-%d %H:%M:%S") {
            return Some(dt.and_utc().timestamp());
        }
    }
    if s.len() >= 10 {
        if let Ok(d) = NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d") {
            return Some(d.and_hms_opt(12, 0, 0)?.and_utc().timestamp());
        }
    }
    None
}

fn parse_year_prefix(s: Option<&str>) -> Option<i32> {
    let raw = s?;
    if raw.len() < 4 {
        return None;
    }
    raw[..4].parse::<i32>().ok().filter(|&y| (1970..=2200).contains(&y))
}

fn mtime_year(mtime: i64) -> Option<i32> {
    if mtime <= 0 {
        return None;
    }
    // Support both Unix seconds and milliseconds
    let secs = if mtime > 10_000_000_000 {
        mtime / 1000
    } else {
        mtime
    };
    chrono::DateTime::from_timestamp(secs, 0)
        .map(|dt| dt.year())
        .filter(|&y| (1970..=2200).contains(&y))
}

fn passes_quality_filter(width: Option<i64>, height: Option<i64>) -> bool {
    if let (Some(w), Some(h)) = (width, height) {
        if w > 0 && h > 0 {
            let max_edge = w.max(h);
            let min_edge = w.min(h);
            if max_edge < MIN_LONG_EDGE_PX {
                return false;
            }
            if (max_edge as f64) / (min_edge as f64) > MAX_ASPECT_RATIO {
                return false;
            }
        }
    }
    true
}

/// Checks if `d` falls within ±`window_days` of `today`'s month/day across year boundaries.
fn is_within_day_window(d: NaiveDate, today: NaiveDate, window_days: i64) -> bool {
    for yr in [today.year() - 1, today.year(), today.year() + 1] {
        let candidate_opt = NaiveDate::from_ymd_opt(yr, d.month(), d.day()).or_else(|| {
            if d.month() == 2 && d.day() == 29 {
                NaiveDate::from_ymd_opt(yr, 2, 28)
            } else {
                None
            }
        });
        if let Some(mapped) = candidate_opt {
            if (mapped - today).num_days().abs() <= window_days {
                return true;
            }
        }
    }
    false
}

/// Applies 5-minute anti-burst deduplication keeping the highest-scoring item in each window.
/// If deduplication drops the count below `min_target`, backfills the highest-scoring excluded
/// items so valid memories aren't starved by rapid bursts.
fn anti_burst_dedup(items: &[CandidateImage], min_target: usize) -> Vec<CandidateImage> {
    if items.len() <= 1 {
        return items.to_vec();
    }
    let mut with_ts: Vec<&CandidateImage> = Vec::new();
    let mut without_ts: Vec<&CandidateImage> = Vec::new();
    for item in items {
        if item.taken_ts_secs.is_some() {
            with_ts.push(item);
        } else {
            without_ts.push(item);
        }
    }
    with_ts.sort_by_key(|c| (c.taken_ts_secs.unwrap_or(0), c.id));

    let mut kept: Vec<CandidateImage> = Vec::new();
    let mut excluded: Vec<CandidateImage> = Vec::new();

    let mut window_start_ts: Option<i64> = None;
    let mut best_in_window: Option<&CandidateImage> = None;

    for item in with_ts {
        let ts = item.taken_ts_secs.unwrap_or(0);
        match (window_start_ts, best_in_window) {
            (Some(ws), Some(best)) if ts - ws <= ANTI_BURST_WINDOW_SECS => {
                if (item.base_score, -item.id) > (best.base_score, -best.id) {
                    excluded.push(best.clone());
                    best_in_window = Some(item);
                } else {
                    excluded.push(item.clone());
                }
            }
            _ => {
                if let Some(prev) = best_in_window {
                    kept.push(prev.clone());
                }
                window_start_ts = Some(ts);
                best_in_window = Some(item);
            }
        }
    }
    if let Some(last) = best_in_window {
        kept.push(last.clone());
    }
    for item in without_ts {
        kept.push(item.clone());
    }

    if kept.len() < min_target && !excluded.is_empty() {
        excluded.sort_by(|a, b| (b.base_score, a.id).cmp(&(a.base_score, b.id)));
        let needed = min_target - kept.len();
        kept.extend(excluded.into_iter().take(needed));
    }

    kept
}

/// Picks up to `max_take` items deterministically, favoring higher scores while mixing with `rng`.
fn pick_weighted_sample(
    candidates: &[CandidateImage],
    max_take: usize,
    rng: &mut SplitMix64,
) -> Vec<CandidateImage> {
    if candidates.len() <= max_take {
        let mut all = candidates.to_vec();
        all.sort_by_key(|c| (c.taken_ts_secs.unwrap_or(0), c.id));
        return all;
    }

    let mut ranked: Vec<(i64, CandidateImage)> = candidates
        .iter()
        .map(|c| {
            // Deterministic weighted jitter so high-score items dominate while shuffle rotates picks
            let jitter = (rng.next_u64() % 45) as i64;
            let key = (c.base_score as i64) + jitter;
            (key, c.clone())
        })
        .collect();
    ranked.sort_by(|a, b| (b.0, a.1.id).cmp(&(a.0, b.1.id)));
    let mut picked: Vec<CandidateImage> = ranked.into_iter().take(max_take).map(|(_, c)| c).collect();
    picked.sort_by_key(|c| (c.taken_ts_secs.unwrap_or(0), c.id));
    picked
}

fn choose_cover_id(items: &[CandidateImage]) -> i64 {
    items
        .iter()
        .max_by_key(|c| (c.base_score, c.has_camera_exif, -c.id))
        .map(|c| c.id)
        .unwrap_or(0)
}

fn choose_target_count(min_c: usize, max_c: usize, available: usize, rng: &mut SplitMix64) -> usize {
    if available <= min_c {
        return available;
    }
    let span = (max_c.saturating_sub(min_c)) as u64 + 1;
    let target = min_c + ((rng.next_u64() % span) as usize);
    target.min(available)
}

pub fn get_memories_settings(conn: &Connection) -> Result<MemoriesSettingsDto, String> {
    let enabled = queries::get_setting(conn, SETTING_MEMORIES_ENABLED)?
        .map(|v| v != "0" && !v.eq_ignore_ascii_case("false"))
        .unwrap_or(true);
    let last_seen_date = queries::get_setting(conn, SETTING_MEMORIES_LAST_SEEN_DATE)?
        .unwrap_or_default();
    Ok(MemoriesSettingsDto {
        enabled,
        last_seen_date,
    })
}

pub fn set_memories_enabled(conn: &Connection, enabled: bool) -> Result<MemoriesSettingsDto, String> {
    queries::set_setting(conn, SETTING_MEMORIES_ENABLED, if enabled { "1" } else { "0" })?;
    get_memories_settings(conn)
}

pub fn mark_memories_seen(conn: &Connection, date_key: &str) -> Result<MemoriesSettingsDto, String> {
    let trimmed = date_key.trim();
    if trimmed.len() == 10 && NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_ok() {
        queries::set_setting(conn, SETTING_MEMORIES_LAST_SEEN_DATE, trimmed)?;
    } else {
        let today = Local::now().date_naive().format("%Y-%m-%d").to_string();
        queries::set_setting(conn, SETTING_MEMORIES_LAST_SEEN_DATE, &today)?;
    }
    get_memories_settings(conn)
}

fn load_candidates(
    conn: &Connection,
) -> Result<(Vec<CandidateImage>, HashMap<i64, Vec<i64>>, Vec<PersonCandidate>), String> {
    // Load edit recipe media IDs
    let mut recipe_ids: HashSet<i64> = HashSet::new();
    {
        let mut stmt = conn
            .prepare("SELECT media_id FROM edit_recipes")
            .map_err(|e| format!("Failed to load edit_recipes for memories: {}", e))?;
        let iter = stmt
            .query_map([], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        for id in iter.flatten() {
            recipe_ids.insert(id);
        }
    }

    // Load face -> person flags per media_id
    let mut media_has_fav_person: HashSet<i64> = HashSet::new();
    let mut media_has_named_person: HashSet<i64> = HashSet::new();
    let mut person_media_map: HashMap<i64, Vec<i64>> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT f.media_id, p.id, p.is_unnamed, p.is_hidden, p.is_favorite
                 FROM faces f
                 JOIN persons p ON p.id = f.person_id
                 WHERE f.is_ignored = 0 AND p.is_hidden = 0
                   AND (p.is_favorite = 1 OR p.is_unnamed = 0)",
            )
            .map_err(|e| format!("Failed to load face metadata for memories: {}", e))?;
        let iter = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)? != 0,
                    r.get::<_, i64>(3)? != 0,
                    r.get::<_, i64>(4)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in iter.flatten() {
            let (media_id, person_id, is_unnamed, _is_hidden, is_favorite) = row;
            if is_favorite {
                media_has_fav_person.insert(media_id);
            }
            if !is_unnamed {
                media_has_named_person.insert(media_id);
            }
            person_media_map.entry(person_id).or_default().push(media_id);
        }
    }

    // Load candidate persons (favorite first, then named non-hidden)
    let mut persons: Vec<PersonCandidate> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT p.id, p.name, p.is_favorite
                 FROM persons p
                 WHERE p.is_hidden = 0 AND (p.is_favorite = 1 OR p.is_unnamed = 0)
                 ORDER BY p.is_favorite DESC, p.id ASC",
            )
            .map_err(|e| format!("Failed to load candidate persons for memories: {}", e))?;
        let iter = stmt
            .query_map([], |r| {
                Ok(PersonCandidate {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    is_favorite: r.get::<_, i64>(2)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        for p in iter.flatten() {
            persons.push(p);
        }
    }

    // Load all image items passing base quality filters
    let mut raw_items: Vec<(CandidateImage, Option<String>)> = Vec::new();
    let mut no_exif_day_counts: HashMap<String, usize> = HashMap::new();

    {
        let mut stmt = conn
            .prepare(
                "SELECT m.id, m.folder_id, f.name, f.last_scanned_at, m.mtime,
                        m.width, m.height, m.taken_at, m.exif_json, m.is_favorite
                 FROM media_items m
                 JOIN folders f ON f.id = m.folder_id
                 WHERE m.media_type = 'image'",
            )
            .map_err(|e| format!("Failed to load candidate images for memories: {}", e))?;
        let iter = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, i64>(9)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;

        for row in iter.flatten() {
            let (
                id,
                folder_id,
                folder_name,
                folder_last_scanned_at,
                mtime,
                width,
                height,
                taken_at,
                exif_json,
                is_favorite,
            ) = row;

            if !passes_quality_filter(width, height) {
                continue;
            }

            let has_camera_exif = parse_exif_has_camera(exif_json.as_deref());
            let day_key = taken_at
                .as_deref()
                .filter(|s| s.len() >= 10)
                .map(|s| s[..10].to_string());
            if !has_camera_exif {
                if let Some(ref dk) = day_key {
                    *no_exif_day_counts.entry(dk.clone()).or_insert(0) += 1;
                }
            }

            let mut base_score = 0i32;
            if is_favorite {
                base_score += 50;
            }
            if recipe_ids.contains(&id) {
                base_score += 20;
            }
            if media_has_fav_person.contains(&id) {
                base_score += 35;
            }
            if media_has_named_person.contains(&id) {
                base_score += 15;
            }
            if has_camera_exif {
                base_score += 10;
            }

            let taken_date = parse_taken_date(taken_at.as_deref());
            let taken_ts_secs = parse_taken_ts_secs(taken_at.as_deref());

            raw_items.push((
                CandidateImage {
                    id,
                    folder_id,
                    folder_name,
                    folder_last_scanned_year: parse_year_prefix(folder_last_scanned_at.as_deref()),
                    mtime,
                    taken_date,
                    taken_ts_secs,
                    has_camera_exif,
                    is_burst_copy_day: false,
                    base_score,
                },
                day_key,
            ));
        }
    }

    // Apply downweight penalty for camera-less bulk-copied days (>= 100 images on same date)
    let mut items: Vec<CandidateImage> = Vec::with_capacity(raw_items.len());
    for (mut item, day_key) in raw_items {
        if !item.has_camera_exif {
            if let Some(dk) = day_key {
                if no_exif_day_counts.get(&dk).copied().unwrap_or(0) >= BURST_DAY_NO_EXIF_THRESHOLD
                {
                    item.is_burst_copy_day = true;
                    item.base_score -= 60;
                }
            }
        }
        items.push(item);
    }

    Ok((items, person_media_map, persons))
}

pub fn get_memories_overview_for_date(
    conn: &Connection,
    today: NaiveDate,
    seed_salt: i64,
) -> Result<MemoriesOverviewDto, String> {
    let settings = get_memories_settings(conn)?;
    let date_key = today.format("%Y-%m-%d").to_string();

    if !settings.enabled {
        return Ok(MemoriesOverviewDto {
            enabled: false,
            date_key,
            last_seen_date: settings.last_seen_date,
            has_unseen: false,
            cards: Vec::new(),
        });
    }

    let (items, person_media_map, persons) = load_candidates(conn)?;
    let item_by_id: HashMap<i64, &CandidateImage> = items.iter().map(|i| (i.id, i)).collect();
    let iso_week = today.iso_week();
    let week_key = format!("{}-W{:02}", iso_week.year(), iso_week.week());

    let mut used_ids: HashSet<i64> = HashSet::new();
    let mut cards: Vec<MemoryCardDto> = Vec::new();

    // -------------------------------------------------------------------------
    // Slot 1: On This Day (那年今日) — past years exact MM-DD (non-leap Feb 28 includes Feb 29)
    // Threshold >= 1, cap 60, can_shuffle = false
    // -------------------------------------------------------------------------
    {
        let include_feb29 = today.month() == 2 && today.day() == 28 && !is_leap_year(today.year());
        let matches: Vec<CandidateImage> = items
            .iter()
            .filter(|c| {
                if let Some(d) = c.taken_date {
                    if d.year() >= today.year() {
                        return false;
                    }
                    let exact = d.month() == today.month() && d.day() == today.day();
                    let leap_folded = include_feb29 && d.month() == 2 && d.day() == 29;
                    exact || leap_folded
                } else {
                    false
                }
            })
            .cloned()
            .collect();

        if !matches.is_empty() {
            let deduped = anti_burst_dedup(&matches, 1);
            let mut rng = SplitMix64::new(fnv1a_hash(&format!("{}|on_this_day", date_key)));
            let picked = pick_weighted_sample(&deduped, 60, &mut rng);
            let oldest_year = picked
                .iter()
                .filter_map(|c| c.taken_date.map(|d| d.year()))
                .min();
            let span_years = oldest_year.map(|y| (today.year() - y).max(1));
            let cover_media_id = choose_cover_id(&picked);
            let media_ids: Vec<i64> = picked.iter().map(|c| c.id).collect();
            for &id in &media_ids {
                used_ids.insert(id);
            }
            let mut title_params = HashMap::new();
            title_params.insert("month".to_string(), today.month().to_string());
            title_params.insert("day".to_string(), today.day().to_string());
            if let Some(span) = span_years {
                title_params.insert("spanYears".to_string(), span.to_string());
            }
            cards.push(MemoryCardDto {
                id: format!("on-this-day-{}", date_key),
                slot: "on_this_day".to_string(),
                title_key: "memories.slot.onThisDay".to_string(),
                title_params,
                person_id: None,
                person_name: None,
                folder_id: None,
                folder_name: None,
                year: oldest_year,
                month: Some(today.month() as i32),
                span_years,
                subtitle_hint: oldest_year.map(|y| y.to_string()),
                cover_media_id,
                item_count: media_ids.len(),
                media_ids,
                can_shuffle: false,
                date_key: date_key.clone(),
            });
        }
    }

    // -------------------------------------------------------------------------
    // Slot 2: This Week / This Month (往年這週／本月補位)
    // Exclude Slot 1 IDs. Past years ±3 days; if < 6 fall back to same MM.
    // Threshold >= 6, sample 24..=36, can_shuffle = false
    // -------------------------------------------------------------------------
    {
        let week_matches: Vec<CandidateImage> = items
            .iter()
            .filter(|c| {
                !used_ids.contains(&c.id)
                    && c.taken_date
                        .map(|d| d.year() < today.year() && is_within_day_window(d, today, 3))
                        .unwrap_or(false)
            })
            .cloned()
            .collect();

        let (slot_name, title_key, chosen_pool) = if week_matches.len() >= 6 {
            ("this_week", "memories.slot.thisWeek", week_matches)
        } else {
            let month_matches: Vec<CandidateImage> = items
                .iter()
                .filter(|c| {
                    !used_ids.contains(&c.id)
                        && c.taken_date
                            .map(|d| d.year() < today.year() && d.month() == today.month())
                            .unwrap_or(false)
                })
                .cloned()
                .collect();
            ("this_month", "memories.slot.thisMonth", month_matches)
        };

        if chosen_pool.len() >= 6 {
            let deduped = anti_burst_dedup(&chosen_pool, 6);
            let mut rng = SplitMix64::new(fnv1a_hash(&format!("{}|{}", date_key, slot_name)));
            let target = choose_target_count(24, 36, deduped.len(), &mut rng);
            let picked = pick_weighted_sample(&deduped, target, &mut rng);
            if picked.len() >= 6 {
                let oldest_year = picked
                    .iter()
                    .filter_map(|c| c.taken_date.map(|d| d.year()))
                    .min();
                let cover_media_id = choose_cover_id(&picked);
                let media_ids: Vec<i64> = picked.iter().map(|c| c.id).collect();
                for &id in &media_ids {
                    used_ids.insert(id);
                }
                let mut title_params = HashMap::new();
                title_params.insert("month".to_string(), today.month().to_string());
                cards.push(MemoryCardDto {
                    id: format!("{}-{}", slot_name.replace('_', "-"), date_key),
                    slot: slot_name.to_string(),
                    title_key: title_key.to_string(),
                    title_params,
                    person_id: None,
                    person_name: None,
                    folder_id: None,
                    folder_name: None,
                    year: oldest_year,
                    month: Some(today.month() as i32),
                    span_years: oldest_year.map(|y| (today.year() - y).max(1)),
                    subtitle_hint: None,
                    cover_media_id,
                    item_count: media_ids.len(),
                    media_ids,
                    can_shuffle: false,
                    date_key: date_key.clone(),
                });
            }
        }
    }

    // -------------------------------------------------------------------------
    // Slot 3: Person Spotlight (人物時光)
    // Priority: favorite persons; fallback: named non-hidden persons.
    // Rotate by ISO week + seed_salt. Same month past years >= 8, else cross-year >= 6.
    // Sample 24..=36, can_shuffle = true
    // -------------------------------------------------------------------------
    {
        let fav_persons: Vec<&PersonCandidate> =
            persons.iter().filter(|p| p.is_favorite).collect();
        let named_persons: Vec<&PersonCandidate> =
            persons.iter().filter(|p| !p.is_favorite).collect();
        let pool_order: Vec<&PersonCandidate> = if !fav_persons.is_empty() {
            fav_persons
                .into_iter()
                .chain(named_persons.into_iter())
                .collect()
        } else {
            named_persons
        };

        // Preserve favorite priority group first when rotating
        let fav_count = persons.iter().filter(|p| p.is_favorite).count();
        let mut rotated: Vec<&PersonCandidate> = Vec::with_capacity(pool_order.len());
        if fav_count > 0 {
            let mut fav_slice = pool_order[..fav_count].to_vec();
            let mut rng_fav =
                SplitMix64::new(fnv1a_hash(&format!("{}|person_fav|{}", week_key, seed_salt)));
            rng_fav.shuffle(&mut fav_slice);
            rotated.extend(fav_slice);
            if fav_count < pool_order.len() {
                let mut rest_slice = pool_order[fav_count..].to_vec();
                let mut rng_rest = SplitMix64::new(fnv1a_hash(&format!(
                    "{}|person_named|{}",
                    week_key, seed_salt
                )));
                rng_rest.shuffle(&mut rest_slice);
                rotated.extend(rest_slice);
            }
        } else {
            rotated = pool_order;
            let mut rng_p =
                SplitMix64::new(fnv1a_hash(&format!("{}|person|{}", week_key, seed_salt)));
            rng_p.shuffle(&mut rotated);
        }

        for person in rotated {
            let Some(mids) = person_media_map.get(&person.id) else {
                continue;
            };
            let p_items: Vec<CandidateImage> = mids
                .iter()
                .filter(|id| !used_ids.contains(id))
                .filter_map(|id| item_by_id.get(id).copied().cloned())
                .collect();

            let same_month: Vec<CandidateImage> = p_items
                .iter()
                .filter(|c| {
                    c.taken_date
                        .map(|d| d.year() < today.year() && d.month() == today.month())
                        .unwrap_or(false)
                })
                .cloned()
                .collect();

            let (chosen_pool, min_req, is_same_month) = if same_month.len() >= 8 {
                (same_month, 8, true)
            } else if p_items.len() >= 6 {
                (p_items, 6, false)
            } else {
                continue;
            };

            let deduped = anti_burst_dedup(&chosen_pool, min_req);
            let mut rng = SplitMix64::new(fnv1a_hash(&format!(
                "{}|person_spotlight|{}|{}",
                week_key, person.id, seed_salt
            )));
            let target = choose_target_count(24, 36, deduped.len(), &mut rng);
            let picked = pick_weighted_sample(&deduped, target, &mut rng);
            if picked.len() >= min_req {
                let cover_media_id = choose_cover_id(&picked);
                let media_ids: Vec<i64> = picked.iter().map(|c| c.id).collect();
                for &id in &media_ids {
                    used_ids.insert(id);
                }
                let mut title_params = HashMap::new();
                title_params.insert("name".to_string(), person.name.clone());
                if is_same_month {
                    title_params.insert("month".to_string(), today.month().to_string());
                }
                cards.push(MemoryCardDto {
                    id: format!("person-spotlight-{}", person.id),
                    slot: "person_spotlight".to_string(),
                    title_key: if is_same_month {
                        "memories.slot.personSpotlightMonth".to_string()
                    } else {
                        "memories.slot.personSpotlight".to_string()
                    },
                    title_params,
                    person_id: Some(person.id),
                    person_name: Some(person.name.clone()),
                    folder_id: None,
                    folder_name: None,
                    year: None,
                    month: if is_same_month {
                        Some(today.month() as i32)
                    } else {
                        None
                    },
                    span_years: None,
                    subtitle_hint: None,
                    cover_media_id,
                    item_count: media_ids.len(),
                    media_ids,
                    can_shuffle: true,
                    date_key: date_key.clone(),
                });
                break;
            }
        }
    }

    // -------------------------------------------------------------------------
    // Slot 4: Revisit Moment (重溫一場回憶)
    // Single folder from >= 1 year ago (taken_at, or fallback to folder last_scanned_at / earliest mtime year).
    // Threshold >= 12 unused items, sample 24..=40, can_shuffle = true
    // -------------------------------------------------------------------------
    {
        let cutoff_year = today.year() - 1;
        let mut by_folder: HashMap<i64, Vec<CandidateImage>> = HashMap::new();
        for c in &items {
            if used_ids.contains(&c.id) {
                continue;
            }
            by_folder.entry(c.folder_id).or_default().push(c.clone());
        }

        let mut old_folders: Vec<(i64, String, i32, Vec<CandidateImage>)> = Vec::new();
        for (folder_id, f_items) in by_folder {
            if f_items.len() < 12 {
                continue;
            }
            let earliest_taken_year = f_items.iter().filter_map(|c| c.taken_date.map(|d| d.year())).min();
            let earliest_mtime_year = f_items.iter().filter_map(|c| mtime_year(c.mtime)).min();
            let scanned_year = f_items[0].folder_last_scanned_year;
            let folder_year = earliest_taken_year.or(earliest_mtime_year).or(scanned_year);
            if let Some(yr) = folder_year {
                if yr <= cutoff_year {
                    let fname = f_items[0].folder_name.clone();
                    old_folders.push((folder_id, fname, yr, f_items));
                }
            }
        }

        old_folders.sort_by_key(|(fid, _, _, _)| *fid);
        if !old_folders.is_empty() {
            let mut rng_f = SplitMix64::new(fnv1a_hash(&format!(
                "{}|revisit_folders|{}",
                week_key, seed_salt
            )));
            rng_f.shuffle(&mut old_folders);

            for (folder_id, folder_name, folder_year, f_items) in old_folders {
                // Prefer non-burst-copy-day items first; keep burst-copy-day items as fallback for old folders
                let non_burst: Vec<CandidateImage> =
                    f_items.iter().filter(|c| !c.is_burst_copy_day).cloned().collect();
                let source_pool = if non_burst.len() >= 12 {
                    non_burst
                } else {
                    f_items
                };
                let deduped = anti_burst_dedup(&source_pool, 12);
                let mut rng = SplitMix64::new(fnv1a_hash(&format!(
                    "{}|revisit_moment|{}|{}",
                    week_key, folder_id, seed_salt
                )));
                let target = choose_target_count(24, 40, deduped.len(), &mut rng);
                let picked = pick_weighted_sample(&deduped, target, &mut rng);
                if picked.len() >= 12 {
                    let cover_media_id = choose_cover_id(&picked);
                    let media_ids: Vec<i64> = picked.iter().map(|c| c.id).collect();
                    for &id in &media_ids {
                        used_ids.insert(id);
                    }
                    let mut title_params = HashMap::new();
                    title_params.insert("folder".to_string(), folder_name.clone());
                    title_params.insert("year".to_string(), folder_year.to_string());
                    cards.push(MemoryCardDto {
                        id: format!("revisit-folder-{}", folder_id),
                        slot: "revisit_moment".to_string(),
                        title_key: "memories.slot.revisitMoment".to_string(),
                        title_params,
                        person_id: None,
                        person_name: None,
                        folder_id: Some(folder_id),
                        folder_name: Some(folder_name),
                        year: Some(folder_year),
                        month: None,
                        span_years: Some((today.year() - folder_year).max(1)),
                        subtitle_hint: Some(folder_year.to_string()),
                        cover_media_id,
                        item_count: media_ids.len(),
                        media_ids,
                        can_shuffle: true,
                        date_key: date_key.clone(),
                    });
                    break;
                }
            }
        }
    }

    // -------------------------------------------------------------------------
    // Slot 5: Year in Review (年度回顧 — seasonal: Dec 20..31 or Jan 1..10)
    // Threshold >= 15, sample 36..=48 distributed across months, can_shuffle = false
    // -------------------------------------------------------------------------
    let review_year: Option<i32> = if today.month() == 12 && today.day() >= 20 {
        Some(today.year())
    } else if today.month() == 1 && today.day() <= 10 {
        Some(today.year() - 1)
    } else {
        None
    };

    if let Some(target_year) = review_year {
        let unused_year_items: Vec<CandidateImage> = items
            .iter()
            .filter(|c| {
                !used_ids.contains(&c.id)
                    && c.taken_date.map(|d| d.year() == target_year).unwrap_or(false)
            })
            .cloned()
            .collect();
        let year_pool = if unused_year_items.len() >= 15 {
            unused_year_items
        } else {
            items
                .iter()
                .filter(|c| c.taken_date.map(|d| d.year() == target_year).unwrap_or(false))
                .cloned()
                .collect()
        };

        if year_pool.len() >= 15 {
            let deduped = anti_burst_dedup(&year_pool, 15);
            let mut rng = SplitMix64::new(fnv1a_hash(&format!(
                "{}|year_in_review|{}",
                target_year, date_key
            )));
            let target_count = choose_target_count(36, 48, deduped.len(), &mut rng);

            // Group by month and pick round-robin highest-scored candidates for balanced coverage
            let mut by_month: HashMap<u32, Vec<CandidateImage>> = HashMap::new();
            for c in deduped {
                let m = c.taken_date.map(|d| d.month()).unwrap_or(1);
                by_month.entry(m).or_default().push(c);
            }
            for bucket in by_month.values_mut() {
                bucket.sort_by(|a, b| (b.base_score, a.id).cmp(&(a.base_score, b.id)));
            }
            let mut picked: Vec<CandidateImage> = Vec::with_capacity(target_count);
            let mut round = 0usize;
            while picked.len() < target_count {
                let mut added_any = false;
                for m in 1..=12u32 {
                    if let Some(bucket) = by_month.get(&m) {
                        if let Some(item) = bucket.get(round) {
                            picked.push(item.clone());
                            added_any = true;
                            if picked.len() >= target_count {
                                break;
                            }
                        }
                    }
                }
                if !added_any {
                    break;
                }
                round += 1;
            }
            picked.sort_by_key(|c| (c.taken_ts_secs.unwrap_or(0), c.id));

            if picked.len() >= 15 {
                let cover_media_id = choose_cover_id(&picked);
                let media_ids: Vec<i64> = picked.iter().map(|c| c.id).collect();
                let mut title_params = HashMap::new();
                title_params.insert("year".to_string(), target_year.to_string());
                cards.push(MemoryCardDto {
                    id: format!("year-in-review-{}", target_year),
                    slot: "year_in_review".to_string(),
                    title_key: "memories.slot.yearInReview".to_string(),
                    title_params,
                    person_id: None,
                    person_name: None,
                    folder_id: None,
                    folder_name: None,
                    year: Some(target_year),
                    month: None,
                    span_years: None,
                    subtitle_hint: Some(target_year.to_string()),
                    cover_media_id,
                    item_count: media_ids.len(),
                    media_ids,
                    can_shuffle: false,
                    date_key: date_key.clone(),
                });
            }
        }
    }

    let has_unseen = settings.enabled && !cards.is_empty() && date_key != settings.last_seen_date;

    Ok(MemoriesOverviewDto {
        enabled: true,
        date_key,
        last_seen_date: settings.last_seen_date,
        has_unseen,
        cards,
    })
}

pub fn get_memories_overview(
    conn: &Connection,
    seed_salt: Option<i64>,
) -> Result<MemoriesOverviewDto, String> {
    let today = Local::now().date_naive();
    get_memories_overview_for_date(conn, today, seed_salt.unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema;
    use rusqlite::params;

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        schema::run_migrations(&conn).unwrap();
        conn
    }

    fn insert_root_and_folder(
        conn: &Connection,
        name: &str,
        full_path: &str,
        last_scanned_at: Option<&str>,
    ) -> (i64, i64) {
        conn.execute(
            "INSERT OR IGNORE INTO library_roots (path, label, created_at) VALUES ('C:\\\\Lib', 'Lib', '2020-01-01')",
            [],
        )
        .unwrap();
        let rid: i64 = conn
            .query_row("SELECT id FROM library_roots WHERE path = 'C:\\\\Lib'", [], |r| r.get(0))
            .unwrap();
        conn.execute(
            "INSERT INTO folders (root_id, parent_id, name, full_path, last_scanned_at)
             VALUES (?1, NULL, ?2, ?3, ?4)",
            params![rid, name, full_path, last_scanned_at],
        )
        .unwrap();
        (rid, conn.last_insert_rowid())
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_img(
        conn: &Connection,
        fid: i64,
        name: &str,
        taken_at: Option<&str>,
        w: Option<i64>,
        h: Option<i64>,
        exif_json: Option<&str>,
        is_fav: bool,
        mtime: i64,
    ) -> i64 {
        let fp = format!("C:\\\\Lib\\\\{}\\\\{}", fid, name);
        conn.execute(
            "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, width, height, taken_at, exif_json, is_favorite, updated_at)
             VALUES (?1, ?2, ?3, '.jpg', 'image', 1000, ?4, ?5, ?6, ?7, ?8, ?9, '2026-01-01')",
            params![fid, fp, name, mtime, w, h, taken_at, exif_json, if is_fav { 1 } else { 0 }],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn non_leap_feb28_folds_feb29_and_filters_small_and_tall() {
        let conn = setup_db();
        let (_, fid) = insert_root_and_folder(&conn, "Trip", "C:\\\\Lib\\\\Trip", None);

        // Leap day good photo -> MUST be included on 2026-02-28
        let leap_id = insert_img(
            &conn,
            fid,
            "leap.jpg",
            Some("2024-02-29T10:00:00"),
            Some(2000),
            Some(1500),
            Some(r#"{"camera":"Sony"}"#),
            false,
            100,
        );
        // Tiny photo < 600px -> excluded
        insert_img(
            &conn,
            fid,
            "tiny.jpg",
            Some("2024-02-28T10:00:00"),
            Some(400),
            Some(300),
            None,
            false,
            100,
        );
        // Tall screenshot aspect > 3.5 -> excluded
        insert_img(
            &conn,
            fid,
            "tall.jpg",
            Some("2024-02-28T11:00:00"),
            Some(800),
            Some(3000),
            None,
            false,
            100,
        );

        let ov = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 2, 28).unwrap(),
            0,
        )
        .unwrap();
        assert!(ov.enabled);
        assert!(ov.has_unseen);
        let otd = ov.cards.iter().find(|c| c.slot == "on_this_day").unwrap();
        assert_eq!(otd.media_ids, vec![leap_id]);
        assert!(!otd.can_shuffle);
        // No empty cards allowed
        assert!(ov.cards.iter().all(|c| c.item_count > 0 && !c.media_ids.is_empty()));
    }

    #[test]
    fn anti_burst_and_no_exif_bulk_day_downweight() {
        let conn = setup_db();
        let (_, fid) = insert_root_and_folder(&conn, "Burst", "C:\\\\Lib\\\\Burst", None);

        // Two photos 2 minutes apart: favorite should win 5-min anti-burst window
        let low_id = insert_img(
            &conn,
            fid,
            "b1.jpg",
            Some("2024-06-15T10:00:00"),
            Some(2000),
            Some(1500),
            None,
            false,
            100,
        );
        let fav_id = insert_img(
            &conn,
            fid,
            "b2.jpg",
            Some("2024-06-15T10:02:00"),
            Some(2000),
            Some(1500),
            Some(r#"{"camera":"Fuji"}"#),
            true,
            100,
        );
        // Distant photo > 5 min later
        let far_id = insert_img(
            &conn,
            fid,
            "b3.jpg",
            Some("2024-06-15T10:15:00"),
            Some(2000),
            Some(1500),
            None,
            false,
            100,
        );

        // Bulk-copied day with 105 camera-less photos
        for i in 0..105 {
            insert_img(
                &conn,
                fid,
                &format!("copy_{}.jpg", i),
                Some("2023-07-01T12:00:00"),
                Some(1200),
                Some(800),
                None,
                false,
                100,
            );
        }

        let (candidates, _, _) = load_candidates(&conn).unwrap();
        let by_id: HashMap<i64, CandidateImage> = candidates.into_iter().map(|c| (c.id, c)).collect();
        assert!(by_id[&fav_id].base_score > by_id[&low_id].base_score);

        let sample_burst = vec![by_id[&low_id].clone(), by_id[&fav_id].clone(), by_id[&far_id].clone()];
        let deduped = anti_burst_dedup(&sample_burst, 1);
        let ids: Vec<i64> = deduped.iter().map(|c| c.id).collect();
        assert!(ids.contains(&fav_id));
        assert!(ids.contains(&far_id));
        assert!(!ids.contains(&low_id));

        // Verify bulk-copy day was downweighted
        let copy_item = by_id.values().find(|c| c.is_burst_copy_day).unwrap();
        assert!(copy_item.base_score < 0);
    }

    #[test]
    fn cross_slot_dedup_and_thresholds_skip_empty_cards() {
        let conn = setup_db();
        let (_, fid) = insert_root_and_folder(&conn, "Small", "C:\\\\Lib\\\\Small", None);

        // 1 photo on this day + 5 other photos in the same month (< 6 remaining after slot 1)
        insert_img(
            &conn,
            fid,
            "otd.jpg",
            Some("2024-05-10T10:00:00"),
            Some(1600),
            Some(1200),
            Some(r#"{"camera":"Canon"}"#),
            false,
            100,
        );
        for i in 0..5 {
            insert_img(
                &conn,
                fid,
                &format!("m_{}.jpg", i),
                Some(&format!("2024-05-{}T10:00:00", 11 + i)),
                Some(1600),
                Some(1200),
                Some(r#"{"camera":"Canon"}"#),
                false,
                100,
            );
        }

        let ov = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 5, 10).unwrap(),
            0,
        )
        .unwrap();
        assert_eq!(ov.cards.len(), 1);
        assert_eq!(ov.cards[0].slot, "on_this_day");
        // No this_week/this_month because only 5 unused remain (< 6)
        assert!(ov.cards.iter().all(|c| c.slot != "this_week" && c.slot != "this_month"));
    }

    #[test]
    fn person_spotlight_prefers_favorite_and_revisit_handles_old_no_exif_folder() {
        let conn = setup_db();
        let (_, fid_old) = insert_root_and_folder(
            &conn,
            "OldScan",
            "C:\\\\Lib\\\\OldScan",
            Some("2023-05-01T00:00:00Z"),
        );

        // Old folder with 14 photos lacking taken_at (using old mtime year 2022)
        let old_mtime = NaiveDate::from_ymd_opt(2022, 3, 1)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        let mut old_ids = Vec::new();
        for i in 0..14 {
            old_ids.push(insert_img(
                &conn,
                fid_old,
                &format!("old_{}.jpg", i),
                None,
                Some(1600),
                Some(1200),
                None,
                false,
                old_mtime,
            ));
        }

        // Two persons: p_fav (favorite) and p_named (regular named)
        conn.execute(
            "INSERT INTO persons (name, is_unnamed, is_hidden, is_favorite, created_at) VALUES ('Fav', 0, 0, 1, '2024-01-01')",
            [],
        )
        .unwrap();
        let p_fav = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO persons (name, is_unnamed, is_hidden, is_favorite, created_at) VALUES ('Named', 0, 0, 0, '2024-01-01')",
            [],
        )
        .unwrap();
        let p_named = conn.last_insert_rowid();

        let (_, fid_p) = insert_root_and_folder(&conn, "People", "C:\\\\Lib\\\\People", None);
        for i in 0..8 {
            let mid = insert_img(
                &conn,
                fid_p,
                &format!("pf_{}.jpg", i),
                Some(&format!("2023-09-{}T10:00:00", 10 + i)),
                Some(1600),
                Some(1200),
                Some(r#"{"camera":"Sony"}"#),
                false,
                100,
            );
            conn.execute(
                "INSERT INTO faces (media_id, person_id, bbox_json, confidence, is_ignored) VALUES (?1, ?2, '{}', 0.9, 0)",
                params![mid, p_fav],
            )
            .unwrap();
            let mid2 = insert_img(
                &conn,
                fid_p,
                &format!("pn_{}.jpg", i),
                Some(&format!("2023-08-{}T10:00:00", 10 + i)),
                Some(1600),
                Some(1200),
                Some(r#"{"camera":"Sony"}"#),
                false,
                100,
            );
            conn.execute(
                "INSERT INTO faces (media_id, person_id, bbox_json, confidence, is_ignored) VALUES (?1, ?2, '{}', 0.9, 0)",
                params![mid2, p_named],
            )
            .unwrap();
        }

        let ov = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 4, 1).unwrap(),
            0,
        )
        .unwrap();
        let ps = ov.cards.iter().find(|c| c.slot == "person_spotlight").unwrap();
        assert_eq!(ps.person_id, Some(p_fav));
        assert!(ps.can_shuffle);

        let rev = ov.cards.iter().find(|c| c.slot == "revisit_moment").unwrap();
        assert_eq!(rev.folder_id, Some(fid_old));
        assert_eq!(rev.year, Some(2022));
        assert!(rev.item_count >= 12);
        assert!(rev.can_shuffle);
    }

    #[test]
    fn year_in_review_seasonal_window_and_seed_determinism() {
        let conn = setup_db();
        let (_, fid) = insert_root_and_folder(&conn, "Y2026", "C:\\\\Lib\\\\Y2026", None);
        for m in 1..=12 {
            for d in [5, 15] {
                insert_img(
                    &conn,
                    fid,
                    &format!("y_{}_{}.jpg", m, d),
                    Some(&format!("2026-{:02}-{:02}T10:00:00", m, d)),
                    Some(2000),
                    Some(1500),
                    Some(r#"{"camera":"Sony"}"#),
                    false,
                    100,
                );
            }
        }

        // Outside window (Dec 19): no year_in_review
        let off = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 12, 19).unwrap(),
            0,
        )
        .unwrap();
        assert!(off.cards.iter().all(|c| c.slot != "year_in_review"));

        // Inside Dec window (Dec 25): reviews 2026
        let dec = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 12, 25).unwrap(),
            0,
        )
        .unwrap();
        let yir_dec = dec.cards.iter().find(|c| c.slot == "year_in_review").unwrap();
        assert_eq!(yir_dec.year, Some(2026));
        assert!(yir_dec.item_count >= 15);

        // Inside Jan window (Jan 5, 2027): reviews 2026
        let jan = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2027, 1, 5).unwrap(),
            0,
        )
        .unwrap();
        let yir_jan = jan.cards.iter().find(|c| c.slot == "year_in_review").unwrap();
        assert_eq!(yir_jan.year, Some(2026));

        // Outside Jan window (Jan 11, 2027): no year_in_review
        let jan_off = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2027, 1, 11).unwrap(),
            0,
        )
        .unwrap();
        assert!(jan_off.cards.iter().all(|c| c.slot != "year_in_review"));

        // Determinism check with identical seed_salt
        let run1 = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 12, 25).unwrap(),
            42,
        )
        .unwrap();
        let run2 = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 12, 25).unwrap(),
            42,
        )
        .unwrap();
        assert_eq!(
            run1.cards.iter().map(|c| (&c.id, &c.media_ids)).collect::<Vec<_>>(),
            run2.cards.iter().map(|c| (&c.id, &c.media_ids)).collect::<Vec<_>>()
        );

        // Disabled setting returns empty cards and has_unseen = false
        set_memories_enabled(&conn, false).unwrap();
        let disabled = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 12, 25).unwrap(),
            0,
        )
        .unwrap();
        assert!(!disabled.enabled);
        assert!(!disabled.has_unseen);
        assert!(disabled.cards.is_empty());

        // Re-enable and mark seen clears has_unseen for same date
        set_memories_enabled(&conn, true).unwrap();
        mark_memories_seen(&conn, "2026-12-25").unwrap();
        let seen = get_memories_overview_for_date(
            &conn,
            NaiveDate::from_ymd_opt(2026, 12, 25).unwrap(),
            0,
        )
        .unwrap();
        assert!(!seen.has_unseen);
    }

    #[test]
    fn parse_exif_has_camera_lightweight_edges() {
        assert!(!parse_exif_has_camera(None));
        assert!(!parse_exif_has_camera(Some("")));
        assert!(!parse_exif_has_camera(Some("   ")));
        assert!(!parse_exif_has_camera(Some(r#"{"lens":"35mm"}"#)));
        assert!(!parse_exif_has_camera(Some(r#"{"camera":null}"#)));
        assert!(!parse_exif_has_camera(Some(r#"{"camera":""}"#)));
        assert!(!parse_exif_has_camera(Some(r#"{"camera": "   "}"#)));
        assert!(!parse_exif_has_camera(Some(r#"{"camera" : "\t\n"}"#)));
        assert!(!parse_exif_has_camera(Some(r#"{"camera":"\u0020"}"#)));
        assert!(!parse_exif_has_camera(Some(r#"{"note":"fake \"camera\":\"Sony\""}"#)));
        assert!(parse_exif_has_camera(Some(r#"{"camera":"Sony α7 IV"}"#)));
        assert!(parse_exif_has_camera(Some(r#"{"lens":"35mm", "camera" : "Canon"}"#)));
        assert!(parse_exif_has_camera(Some(r#"{"camera":"Cam \"Pro\""}"#)));
        assert!(parse_exif_has_camera(Some(r#"{"camera":"\"}"}"#)));
    }
}
