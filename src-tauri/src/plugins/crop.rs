use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::plugins::EditPlugin;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CropParams {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub straighten_deg: f64,
    #[serde(default)]
    pub rotate90: u16,
    #[serde(default)]
    pub aspect_preset: Option<String>,
}

impl Default for CropParams {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
            straighten_deg: 0.0,
            rotate90: 0,
            aspect_preset: None,
        }
    }
}

pub struct CropPlugin;

impl CropPlugin {
    pub fn apply_typed(img: DynamicImage, params: &CropParams) -> DynamicImage {
        let mut current = match params.rotate90 % 360 {
            90 => img.rotate90(),
            180 => img.rotate180(),
            270 => img.rotate270(),
            _ => img,
        };

        // Apply straighten rotation with exact borderless zoom compensation (matches CropEditor.tsx preview!)
        if params.straighten_deg.abs() > 0.05 {
            let (cw, ch) = current.dimensions();
            let zoom = straighten_zoom_factor(cw, ch, params.straighten_deg);
            current = rotate_bilinear_centered(current, params.straighten_deg, zoom);
        }

        // Exact normalized crop clamped safely inside image bounds
        let (iw, ih) = current.dimensions();
        if iw == 0 || ih == 0 {
            return current;
        }
        let cx = params.x.clamp(0.0, 0.999);
        let cy = params.y.clamp(0.0, 0.999);
        let cw = params.w.clamp(0.01, 1.0 - cx);
        let ch = params.h.clamp(0.01, 1.0 - cy);

        let is_identity = cx < 0.001 && cy < 0.001 && (cw - 1.0).abs() < 0.001 && (ch - 1.0).abs() < 0.001;
        if is_identity {
            return current;
        }

        let px = (cx * iw as f64).round() as u32;
        let py = (cy * ih as f64).round() as u32;
        let pw = (cw * iw as f64).round().max(1.0) as u32;
        let ph = (ch * ih as f64).round().max(1.0) as u32;

        let clamped_x = px.min(iw.saturating_sub(1));
        let clamped_y = py.min(ih.saturating_sub(1));
        let clamped_w = pw.min(iw - clamped_x).max(1);
        let clamped_h = ph.min(ih - clamped_y).max(1);

        current.crop_imm(clamped_x, clamped_y, clamped_w, clamped_h)
    }
}

impl EditPlugin for CropPlugin {
    fn id(&self) -> &'static str {
        "editor-crop"
    }

    fn apply(&self, img: DynamicImage, params: &serde_json::Value) -> Result<DynamicImage, String> {
        let parsed: CropParams = serde_json::from_value(params.clone())
            .map_err(|e| format!("Invalid Crop params: {}", e))?;
        Ok(Self::apply_typed(img, &parsed))
    }
}

/// Bilinear arbitrary-angle rotation around image center (positive degrees = clockwise, matching CSS rotate).
fn rotate_bilinear_centered(img: DynamicImage, angle_deg: f64, zoom: f64) -> DynamicImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    if w == 0 || h == 0 {
        return img;
    }

    let cx = (w as f64 - 1.0) / 2.0;
    let cy = (h as f64 - 1.0) / 2.0;
    // Inverse mapping: for output (ox, oy), sample source by rotating -angle_deg
    let rad = -angle_deg.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let inv_zoom = 1.0 / zoom.max(1.0);

    let mut out = RgbaImage::new(w, h);
    let max_x = (w - 1) as f64;
    let max_y = (h - 1) as f64;

    for y in 0..h {
        let dy = (y as f64 - cy) * inv_zoom;
        for x in 0..w {
            let dx = (x as f64 - cx) * inv_zoom;
            let sx = (dx * cos_a - dy * sin_a) + cx;
            let sy = (dx * sin_a + dy * cos_a) + cy;

            if sx < 0.0 || sy < 0.0 || sx > max_x || sy > max_y {
                out.put_pixel(x, y, Rgba([17, 17, 19, 255]));
                continue;
            }

            let x0 = sx.floor() as u32;
            let y0 = sy.floor() as u32;
            let x1 = (x0 + 1).min(w - 1);
            let y1 = (y0 + 1).min(h - 1);
            let fx = sx - x0 as f64;
            let fy = sy - y0 as f64;

            let p00 = rgba.get_pixel(x0, y0).0;
            let p10 = rgba.get_pixel(x1, y0).0;
            let p01 = rgba.get_pixel(x0, y1).0;
            let p11 = rgba.get_pixel(x1, y1).0;

            let mut px = [0u8; 4];
            for c in 0..4 {
                let top = p00[c] as f64 * (1.0 - fx) + p10[c] as f64 * fx;
                let bot = p01[c] as f64 * (1.0 - fx) + p11[c] as f64 * fx;
                let val = top * (1.0 - fy) + bot * fy;
                px[c] = val.round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(x, y, Rgba(px));
        }
    }

    DynamicImage::ImageRgba8(out)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
}

pub fn encode_image_bytes(
    img: &DynamicImage,
    format: &str,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let q = quality.clamp(50, 100);
    match format.to_lowercase().as_str() {
        "png" => {
            let mut cursor = Cursor::new(Vec::new());
            img.write_to(&mut cursor, ImageFormat::Png)
                .map_err(|e| format!("PNG 編碼失敗：{}", e))?;
            Ok(cursor.into_inner())
        }
        "webp" => {
            if img.color().has_alpha() {
                let rgba = img.to_rgba8();
                let (w, h) = rgba.dimensions();
                let enc = webp::Encoder::from_rgba(&rgba, w, h);
                Ok(enc.encode(q as f32).to_vec())
            } else {
                let rgb = img.to_rgb8();
                let (w, h) = rgb.dimensions();
                let enc = webp::Encoder::from_rgb(&rgb, w, h);
                Ok(enc.encode(q as f32).to_vec())
            }
        }
        _ => {
            let rgb = img.to_rgb8();
            let mut cursor = Cursor::new(Vec::new());
            let encoder = JpegEncoder::new_with_quality(&mut cursor, q);
            rgb.write_with_encoder(encoder)
                .map_err(|e| format!("JPEG 編碼失敗：{}", e))?;
            Ok(cursor.into_inner())
        }
    }
}

pub fn write_atomic_file(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("無法建立輸出資料夾：{}", e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(".bicasa_export_{}_{}.tmp", std::process::id(), nanos);
    let tmp_path = dest.with_file_name(tmp_name);

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("寫入暫存檔失敗：{}", e));
    }
    fs::rename(&tmp_path, dest).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("覆寫或重新命名輸出檔失敗：{}", e)
    })?;
    Ok(())
}

pub fn parse_crop_params(recipe_json: &str) -> Result<CropParams, String> {
    serde_json::from_str::<CropParams>(recipe_json)
        .map_err(|e| format!("無法解析裁切設定 JSON：{}", e))
}

pub fn validate_overwrite_ext(ext: &str) -> Result<(), String> {
    match ext.to_lowercase().as_str() {
        ".jpg" | ".jpeg" | ".png" | ".webp" => Ok(()),
        _ => Err("覆寫原檔僅支援 JPG / PNG / WebP 格式，請改用「另存新檔」匯出".to_string()),
    }
}

/// Exact zoom factor guaranteeing no dark background corners after arbitrary-angle rotation
/// around the image center for any aspect ratio (uses pixel-center span `(w-1)/(h-1)` so even
/// small images at 45° never clip at corners, plus a 1.002 safety margin for rounding).
pub fn straighten_zoom_factor(w: u32, h: u32, straighten_deg: f64) -> f64 {
    let abs_deg = straighten_deg.abs();
    if abs_deg <= 0.05 || w <= 1 || h <= 1 {
        return 1.0;
    }
    let theta = abs_deg.to_radians();
    let wf = (w - 1) as f64;
    let hf = (h - 1) as f64;
    let ar = (wf / hf).max(hf / wf);
    (theta.cos() + ar * theta.sin()) * 1.002
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_dimensions_and_bounds() {
        let img = DynamicImage::ImageRgb8(image::RgbImage::new(200, 100));
        let out = CropPlugin::apply_typed(
            img,
            &CropParams {
                x: 0.25,
                y: 0.2,
                w: 0.5,
                h: 0.6,
                straighten_deg: 0.0,
                rotate90: 0,
                aspect_preset: None,
            },
        );
        assert_eq!(out.dimensions(), (100, 60));
    }

    #[test]
    fn rotate_90_swaps_dimensions() {
        let img = DynamicImage::ImageRgb8(image::RgbImage::new(160, 90));
        let out = CropPlugin::apply_typed(
            img,
            &CropParams {
                rotate90: 90,
                ..Default::default()
            },
        );
        assert_eq!(out.dimensions(), (90, 160));
    }

    #[test]
    fn rotate_90_then_crop_matches_rotated_coordinates() {
        let mut rgb = image::RgbImage::new(100, 60);
        // Mark the right side (x >= 50) of the original landscape image green
        for y in 0..60 {
            for x in 0..100 {
                rgb.put_pixel(
                    x,
                    y,
                    if x >= 50 {
                        image::Rgb([0, 220, 0])
                    } else {
                        image::Rgb([220, 0, 0])
                    },
                );
            }
        }
        // After rotate90 CW: dimensions are (60, 100); original right half is now bottom half (y >= 50)
        let out = CropPlugin::apply_typed(
            DynamicImage::ImageRgb8(rgb),
            &CropParams {
                x: 0.0,
                y: 0.5,
                w: 1.0,
                h: 0.5,
                rotate90: 90,
                straighten_deg: 0.0,
                aspect_preset: None,
            },
        );
        assert_eq!(out.dimensions(), (60, 50));
        let px = out.get_pixel(30, 25).0;
        assert!(px[1] > 180 && px[0] < 40, "expected green bottom half after 90deg CW, got {:?}", px);
    }

    #[test]
    fn straighten_preserves_dimensions_without_black_corner() {
        let cases = [(120u32, 90u32), (150, 100), (160, 90)];
        let angles = [5.0f64, -15.0, 45.0];

        for (w, h) in cases {
            let mut rgb = image::RgbImage::new(w, h);
            for p in rgb.pixels_mut() {
                *p = image::Rgb([220, 140, 80]);
            }
            let base = DynamicImage::ImageRgb8(rgb);
            for deg in angles {
                let out = CropPlugin::apply_typed(
                    base.clone(),
                    &CropParams {
                        straighten_deg: deg,
                        ..Default::default()
                    },
                );
                assert_eq!(out.dimensions(), (w, h));
                let corners = [
                    (0, 0),
                    (w - 1, 0),
                    (0, h - 1),
                    (w - 1, h - 1),
                ];
                for (cx, cy) in corners {
                    let px = out.get_pixel(cx, cy).0;
                    assert!(
                        px[0] > 180,
                        "expected no dark corner at ({},{}) for {}x{} @ {}°, got {:?}",
                        cx,
                        cy,
                        w,
                        h,
                        deg,
                        px
                    );
                }
            }
        }
    }

    #[test]
    fn overwrite_original_only_allows_safe_writable_formats() {
        for ok_ext in [".jpg", ".JPG", ".jpeg", ".png", ".webp", ".WebP"] {
            assert!(
                validate_overwrite_ext(ok_ext).is_ok(),
                "expected {} to be allowed for overwrite",
                ok_ext
            );
        }
        for bad_ext in [".heic", ".heif", ".cr2", ".cr3", ".arw", ".nef", ".dng", ".raf", ".tif", ".tiff", ".bmp", ".gif"] {
            assert!(
                validate_overwrite_ext(bad_ext).is_err(),
                "expected {} to be rejected for overwrite",
                bad_ext
            );
        }
    }

    #[test]
    fn export_writes_copy_without_modifying_original() {
        let dir = std::env::temp_dir().join("bicasa_crop_test");
        let _ = fs::create_dir_all(&dir);
        let orig = dir.join("orig.png");
        let copy = dir.join("copy.jpg");
        let img = DynamicImage::ImageRgb8(image::RgbImage::from_pixel(100, 80, image::Rgb([10, 120, 220])));
        img.save(&orig).unwrap();
        let orig_bytes_before = fs::read(&orig).unwrap();

        let cropped = CropPlugin::apply_typed(
            img,
            &CropParams {
                x: 0.1,
                y: 0.1,
                w: 0.5,
                h: 0.5,
                ..Default::default()
            },
        );
        let encoded = encode_image_bytes(&cropped, "jpg", 90).unwrap();
        write_atomic_file(&copy, &encoded).unwrap();

        assert!(copy.exists());
        assert_eq!(fs::read(&orig).unwrap(), orig_bytes_before);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn encode_webp_preserves_alpha_channel() {
        let mut rgba = RgbaImage::new(64, 64);
        for y in 0..64 {
            for x in 0..64 {
                if x < 16 || x >= 48 || y < 16 || y >= 48 {
                    rgba.put_pixel(x, y, Rgba([0, 0, 0, 0]));
                } else {
                    rgba.put_pixel(x, y, Rgba([40, 160, 230, 255]));
                }
            }
        }
        let img = DynamicImage::ImageRgba8(rgba);
        let encoded = encode_image_bytes(&img, "webp", 90).unwrap();
        let decoded = image::load_from_memory_with_format(&encoded, ImageFormat::WebP).unwrap();
        assert!(decoded.color().has_alpha(), "decoded WebP must preserve alpha channel");
        let out = decoded.to_rgba8();
        assert_eq!(out.get_pixel(2, 2).0[3], 0, "transparent corner must stay transparent");
        assert_eq!(out.get_pixel(32, 32).0[3], 255, "opaque center must stay opaque");
    }
}
