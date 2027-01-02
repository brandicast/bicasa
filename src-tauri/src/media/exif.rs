use std::fs::File;
use std::io::{BufReader, Seek, SeekFrom};
use std::path::Path;

use exif::{In, Reader, Tag, Value};
use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedExif {
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_length: Option<String>,
    pub aperture: Option<String>,
    pub shutter_speed: Option<String>,
    pub iso: Option<u32>,
    pub color_space: Option<String>,
    #[serde(skip_serializing)]
    pub taken_at: Option<String>,
    #[serde(skip_serializing)]
    pub orientation: u32,
}

#[derive(Debug, Clone, Default)]
pub struct ImageMeta {
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub taken_at: Option<String>,
    pub camera_model: Option<String>,
    pub exif_json: Option<String>,
}

pub fn read_image_meta(path: &Path) -> ImageMeta {
    let mut width = None;
    let mut height = None;

    // Single File::open handle for both image header dimensions and EXIF metadata (NAS-friendly)
    let exif_data = if let Ok(file) = File::open(path) {
        let mut reader = BufReader::new(file);
        if let Ok(sz) = imagesize::reader_size(&mut reader) {
            if sz.width > 0 && sz.height > 0 {
                width = Some(sz.width as i64);
                height = Some(sz.height as i64);
            }
        }
        let _ = reader.seek(SeekFrom::Start(0));
        read_exif_from_reader(&mut reader)
    } else {
        ExtractedExif {
            orientation: 1,
            ..Default::default()
        }
    };

    // Swap stored dimensions when EXIF orientation rotates 90/270 degrees
    if matches!(exif_data.orientation, 5 | 6 | 7 | 8) {
        std::mem::swap(&mut width, &mut height);
    }

    let has_any_exif = exif_data.camera.is_some()
        || exif_data.lens.is_some()
        || exif_data.focal_length.is_some()
        || exif_data.aperture.is_some()
        || exif_data.shutter_speed.is_some()
        || exif_data.iso.is_some()
        || exif_data.color_space.is_some();

    let exif_json = if has_any_exif {
        serde_json::to_string(&exif_data).ok()
    } else {
        None
    };

    ImageMeta {
        width,
        height,
        taken_at: exif_data.taken_at,
        camera_model: exif_data.camera,
        exif_json,
    }
}

pub fn read_exif_orientation(path: &Path) -> u32 {
    let Ok(file) = File::open(path) else {
        return 1;
    };
    let mut reader = BufReader::new(file);
    read_exif_orientation_from_reader(&mut reader)
}

pub fn read_exif_orientation_from_reader<R: std::io::BufRead + Seek>(reader: &mut R) -> u32 {
    let Ok(exif) = Reader::new().read_from_container(reader) else {
        return 1;
    };
    exif.get_field(Tag::Orientation, In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(1)
}

fn read_exif_from_reader<R: std::io::BufRead + Seek>(reader: &mut R) -> ExtractedExif {
    let mut out = ExtractedExif {
        orientation: 1,
        ..Default::default()
    };

    let Ok(exif) = Reader::new().read_from_container(reader) else {
        return out;
    };

    if let Some(f) = exif.get_field(Tag::Orientation, In::PRIMARY) {
        if let Some(v) = f.value.get_uint(0) {
            out.orientation = v;
        }
    }

    let make = get_ascii(&exif, Tag::Make);
    let model = get_ascii(&exif, Tag::Model);
    out.camera = match (make, model) {
        (Some(mk), Some(md)) => {
            if md.to_lowercase().starts_with(&mk.to_lowercase()) {
                Some(md)
            } else {
                Some(format!("{} {}", mk, md))
            }
        }
        (None, Some(md)) => Some(md),
        (Some(mk), None) => Some(mk),
        (None, None) => None,
    };

    out.lens = get_ascii(&exif, Tag::LensModel);

    if let Some(f) = exif.get_field(Tag::FocalLength, In::PRIMARY) {
        if let Value::Rational(ref v) = f.value {
            if let Some(r) = v.first() {
                if r.denom != 0 {
                    let mm = r.num as f64 / r.denom as f64;
                    if (mm - mm.round()).abs() < 0.05 {
                        out.focal_length = Some(format!("{:.0} mm", mm));
                    } else {
                        out.focal_length = Some(format!("{:.1} mm", mm));
                    }
                }
            }
        }
    }

    if let Some(f) = exif.get_field(Tag::FNumber, In::PRIMARY) {
        if let Value::Rational(ref v) = f.value {
            if let Some(r) = v.first() {
                if r.denom != 0 {
                    let fnum = r.num as f64 / r.denom as f64;
                    out.aperture = Some(format!("ƒ/{:.1}", fnum));
                }
            }
        }
    }

    if let Some(f) = exif.get_field(Tag::ExposureTime, In::PRIMARY) {
        if let Value::Rational(ref v) = f.value {
            if let Some(r) = v.first() {
                if r.num != 0 && r.denom != 0 {
                    let sec = r.num as f64 / r.denom as f64;
                    if sec >= 1.0 {
                        out.shutter_speed = Some(format!("{:.1} s", sec));
                    } else {
                        let inv = (1.0 / sec).round() as u64;
                        out.shutter_speed = Some(format!("1/{} s", inv));
                    }
                }
            }
        }
    }

    if let Some(f) = exif.get_field(Tag::PhotographicSensitivity, In::PRIMARY) {
        out.iso = f.value.get_uint(0);
    }

    if let Some(f) = exif.get_field(Tag::ColorSpace, In::PRIMARY) {
        out.color_space = match f.value.get_uint(0) {
            Some(1) => Some("sRGB".to_string()),
            Some(65535) => Some("Uncalibrated".to_string()),
            _ => None,
        };
    }

    if let Some(dt_str) = get_ascii(&exif, Tag::DateTimeOriginal)
        .or_else(|| get_ascii(&exif, Tag::DateTimeDigitized))
        .or_else(|| get_ascii(&exif, Tag::DateTime))
    {
        out.taken_at = parse_exif_datetime(&dt_str);
    }

    out
}

fn get_ascii(exif: &exif::Exif, tag: Tag) -> Option<String> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    let s = match &field.value {
        Value::Ascii(ref vecs) => vecs
            .first()
            .map(|b| String::from_utf8_lossy(b).trim().trim_matches('\0').to_string()),
        _ => Some(field.display_value().to_string().trim().trim_matches('"').to_string()),
    }?;
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Converts EXIF `"YYYY:MM:DD HH:MM:SS"` into ISO `"YYYY-MM-DDTHH:MM:SS"`
fn parse_exif_datetime(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() < 19 {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes[4] != b':' || bytes[7] != b':' || (bytes[10] != b' ' && bytes[10] != b'T') {
        return None;
    }
    let date = &trimmed[0..10].replace(':', "-");
    let time = &trimmed[11..19];
    if date.starts_with("0000") {
        return None;
    }
    Some(format!("{}T{}", date, time))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_image_meta_single_open_reads_dimensions() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "bicasa_exif_single_open_{}_{}.jpg",
            std::process::id(),
            nanos
        ));
        image::RgbImage::from_pixel(40, 30, image::Rgb([12, 34, 56]))
            .save(&path)
            .unwrap();
        let meta = read_image_meta(&path);
        assert_eq!((meta.width, meta.height), (Some(40), Some(30)));
        let _ = std::fs::remove_file(&path);
    }
}
