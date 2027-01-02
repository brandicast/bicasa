use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use image::{DynamicImage, GenericImageView, Rgb, RgbImage};
use ort::session::Session;
use ort::value::Tensor;

use crate::ai::runtime::{self, DetectedFace, FaceDetector, FaceRecognizer};
use crate::media::exif::read_exif_orientation;
use crate::media::thumbs;
use crate::plugins::external;

pub const SCRFD_INPUT_SIZE: u32 = 640;
pub const SCRFD_CONF_THRESHOLD: f32 = 0.55;
pub const SCRFD_IOU_THRESHOLD: f32 = 0.40;
pub const MIN_FACE_PIXEL_SIZE: f32 = 24.0;
pub const ARCFACE_INPUT_SIZE: u32 = 112;
pub const ARCFACE_EMBEDDING_DIM: usize = 512;
pub const FACE_THUMB_SIZE: u32 = 160;
const MAX_DIRECT_SCAN_FILE_BYTES: u64 = 150 * 1024 * 1024; // 150 MB guard for non-RAW files

/// Standard ArcFace 5-point destination landmarks for 112×112 aligned crops.
pub const ARCFACE_DST_LANDMARKS: [[f32; 2]; 5] = [
    [38.2946, 51.6963], // left eye
    [73.5318, 51.5014], // right eye
    [56.0252, 71.7366], // nose tip
    [41.5493, 92.3655], // left mouth corner
    [70.7299, 92.2041], // right mouth corner
];

/// A raw decoded SCRFD output tensor group for a single stride (8, 16, or 32).
#[derive(Debug, Clone)]
pub struct ScrfdStrideOutput {
    pub stride: u32,
    pub num_anchors: usize,
    /// Flattened `(N, 1)` scores.
    pub scores: Vec<f32>,
    /// Flattened `(N, 4)` bbox distances `[l, t, r, b]` in stride units.
    pub bboxes: Vec<f32>,
    /// Flattened `(N, 10)` 5-keypoint offsets `[dx0, dy0, ...]` in stride units.
    pub kps: Vec<f32>,
}

/// Loads a static image for face scanning with NAS protection and EXIF orientation applied.
/// Priority: existing cached `previews/` JPEG (already oriented) → RAW embedded JPEG → HEIC → source file.
pub fn load_image_for_face_scan(
    cache_dir: &Path,
    full_path: &str,
    ext_lower: &str,
    mtime: i64,
    size: i64,
    raw_custom_exe: Option<&str>,
    heic_custom_exe: Option<&str>,
) -> Result<DynamicImage, String> {
    let hash = thumbs::media_cache_hash(full_path, mtime, size);
    let cached_preview = thumbs::preview_path(cache_dir, &hash, None);
    if cached_preview.is_file() {
        if let Ok(img) = image::open(&cached_preview) {
            // `preview_path` is already EXIF-oriented by thumbs::get_or_generate_image_preview.
            return Ok(thumbs::resize_to_max_edge(img, 1280));
        }
    }

    let path = Path::new(full_path);

    if external::is_raw_ext(ext_lower) {
        let orientation = read_exif_orientation(path);
        let jpeg = external::decode_raw_preview_bytes(path, raw_custom_exe)?;
        let decoded = image::load_from_memory(&jpeg)
            .map_err(|e| format!("無法解析 RAW 內嵌預覽圖：{}", e))?;
        let oriented = thumbs::apply_orientation(decoded, orientation);
        return Ok(thumbs::resize_to_max_edge(oriented, 1280));
    }

    if external::is_heic_ext(ext_lower) {
        let actual_size = fs::metadata(path)
            .map_err(|e| format!("檔案不存在或無法存取：{} ({})", full_path, e))?
            .len();
        if actual_size > MAX_DIRECT_SCAN_FILE_BYTES {
            return Err(format!(
                "檔案過大（{} MB），略過人臉掃描以避免異常記憶體消耗",
                actual_size / (1024 * 1024)
            ));
        }
        let orientation = read_exif_orientation(path);
        let jpeg = external::decode_heic_to_jpeg_bytes(path, heic_custom_exe)?;
        let decoded = image::load_from_memory(&jpeg)
            .map_err(|e| format!("無法解析 HEIC 預覽圖：{}", e))?;
        let oriented = thumbs::apply_orientation(decoded, orientation);
        return Ok(thumbs::resize_to_max_edge(oriented, 1280));
    }

    // Built-in formats: SINGLE File::open -> metadata guard -> sequential read into memory ->
    // in-memory EXIF orientation + image decode (cuts 4 SMB round-trips down to 1).
    let mut file = fs::File::open(path)
        .map_err(|e| format!("檔案不存在或無法存取：{} ({})", full_path, e))?;
    let actual_size = file.metadata().map(|m| m.len()).unwrap_or(0);
    if actual_size > MAX_DIRECT_SCAN_FILE_BYTES {
        return Err(format!(
            "檔案過大（{} MB），略過人臉掃描以避免異常記憶體消耗",
            actual_size / (1024 * 1024)
        ));
    }
    let mut bytes = Vec::with_capacity(actual_size.min(64 * 1024 * 1024) as usize);
    std::io::Read::read_to_end(&mut file, &mut bytes)
        .map_err(|e| format!("讀取影像檔案失敗：{}", e))?;
    drop(file);

    let mut cursor = std::io::Cursor::new(bytes.as_slice());
    let orientation = crate::media::exif::read_exif_orientation_from_reader(&mut cursor);
    let decoded = image::load_from_memory(&bytes)
        .map_err(|e| format!("無法解碼影像：{}", e))?;

    let oriented = thumbs::apply_orientation(decoded, orientation);
    Ok(thumbs::resize_to_max_edge(oriented, 1280))
}

/// Letterboxes an oriented image into a fixed `640×640` NCHW RGB `f32` tensor normalized by
/// `(x - 127.5) / 128.0`. Placed at top-left `(0, 0)` matching InsightFace's SCRFD convention.
/// Returns `(nchw_data, scale)`.
pub fn letterbox_640(img: &DynamicImage) -> (Vec<f32>, f32) {
    let (w, h) = img.dimensions();
    let max_dim = w.max(h).max(1) as f32;
    let scale = SCRFD_INPUT_SIZE as f32 / max_dim;
    let new_w = ((w as f32 * scale).round() as u32).clamp(1, SCRFD_INPUT_SIZE);
    let new_h = ((h as f32 * scale).round() as u32).clamp(1, SCRFD_INPUT_SIZE);

    let resized = img
        .resize_exact(new_w, new_h, image::imageops::FilterType::Triangle)
        .to_rgb8();

    let plane = (SCRFD_INPUT_SIZE * SCRFD_INPUT_SIZE) as usize;
    let mut tensor = vec![0.0f32; 3 * plane];
    // Zero-padded borders correspond to raw RGB=0 -> (0 - 127.5) / 128.0
    let pad_val = -127.5f32 / 128.0f32;
    tensor.fill(pad_val);

    let side = SCRFD_INPUT_SIZE as usize;
    for y in 0..new_h as usize {
        for x in 0..new_w as usize {
            let p = resized.get_pixel(x as u32, y as u32).0;
            let idx = y * side + x;
            tensor[idx] = (p[0] as f32 - 127.5) / 128.0;
            tensor[plane + idx] = (p[1] as f32 - 127.5) / 128.0;
            tensor[2 * plane + idx] = (p[2] as f32 - 127.5) / 128.0;
        }
    }
    (tensor, scale)
}

#[derive(Debug, Clone)]
struct CandidateBox {
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
    score: f32,
    keypoints: [[f32; 2]; 5],
}

fn iou(a: &CandidateBox, b: &CandidateBox) -> f32 {
    let ix1 = a.x1.max(b.x1);
    let iy1 = a.y1.max(b.y1);
    let ix2 = a.x2.min(b.x2);
    let iy2 = a.y2.min(b.y2);
    let iw = (ix2 - ix1).max(0.0);
    let ih = (iy2 - iy1).max(0.0);
    let inter = iw * ih;
    if inter <= 0.0 {
        return 0.0;
    }
    let area_a = (a.x2 - a.x1).max(0.0) * (a.y2 - a.y1).max(0.0);
    let area_b = (b.x2 - b.x1).max(0.0) * (b.y2 - b.y1).max(0.0);
    let denom = area_a + area_b - inter;
    if denom <= 0.0 {
        0.0
    } else {
        inter / denom
    }
}

fn nms(mut candidates: Vec<CandidateBox>, iou_threshold: f32) -> Vec<CandidateBox> {
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept = Vec::new();
    for cand in candidates {
        let suppressed = kept.iter().any(|k| iou(k, &cand) > iou_threshold);
        if !suppressed {
            kept.push(cand);
        }
    }
    kept
}

/// Decodes SCRFD stride `8 / 16 / 32` outputs, applies confidence threshold & NMS, restores boxes
/// back to oriented image space (clamped strictly to `0.0..=1.0`), and filters tiny `< 24px` faces.
pub fn decode_scrfd_outputs(
    strides: &[ScrfdStrideOutput],
    input_size: u32,
    scale: f32,
    img_w: u32,
    img_h: u32,
    conf_threshold: f32,
    iou_threshold: f32,
    min_face_px: f32,
) -> Vec<DetectedFace> {
    if scale <= 0.0 || img_w == 0 || img_h == 0 {
        return Vec::new();
    }

    let mut candidates = Vec::new();
    for st in strides {
        if st.stride == 0 || st.num_anchors == 0 {
            continue;
        }
        let grid_w = (input_size / st.stride) as usize;
        if grid_w == 0 {
            continue;
        }
        let s = st.stride as f32;
        let n = st.scores.len().min(st.bboxes.len() / 4).min(st.kps.len() / 10);

        for idx in 0..n {
            let score = st.scores[idx];
            if score < conf_threshold || !score.is_finite() {
                continue;
            }
            let cell = idx / st.num_anchors;
            let gy = cell / grid_w;
            let gx = cell % grid_w;
            let cx = gx as f32 * s;
            let cy = gy as f32 * s;

            let bi = idx * 4;
            let x1 = cx - st.bboxes[bi] * s;
            let y1 = cy - st.bboxes[bi + 1] * s;
            let x2 = cx + st.bboxes[bi + 2] * s;
            let y2 = cy + st.bboxes[bi + 3] * s;
            if x2 <= x1 || y2 <= y1 {
                continue;
            }

            let ki = idx * 10;
            let mut kps = [[0.0f32; 2]; 5];
            for k in 0..5 {
                kps[k] = [cx + st.kps[ki + k * 2] * s, cy + st.kps[ki + k * 2 + 1] * s];
            }

            candidates.push(CandidateBox {
                x1,
                y1,
                x2,
                y2,
                score,
                keypoints: kps,
            });
        }
    }

    let kept = nms(candidates, iou_threshold);
    let fw = img_w as f32;
    let fh = img_h as f32;

    let mut out = Vec::with_capacity(kept.len());
    for c in kept {
        let rx1 = (c.x1 / scale).clamp(0.0, fw);
        let ry1 = (c.y1 / scale).clamp(0.0, fh);
        let rx2 = (c.x2 / scale).clamp(0.0, fw);
        let ry2 = (c.y2 / scale).clamp(0.0, fh);

        let bw = rx2 - rx1;
        let bh = ry2 - ry1;
        if bw < min_face_px || bh < min_face_px {
            continue;
        }

        let x = (rx1 / fw).clamp(0.0, 1.0);
        let y = (ry1 / fh).clamp(0.0, 1.0);
        let w = (bw / fw).clamp(0.0, 1.0 - x);
        let h = (bh / fh).clamp(0.0, 1.0 - y);

        let mut kps_orig = [[0.0f32; 2]; 5];
        for k in 0..5 {
            kps_orig[k] = [
                (c.keypoints[k][0] / scale).clamp(0.0, fw),
                (c.keypoints[k][1] / scale).clamp(0.0, fh),
            ];
        }

        out.push(DetectedFace {
            bbox: [x, y, w, h],
            score: c.score,
            keypoints: kps_orig,
        });
    }
    out
}

/// Closed-form 2D Umeyama similarity transform estimating `[a, b, tx, ty]` such that:
/// `u = a * x - b * y + tx`
/// `v = b * x + a * y + ty`
/// Guarantees positive determinant (rotation + uniform scale + translation, no reflection).
pub fn estimate_similarity_transform_2d(src: &[[f32; 2]; 5], dst: &[[f32; 2]; 5]) -> [f32; 4] {
    let n = 5.0f64;
    let mut sx_mean = 0.0f64;
    let mut sy_mean = 0.0f64;
    let mut dx_mean = 0.0f64;
    let mut dy_mean = 0.0f64;

    for i in 0..5 {
        sx_mean += src[i][0] as f64;
        sy_mean += src[i][1] as f64;
        dx_mean += dst[i][0] as f64;
        dy_mean += dst[i][1] as f64;
    }
    sx_mean /= n;
    sy_mean /= n;
    dx_mean /= n;
    dy_mean /= n;

    let mut var_src = 0.0f64;
    let mut num_a = 0.0f64;
    let mut num_b = 0.0f64;

    for i in 0..5 {
        let px = src[i][0] as f64 - sx_mean;
        let py = src[i][1] as f64 - sy_mean;
        let qx = dst[i][0] as f64 - dx_mean;
        let qy = dst[i][1] as f64 - dy_mean;
        var_src += px * px + py * py;
        // Minimize sum || [a -b; b a] p - q ||^2
        num_a += px * qx + py * qy;
        num_b += px * qy - py * qx;
    }

    if var_src <= 1e-12 {
        return [1.0, 0.0, (dx_mean - sx_mean) as f32, (dy_mean - sy_mean) as f32];
    }

    let a = num_a / var_src;
    let b = num_b / var_src;
    let tx = dx_mean - (a * sx_mean - b * sy_mean);
    let ty = dy_mean - (b * sx_mean + a * sy_mean);

    [a as f32, b as f32, tx as f32, ty as f32]
}

/// Applies the inverse of similarity transform `[a, b, tx, ty]` with bilinear sampling
/// to produce an aligned `112×112` RGB face crop for ArcFace.
pub fn warp_affine_bilinear_112(src: &RgbImage, transform: [f32; 4]) -> RgbImage {
    let [a, b, tx, ty] = transform;
    let det = a * a + b * b;
    let mut out = RgbImage::new(ARCFACE_INPUT_SIZE, ARCFACE_INPUT_SIZE);
    if det <= 1e-12 {
        return out;
    }

    let (sw, sh) = src.dimensions();
    if sw == 0 || sh == 0 {
        return out;
    }
    let max_x = (sw - 1) as f32;
    let max_y = (sh - 1) as f32;

    for v in 0..ARCFACE_INPUT_SIZE {
        let dv = v as f32 - ty;
        for u in 0..ARCFACE_INPUT_SIZE {
            let du = u as f32 - tx;
            // Inverse of [a -b; b a] is (1/det) * [a b; -b a]
            let sx = (a * du + b * dv) / det;
            let sy = (-b * du + a * dv) / det;

            if sx < 0.0 || sy < 0.0 || sx > max_x || sy > max_y {
                out.put_pixel(u, v, Rgb([0, 0, 0]));
                continue;
            }

            let x0 = sx.floor() as u32;
            let y0 = sy.floor() as u32;
            let x1 = (x0 + 1).min(sw - 1);
            let y1 = (y0 + 1).min(sh - 1);
            let fx = sx - x0 as f32;
            let fy = sy - y0 as f32;

            let p00 = src.get_pixel(x0, y0).0;
            let p10 = src.get_pixel(x1, y0).0;
            let p01 = src.get_pixel(x0, y1).0;
            let p11 = src.get_pixel(x1, y1).0;

            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let r = (p00[0] as f32 * w00 + p10[0] as f32 * w10 + p01[0] as f32 * w01 + p11[0] as f32 * w11)
                .round()
                .clamp(0.0, 255.0) as u8;
            let g = (p00[1] as f32 * w00 + p10[1] as f32 * w10 + p01[1] as f32 * w01 + p11[1] as f32 * w11)
                .round()
                .clamp(0.0, 255.0) as u8;
            let bl = (p00[2] as f32 * w00 + p10[2] as f32 * w10 + p01[2] as f32 * w01 + p11[2] as f32 * w11)
                .round()
                .clamp(0.0, 255.0) as u8;
            out.put_pixel(u, v, Rgb([r, g, bl]));
        }
    }
    out
}

pub fn align_face_112(img: &DynamicImage, keypoints: &[[f32; 2]; 5]) -> RgbImage {
    let rgb = img.to_rgb8();
    let t = estimate_similarity_transform_2d(keypoints, &ARCFACE_DST_LANDMARKS);
    warp_affine_bilinear_112(&rgb, t)
}

pub fn l2_normalize(vec: &mut [f32]) -> Result<(), String> {
    let sum_sq: f64 = vec.iter().map(|&v| (v as f64) * (v as f64)).sum();
    let norm = sum_sq.sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return Err("無法對零向量或非有限特徵向量進行 L2 正規化".to_string());
    }
    let inv = (1.0 / norm) as f32;
    for v in vec.iter_mut() {
        *v *= inv;
    }
    Ok(())
}

pub fn embedding_to_le_bytes(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub fn embedding_from_le_bytes(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() % 4 != 0 {
        return Err(format!("無效的特徵向量 BLOB 長度：{}", bytes.len()));
    }
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(out)
}

/// Crops a strictly square face thumbnail with ~30% padding around each side (1.6× max dim).
/// Near photo edges, shifts the square inward when possible; if the square exceeds the image's
/// shorter edge, pads with darkroom canvas `#18181b` instead of stretching/distorting the face.
/// Resizes to `160×160`, encodes WebP, and atomically writes to
/// `face_thumbs_dir/{face_id % 256:02x}/{face_id}.webp`.
pub fn generate_face_thumb_webp(
    face_thumbs_dir: &Path,
    img: &DynamicImage,
    bbox: &[f32; 4],
    face_id: i64,
) -> Result<String, String> {
    let (iw, ih) = img.dimensions();
    if iw == 0 || ih == 0 {
        return Err("影像尺寸為 0".to_string());
    }

    let bx = bbox[0] * iw as f32;
    let by = bbox[1] * ih as f32;
    let bw = bbox[2] * iw as f32;
    let bh = bbox[3] * ih as f32;
    let cx = bx + bw * 0.5;
    let cy = by + bh * 0.5;
    // Expand ~30% on each side -> total side = 1.6 * max(bw, bh)
    let side_u = ((bw.max(bh) * 1.6).max(16.0).round() as u32).max(1);

    let square_rgb: RgbImage = if side_u <= iw.min(ih) {
        // Shift square inward so the entire crop stays within image bounds with exact 1:1 ratio
        let max_x1 = (iw - side_u) as i32;
        let max_y1 = (ih - side_u) as i32;
        let x1 = ((cx - side_u as f32 * 0.5).round() as i32).clamp(0, max_x1) as u32;
        let y1 = ((cy - side_u as f32 * 0.5).round() as i32).clamp(0, max_y1) as u32;
        img.crop_imm(x1, y1, side_u, side_u).to_rgb8()
    } else {
        // Square is larger than image's short side: letterbox onto a square darkroom canvas
        let mut canvas = RgbImage::from_pixel(side_u, side_u, Rgb([24, 24, 27]));
        let src_rgb = img.to_rgb8();
        let src_x0 = (cx - side_u as f32 * 0.5).round() as i32;
        let src_y0 = (cy - side_u as f32 * 0.5).round() as i32;

        let copy_x_start = src_x0.max(0) as u32;
        let copy_y_start = src_y0.max(0) as u32;
        let copy_x_end = (src_x0 + side_u as i32).min(iw as i32).max(0) as u32;
        let copy_y_end = (src_y0 + side_u as i32).min(ih as i32).max(0) as u32;

        if copy_x_end > copy_x_start && copy_y_end > copy_y_start {
            let dst_x_off = (copy_x_start as i32 - src_x0) as u32;
            let dst_y_off = (copy_y_start as i32 - src_y0) as u32;
            for sy in copy_y_start..copy_y_end {
                let dy = dst_y_off + (sy - copy_y_start);
                for sx in copy_x_start..copy_x_end {
                    let dx = dst_x_off + (sx - copy_x_start);
                    canvas.put_pixel(dx, dy, *src_rgb.get_pixel(sx, sy));
                }
            }
        }
        canvas
    };

    let resized = DynamicImage::ImageRgb8(square_rgb)
        .resize_exact(
            FACE_THUMB_SIZE,
            FACE_THUMB_SIZE,
            image::imageops::FilterType::CatmullRom,
        )
        .to_rgb8();

    let webp_bytes = webp::Encoder::from_rgb(&resized, FACE_THUMB_SIZE, FACE_THUMB_SIZE)
        .encode(82.0)
        .to_vec();

    let prefix = format!("{:02x}", (face_id.unsigned_abs()) % 256);
    let rel_path = format!("{}/{}.webp", prefix, face_id);
    let abs_path = face_thumbs_dir.join(&prefix).join(format!("{}.webp", face_id));

    if let Some(parent) = abs_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("建立人臉頭像目錄失敗 {}: {}", parent.display(), e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = abs_path.with_file_name(format!(".bicasa_face_{}_{}.tmp", std::process::id(), nanos));
    if let Err(e) = fs::write(&tmp, &webp_bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("寫入人臉頭像暫存檔失敗：{}", e));
    }
    if let Err(e) = fs::rename(&tmp, &abs_path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("提交人臉頭像失敗：{}", e));
    }

    Ok(rel_path)
}

pub fn delete_orphan_face_thumbs(face_thumbs_dir: &Path, rel_paths: &[String]) {
    for rel in rel_paths {
        // Strictly reject any path traversal
        if rel.contains("..") || rel.contains(':') || rel.starts_with('/') || rel.starts_with('\\') {
            continue;
        }
        let target = face_thumbs_dir.join(rel);
        if target.is_file() {
            let _ = fs::remove_file(&target);
        }
    }
}

pub fn clear_face_thumbs_dir(face_thumbs_dir: &Path) -> u64 {
    let mut freed = 0u64;
    clear_face_thumbs_recursive(face_thumbs_dir, &mut freed);
    let _ = fs::create_dir_all(face_thumbs_dir);
    freed
}

fn clear_face_thumbs_recursive(dir: &Path, freed: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if ft.is_dir() {
            clear_face_thumbs_recursive(&path, freed);
            let _ = fs::remove_dir(&path);
        } else if ft.is_file() {
            let ext_ok = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("webp") || e.eq_ignore_ascii_case("tmp"))
                .unwrap_or(false);
            if ext_ok {
                let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&path).is_ok() {
                    *freed = freed.saturating_add(len);
                }
            }
        }
    }
}

pub fn compute_dir_stats(dir: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    visit_stats(dir, &mut files, &mut bytes);
    (files, bytes)
}

fn visit_stats(dir: &Path, files: &mut u64, bytes: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            visit_stats(&entry.path(), files, bytes);
        } else if ft.is_file() {
            *files += 1;
            if let Ok(m) = entry.metadata() {
                *bytes = bytes.saturating_add(m.len());
            }
        }
    }
}

/// Validates that all 3 SCRFD stride output groups (`8, 16, 32`) were matched
/// with non-empty, consistent `scores` / `bboxes` / `kps` tensors.
pub fn validate_scrfd_stride_groups(groups: &[ScrfdStrideOutput]) -> Result<(), String> {
    let valid_groups = groups
        .iter()
        .filter(|g| {
            !g.scores.is_empty()
                && g.bboxes.len() == g.scores.len() * 4
                && g.kps.len() == g.scores.len() * 10
        })
        .count();
    if valid_groups != 3 {
        return Err(
            "SCRFD 模型輸出格式不符：未匹配到完整的偵測輸出頭，請確認匯入的模型檔案正確"
                .to_string(),
        );
    }
    Ok(())
}

/// ONNX Runtime SCRFD face detector (`det_10g.onnx` or `det_500m.onnx`).
pub struct ScrfdDetector {
    session: Mutex<Session>,
    input_name: String,
    pub active_provider: &'static str,
    pub fallback_reason: Option<String>,
}

impl ScrfdDetector {
    pub fn load(
        model_path: &Path,
        configured_mode: &str,
        cpu_thread_limit: u32,
    ) -> Result<Self, String> {
        let (session, active_provider, fallback_reason) =
            runtime::build_session_from_file(model_path, configured_mode, cpu_thread_limit)?;
        let input_name = session
            .inputs()
            .first()
            .map(|i| i.name().to_string())
            .unwrap_or_else(|| "input.1".to_string());
        Ok(Self {
            session: Mutex::new(session),
            input_name,
            active_provider,
            fallback_reason,
        })
    }
}

impl FaceDetector for ScrfdDetector {
    fn detect(&self, img: &DynamicImage) -> Result<Vec<DetectedFace>, String> {
        let (img_w, img_h) = img.dimensions();
        let (nchw, scale) = letterbox_640(img);
        let input_tensor = Tensor::from_array((
            [
                1usize,
                3usize,
                SCRFD_INPUT_SIZE as usize,
                SCRFD_INPUT_SIZE as usize,
            ],
            nchw,
        ))
        .map_err(|e| format!("建立 SCRFD 輸入張量失敗：{}", e))?;

        let mut sess = self.session.lock().map_err(|_| "SCRFD session lock poisoned".to_string())?;
        let outputs = sess
            .run(ort::inputs![self.input_name.as_str() => input_tensor])
            .map_err(|e| format!("SCRFD 推論失敗：{}", e))?;

        // Match 9 outputs by (N, C) shape: stride 8 -> 12800, stride 16 -> 3200, stride 32 -> 800
        let expected_ns: [(u32, usize); 3] = [(8, 12800), (16, 3200), (32, 800)];
        let mut stride_groups = vec![
            ScrfdStrideOutput { stride: 8, num_anchors: 2, scores: Vec::new(), bboxes: Vec::new(), kps: Vec::new() },
            ScrfdStrideOutput { stride: 16, num_anchors: 2, scores: Vec::new(), bboxes: Vec::new(), kps: Vec::new() },
            ScrfdStrideOutput { stride: 32, num_anchors: 2, scores: Vec::new(), bboxes: Vec::new(), kps: Vec::new() },
        ];

        for (_name, value) in outputs.iter() {
            let Ok((shape, data)) = value.try_extract_tensor::<f32>() else {
                continue;
            };
            let dims: Vec<usize> = shape
                .iter()
                .map(|&d| d.max(0) as usize)
                .filter(|&d| d > 0)
                .collect();
            let (rows, cols) = match dims.as_slice() {
                [r, c] => (*r, *c),
                [1, r, c] => (*r, *c),
                _ => continue,
            };
            let Some(gi) = expected_ns.iter().position(|&(_, n)| n == rows) else {
                continue;
            };
            match cols {
                1 => stride_groups[gi].scores = data.to_vec(),
                4 => stride_groups[gi].bboxes = data.to_vec(),
                10 => stride_groups[gi].kps = data.to_vec(),
                _ => {}
            }
        }

        validate_scrfd_stride_groups(&stride_groups)?;

        Ok(decode_scrfd_outputs(
            &stride_groups,
            SCRFD_INPUT_SIZE,
            scale,
            img_w,
            img_h,
            SCRFD_CONF_THRESHOLD,
            SCRFD_IOU_THRESHOLD,
            MIN_FACE_PIXEL_SIZE,
        ))
    }
}

/// ONNX Runtime ArcFace 512-dim recognizer (`w600k_r50.onnx` or `w600k_mbf.onnx`).
pub struct ArcFaceRecognizer {
    session: Mutex<Session>,
    input_name: String,
    pub active_provider: &'static str,
    pub fallback_reason: Option<String>,
}

impl ArcFaceRecognizer {
    pub fn load(
        model_path: &Path,
        configured_mode: &str,
        cpu_thread_limit: u32,
    ) -> Result<Self, String> {
        let (session, active_provider, fallback_reason) =
            runtime::build_session_from_file(model_path, configured_mode, cpu_thread_limit)?;
        let input_name = session
            .inputs()
            .first()
            .map(|i| i.name().to_string())
            .unwrap_or_else(|| "input.1".to_string());
        Ok(Self {
            session: Mutex::new(session),
            input_name,
            active_provider,
            fallback_reason,
        })
    }
}

impl FaceRecognizer for ArcFaceRecognizer {
    fn extract_embedding(&self, aligned_112: &RgbImage) -> Result<Vec<f32>, String> {
        if aligned_112.dimensions() != (ARCFACE_INPUT_SIZE, ARCFACE_INPUT_SIZE) {
            return Err("ArcFace 輸入影像尺寸必須為 112×112".to_string());
        }
        let plane = (ARCFACE_INPUT_SIZE * ARCFACE_INPUT_SIZE) as usize;
        let side = ARCFACE_INPUT_SIZE as usize;
        let mut nchw = vec![0.0f32; 3 * plane];
        for y in 0..side {
            for x in 0..side {
                let p = aligned_112.get_pixel(x as u32, y as u32).0;
                let idx = y * side + x;
                nchw[idx] = (p[0] as f32 - 127.5) / 127.5;
                nchw[plane + idx] = (p[1] as f32 - 127.5) / 127.5;
                nchw[2 * plane + idx] = (p[2] as f32 - 127.5) / 127.5;
            }
        }

        let input_tensor = Tensor::from_array((
            [
                1usize,
                3usize,
                ARCFACE_INPUT_SIZE as usize,
                ARCFACE_INPUT_SIZE as usize,
            ],
            nchw,
        ))
        .map_err(|e| format!("建立 ArcFace 輸入張量失敗：{}", e))?;

        let mut sess = self.session.lock().map_err(|_| "ArcFace session lock poisoned".to_string())?;
        let outputs = sess
            .run(ort::inputs![self.input_name.as_str() => input_tensor])
            .map_err(|e| format!("ArcFace 推論失敗：{}", e))?;

        let (_, first_out) = outputs
            .iter()
            .next()
            .ok_or_else(|| "ArcFace 推論未回傳輸出張量".to_string())?;
        let (_, data) = first_out
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("解析 ArcFace 輸出張量失敗：{}", e))?;

        if data.len() != ARCFACE_EMBEDDING_DIM {
            return Err(format!(
                "ArcFace 輸出維度異常：預期 {}，實際 {}",
                ARCFACE_EMBEDDING_DIM,
                data.len()
            ));
        }
        let mut emb = data.to_vec();
        l2_normalize(&mut emb)?;
        Ok(emb)
    }
}

#[allow(dead_code)]
pub fn face_thumb_abs_path(face_thumbs_dir: &Path, face_id: u64) -> PathBuf {
    let prefix = format!("{:02x}", face_id % 256);
    face_thumbs_dir.join(prefix).join(format!("{}.webp", face_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema;
    use rusqlite::{params, Connection};

    #[test]
    fn umeyama_similarity_transform_recovers_exact_112_alignment() {
        // Apply known similarity transform (scale=2.4, rotation=18deg, tx=180, ty=95)
        // to ArcFace destination landmarks to produce synthetic source points.
        let angle = 18.0f32.to_radians();
        let scale = 2.4f32;
        let ca = angle.cos() * scale;
        let sa = angle.sin() * scale;
        let tx = 180.0f32;
        let ty = 95.0f32;

        let mut src = [[0.0f32; 2]; 5];
        for i in 0..5 {
            let [dx, dy] = ARCFACE_DST_LANDMARKS[i];
            src[i] = [ca * dx - sa * dy + tx, sa * dx + ca * dy + ty];
        }

        let [a, b, est_tx, est_ty] =
            estimate_similarity_transform_2d(&src, &ARCFACE_DST_LANDMARKS);
        for i in 0..5 {
            let [sx, sy] = src[i];
            let mapped_x = a * sx - b * sy + est_tx;
            let mapped_y = b * sx + a * sy + est_ty;
            let err_x = (mapped_x - ARCFACE_DST_LANDMARKS[i][0]).abs();
            let err_y = (mapped_y - ARCFACE_DST_LANDMARKS[i][1]).abs();
            assert!(
                err_x < 1e-3 && err_y < 1e-3,
                "landmark {} alignment error too large: ({}, {})",
                i,
                err_x,
                err_y
            );
        }

        // Verify bilinear warp outputs 112x112
        let src_img = RgbImage::from_pixel(500, 400, Rgb([100, 150, 200]));
        let aligned = warp_affine_bilinear_112(&src_img, [a, b, est_tx, est_ty]);
        assert_eq!(aligned.dimensions(), (112, 112));
    }

    #[test]
    fn scrfd_decode_nms_and_letterbox_restoration_clamp_properly() {
        // Test portrait 600x1200 -> letterbox scale = 640 / 1200
        let scale = 640.0f32 / 1200.0f32;
        let n16 = (640 / 16) * (640 / 16) * 2; // 3200
        let mut scores = vec![0.0f32; n16];
        let mut bboxes = vec![0.0f32; n16 * 4];
        let mut kps = vec![0.0f32; n16 * 10];

        let grid_w = 40usize;
        // Face 1: high-score box near top-left edge (partially outside 0..1 -> must clamp!)
        let idx1 = (2 * grid_w + 1) * 2; // anchor center (16, 32)
        scores[idx1] = 0.91;
        bboxes[idx1 * 4..idx1 * 4 + 4].copy_from_slice(&[3.0, 4.0, 5.0, 6.0]); // x1=-32, y1=-32, x2=96, y2=128

        // Face 2: overlapping duplicate of Face 1 with lower score -> must be suppressed by NMS
        let idx2 = idx1 + 1;
        scores[idx2] = 0.72;
        bboxes[idx2 * 4..idx2 * 4 + 4].copy_from_slice(&[2.8, 3.8, 4.9, 5.8]);

        // Face 3: valid interior face
        let idx3 = (15 * grid_w + 10) * 2; // anchor center (160, 240)
        scores[idx3] = 0.85;
        bboxes[idx3 * 4..idx3 * 4 + 4].copy_from_slice(&[3.0, 3.5, 3.0, 3.5]); // 96x112 in 640-space
        kps[idx3 * 10..idx3 * 10 + 10]
            .copy_from_slice(&[-1.0, -1.0, 1.0, -1.0, 0.0, 0.0, -0.8, 1.0, 0.8, 1.0]);

        // Face 4: tiny noise face (< 24px in original image) -> must be filtered out
        let idx4 = (30 * grid_w + 15) * 2;
        scores[idx4] = 0.80;
        bboxes[idx4 * 4..idx4 * 4 + 4].copy_from_slice(&[0.2, 0.2, 0.2, 0.2]); // 6.4px in 640 -> ~12px in orig

        let out = decode_scrfd_outputs(
            &[ScrfdStrideOutput {
                stride: 16,
                num_anchors: 2,
                scores,
                bboxes,
                kps,
            }],
            640,
            scale,
            600,
            1200,
            SCRFD_CONF_THRESHOLD,
            SCRFD_IOU_THRESHOLD,
            MIN_FACE_PIXEL_SIZE,
        );

        assert_eq!(out.len(), 2, "expected 2 kept faces (duplicate suppressed & tiny filtered)");
        for f in &out {
            let [x, y, w, h] = f.bbox;
            assert!((0.0..=1.0).contains(&x), "x out of bounds: {}", x);
            assert!((0.0..=1.0).contains(&y), "y out of bounds: {}", y);
            assert!(w > 0.0 && x + w <= 1.0 + 1e-6, "x+w out of bounds: {}+{}", x, w);
            assert!(h > 0.0 && y + h <= 1.0 + 1e-6, "y+h out of bounds: {}+{}", y, h);
        }
        // Top-left box clamped to x=0, y=0
        assert_eq!(out[0].bbox[0], 0.0);
        assert_eq!(out[0].bbox[1], 0.0);
        assert!((out[0].score - 0.91).abs() < 1e-5);
    }

    #[test]
    fn embedding_l2_normalization_and_sqlite_blob_roundtrip() {
        let mut emb: Vec<f32> = (0..ARCFACE_EMBEDDING_DIM)
            .map(|i| ((i as f32) * 0.13).sin() * 7.5 + 0.2)
            .collect();
        l2_normalize(&mut emb).unwrap();

        let norm: f64 = emb.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>().sqrt();
        assert!((norm - 1.0).abs() < 1e-5, "expected unit norm, got {}", norm);

        let bytes = embedding_to_le_bytes(&emb);
        assert_eq!(bytes.len(), 2048);

        let conn = Connection::open_in_memory().unwrap();
        schema::run_migrations(&conn).unwrap();
        conn.execute("INSERT INTO library_roots (path, label, created_at) VALUES ('C:\\\\T', 'T', '2026-01-01')", []).unwrap();
        let rid = conn.last_insert_rowid();
        conn.execute("INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, NULL, 'T', 'C:\\\\T')", params![rid]).unwrap();
        let fid = conn.last_insert_rowid();
        conn.execute("INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at) VALUES (?1, 'C:\\\\T\\\\x.jpg', 'x.jpg', '.jpg', 'image', 100, 100, '2026-01-01')", params![fid]).unwrap();
        let mid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO faces (media_id, person_id, bbox_json, confidence, embedding) VALUES (?1, NULL, '{\"x\":0,\"y\":0,\"w\":0.5,\"h\":0.5}', 0.9, ?2)",
            params![mid, bytes],
        ).unwrap();

        let stored: Vec<u8> = conn.query_row("SELECT embedding FROM faces LIMIT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(stored.len(), 2048);
        let decoded = embedding_from_le_bytes(&stored).unwrap();
        assert_eq!(decoded.len(), ARCFACE_EMBEDDING_DIM);
        for (a, b) in emb.iter().zip(decoded.iter()) {
            assert_eq!(a.to_bits(), b.to_bits());
        }
    }

    #[test]
    fn scrfd_empty_heads_returns_error() {
        let empty = vec![
            ScrfdStrideOutput { stride: 8, num_anchors: 2, scores: Vec::new(), bboxes: Vec::new(), kps: Vec::new() },
            ScrfdStrideOutput { stride: 16, num_anchors: 2, scores: Vec::new(), bboxes: Vec::new(), kps: Vec::new() },
            ScrfdStrideOutput { stride: 32, num_anchors: 2, scores: Vec::new(), bboxes: Vec::new(), kps: Vec::new() },
        ];
        assert!(validate_scrfd_stride_groups(&empty).is_err());
    }

    #[test]
    fn edge_face_thumb_preserves_square_aspect_without_distortion() {
        let base = std::env::temp_dir().join(format!(
            "bicasa_edge_face_{}_{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();

        // Rectangular image with a bright white 40x40 square placed flush at the top-left corner
        let mut rgb = RgbImage::from_pixel(300, 120, Rgb([20, 20, 24]));
        for y in 0..40 {
            for x in 0..40 {
                rgb.put_pixel(x, y, Rgb([250, 250, 250]));
            }
        }
        let img = DynamicImage::ImageRgb8(rgb);

        // Case 1: Edge face where crop side (160? wait 60*1.6=96 <= 120) shifts inward cleanly
        let bbox_small_edge = [0.0f32, 0.0f32, 40.0 / 300.0, 40.0 / 120.0];
        let rel1 = generate_face_thumb_webp(&base, &img, &bbox_small_edge, 1).unwrap();
        let out1 = image::open(base.join(rel1)).unwrap().to_rgb8();
        assert_eq!(out1.dimensions(), (FACE_THUMB_SIZE, FACE_THUMB_SIZE));
        let (mut min_x, mut max_x, mut min_y, mut max_y) = (160u32, 0u32, 160u32, 0u32);
        for y in 0..160 {
            for x in 0..160 {
                if out1.get_pixel(x, y).0[0] > 200 {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        let w1 = max_x - min_x + 1;
        let h1 = max_y - min_y + 1;
        assert!(
            w1.abs_diff(h1) <= 2,
            "edge face thumb must preserve 1:1 square aspect (got {}x{})",
            w1,
            h1
        );

        // Case 2: Large edge face whose expanded square exceeds image short edge (padding path)
        let bbox_large_edge = [0.0f32, 0.0f32, 40.0 / 300.0, 100.0 / 120.0];
        let rel2 = generate_face_thumb_webp(&base, &img, &bbox_large_edge, 2).unwrap();
        let out2 = image::open(base.join(rel2)).unwrap().to_rgb8();
        assert_eq!(out2.dimensions(), (FACE_THUMB_SIZE, FACE_THUMB_SIZE));
        let (mut min_x2, mut max_x2, mut min_y2, mut max_y2) = (160u32, 0u32, 160u32, 0u32);
        for y in 0..160 {
            for x in 0..160 {
                if out2.get_pixel(x, y).0[0] > 200 {
                    min_x2 = min_x2.min(x);
                    max_x2 = max_x2.max(x);
                    min_y2 = min_y2.min(y);
                    max_y2 = max_y2.max(y);
                }
            }
        }
        let w2 = max_x2 - min_x2 + 1;
        let h2 = max_y2 - min_y2 + 1;
        assert!(
            w2.abs_diff(h2) <= 2,
            "padded edge face thumb must preserve 1:1 square aspect (got {}x{})",
            w2,
            h2
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn load_image_for_face_scan_single_open_decodes_builtin_image() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!(
            "bicasa_face_single_open_{}_{}",
            std::process::id(),
            nanos
        ));
        let cache = base.join("cache");
        fs::create_dir_all(&cache).unwrap();
        let src = base.join("sample.jpg");
        image::RgbImage::from_pixel(120, 80, image::Rgb([80, 120, 160]))
            .save(&src)
            .unwrap();
        let loaded = load_image_for_face_scan(
            &cache,
            &src.to_string_lossy(),
            ".jpg",
            1,
            100,
            None,
            None,
        )
        .unwrap();
        assert_eq!(loaded.dimensions(), (120, 80));
        let _ = fs::remove_dir_all(&base);
    }
}
