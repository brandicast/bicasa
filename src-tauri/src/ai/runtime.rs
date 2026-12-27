use std::path::Path;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone)]
pub struct DetectedFace {
    /// Normalized 0..1 coordinates [x, y, w, h] relative to the EXIF-oriented image.
    pub bbox: [f32; 4],
    pub score: f32,
    /// 5 keypoints in oriented working-image pixel coordinates:
    /// [left_eye, right_eye, nose, left_mouth, right_mouth].
    pub keypoints: [[f32; 2]; 5],
}

pub trait FaceDetector: Send + Sync {
    fn detect(&self, img: &image::DynamicImage) -> Result<Vec<DetectedFace>, String>;
}

pub trait FaceRecognizer: Send + Sync {
    fn extract_embedding(&self, aligned_112: &image::RgbImage) -> Result<Vec<f32>, String>;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderStatus {
    pub configured_mode: String,
    pub active_provider: String,
    pub device_name: Option<String>,
    pub fallback_reason: Option<String>,
    pub cpu_thread_limit: u32,
    pub pause_on_browse: bool,
}

pub fn default_cpu_threads() -> u32 {
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    ((cpus / 2).min(4).max(1)) as u32
}

pub fn normalize_hardware_mode(raw: &str) -> &'static str {
    if raw.trim().eq_ignore_ascii_case("cpu") {
        "cpu"
    } else {
        "directml"
    }
}

static ORT_ENV: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();

pub fn get_ort_env() -> Result<&'static ort::environment::Environment, String> {
    let res = ORT_ENV.get_or_init(|| {
        ort::init()
            .with_name("bicasa")
            .build()
            .map_err(|e| format!("ONNX Runtime 初始化失敗：{}", e))
    });
    match res {
        Ok(env) => Ok(env),
        Err(e) => Err(e.clone()),
    }
}

#[cfg(target_os = "windows")]
pub fn detect_primary_gpu_name() -> Option<String> {
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayDevicesW, DISPLAY_DEVICEW, DISPLAY_DEVICE_ACTIVE,
    };

    let mut fallback: Option<String> = None;
    for i in 0..16u32 {
        let mut dev: DISPLAY_DEVICEW = unsafe { std::mem::zeroed() };
        dev.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
        let ok = unsafe { EnumDisplayDevicesW(std::ptr::null(), i, &mut dev, 0) };
        if ok == 0 {
            break;
        }
        let end = dev
            .DeviceString
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(dev.DeviceString.len());
        let name = String::from_utf16_lossy(&dev.DeviceString[..end])
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let lower = name.to_lowercase();
        let is_software = lower.contains("microsoft basic display")
            || lower.contains("microsoft basic render");
        if (dev.StateFlags & DISPLAY_DEVICE_ACTIVE) != 0 && !is_software {
            return Some(name);
        }
        if fallback.is_none() && !is_software {
            fallback = Some(name);
        }
    }
    fallback
}

#[cfg(not(target_os = "windows"))]
pub fn detect_primary_gpu_name() -> Option<String> {
    None
}

/// Builds an ONNX Runtime session from a file path, applying DirectML best practices
/// (`Sequential` execution + `memory_pattern = false`) and seamlessly degrading to CPU
/// when DirectML initialization fails.
pub fn build_session_from_file(
    model_path: &Path,
    configured_mode: &str,
    cpu_thread_limit: u32,
) -> Result<(ort::session::Session, &'static str, Option<String>), String> {
    let env = get_ort_env()?;
    let mode = normalize_hardware_mode(configured_mode);
    let threads = cpu_thread_limit.clamp(1, 8) as usize;

    if mode == "directml" {
        match try_build_dml_session_from_file(env, model_path, threads) {
            Ok(session) => return Ok((session, "directml", None)),
            Err(dml_err) => {
                let reason = format!("DirectML 初始化失敗，已自動降級為 CPU：{}", dml_err);
                let cpu_session = build_cpu_session_from_file(env, model_path, threads)?;
                return Ok((cpu_session, "cpu", Some(reason)));
            }
        }
    }

    let cpu_session = build_cpu_session_from_file(env, model_path, threads)?;
    Ok((cpu_session, "cpu", None))
}

/// Builds an ONNX Runtime session from in-memory bytes with the same DirectML -> CPU fallback.
pub fn build_session_from_memory(
    model_bytes: &[u8],
    configured_mode: &str,
    cpu_thread_limit: u32,
) -> Result<(ort::session::Session, &'static str, Option<String>), String> {
    let env = get_ort_env()?;
    let mode = normalize_hardware_mode(configured_mode);
    let threads = cpu_thread_limit.clamp(1, 8) as usize;

    if mode == "directml" {
        match try_build_dml_session_from_memory(env, model_bytes, threads) {
            Ok(session) => return Ok((session, "directml", None)),
            Err(dml_err) => {
                let reason = format!("DirectML 初始化失敗，已自動降級為 CPU：{}", dml_err);
                let cpu_session = build_cpu_session_from_memory(env, model_bytes, threads)?;
                return Ok((cpu_session, "cpu", Some(reason)));
            }
        }
    }

    let cpu_session = build_cpu_session_from_memory(env, model_bytes, threads)?;
    Ok((cpu_session, "cpu", None))
}

fn try_build_dml_session_from_file(
    env: &ort::environment::Environment,
    model_path: &Path,
    threads: usize,
) -> Result<ort::session::Session, String> {
    use ort::ep::directml::{DeviceFilter, PerformancePreference};
    use ort::ep::DirectML;
    use ort::session::builder::GraphOptimizationLevel;
    use ort::session::Session;

    Session::builder(env)
        .map_err(|e| e.to_string())?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?
        .with_parallel_execution(false)
        .map_err(|e| e.to_string())?
        .with_memory_pattern(false)
        .map_err(|e| e.to_string())?
        .with_intra_threads(threads)
        .map_err(|e| e.to_string())?
        .with_inter_threads(1)
        .map_err(|e| e.to_string())?
        .with_execution_providers([DirectML::default()
            .with_device_filter(DeviceFilter::Gpu)
            .with_performance_preference(PerformancePreference::HighPerformance)
            .build()
            .error_on_failure()])
        .map_err(|e| e.to_string())?
        .commit_from_file(model_path)
        .map_err(|e| e.to_string())
}

fn build_cpu_session_from_file(
    env: &ort::environment::Environment,
    model_path: &Path,
    threads: usize,
) -> Result<ort::session::Session, String> {
    use ort::ep::CPU;
    use ort::session::builder::GraphOptimizationLevel;
    use ort::session::Session;

    Session::builder(env)
        .map_err(|e| e.to_string())?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?
        .with_intra_threads(threads)
        .map_err(|e| e.to_string())?
        .with_inter_threads(1)
        .map_err(|e| e.to_string())?
        .with_execution_providers([CPU::default().build()])
        .map_err(|e| e.to_string())?
        .commit_from_file(model_path)
        .map_err(|e| e.to_string())
}

fn try_build_dml_session_from_memory(
    env: &ort::environment::Environment,
    model_bytes: &[u8],
    threads: usize,
) -> Result<ort::session::Session, String> {
    use ort::ep::directml::{DeviceFilter, PerformancePreference};
    use ort::ep::DirectML;
    use ort::session::builder::GraphOptimizationLevel;
    use ort::session::Session;

    Session::builder(env)
        .map_err(|e| e.to_string())?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?
        .with_parallel_execution(false)
        .map_err(|e| e.to_string())?
        .with_memory_pattern(false)
        .map_err(|e| e.to_string())?
        .with_intra_threads(threads)
        .map_err(|e| e.to_string())?
        .with_inter_threads(1)
        .map_err(|e| e.to_string())?
        .with_execution_providers([DirectML::default()
            .with_device_filter(DeviceFilter::Gpu)
            .with_performance_preference(PerformancePreference::HighPerformance)
            .build()
            .error_on_failure()])
        .map_err(|e| e.to_string())?
        .commit_from_memory(model_bytes)
        .map_err(|e| e.to_string())
}

fn build_cpu_session_from_memory(
    env: &ort::environment::Environment,
    model_bytes: &[u8],
    threads: usize,
) -> Result<ort::session::Session, String> {
    use ort::ep::CPU;
    use ort::session::builder::GraphOptimizationLevel;
    use ort::session::Session;

    Session::builder(env)
        .map_err(|e| e.to_string())?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?
        .with_intra_threads(threads)
        .map_err(|e| e.to_string())?
        .with_inter_threads(1)
        .map_err(|e| e.to_string())?
        .with_execution_providers([CPU::default().build()])
        .map_err(|e| e.to_string())?
        .commit_from_memory(model_bytes)
        .map_err(|e| e.to_string())
}

/// Constructs a minimal valid ONNX `Identity` model (ir_version=6, opset=11) in protobuf bytes
/// so we can probe real DirectML vs CPU session creation and execution even before any
/// InsightFace model is downloaded.
fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
}

fn pb_varint(field: u32, val: u64, out: &mut Vec<u8>) {
    encode_varint(((field as u64) << 3) | 0, out);
    encode_varint(val, out);
}

fn pb_bytes(field: u32, data: &[u8], out: &mut Vec<u8>) {
    encode_varint(((field as u64) << 3) | 2, out);
    encode_varint(data.len() as u64, out);
    out.extend_from_slice(data);
}

fn pb_str(field: u32, s: &str, out: &mut Vec<u8>) {
    pb_bytes(field, s.as_bytes(), out);
}

fn build_tiny_identity_onnx() -> Vec<u8> {
    // TensorShapeProto { dim: [ { dim_value: 1 }, { dim_value: 1 } ] }
    let mut dim = Vec::new();
    pb_varint(1, 1, &mut dim);
    let mut shape = Vec::new();
    pb_bytes(1, &dim, &mut shape);
    pb_bytes(1, &dim, &mut shape);

    // TypeProto::Tensor { elem_type: 1 (FLOAT), shape }
    let mut tensor_type = Vec::new();
    pb_varint(1, 1, &mut tensor_type);
    pb_bytes(2, &shape, &mut tensor_type);

    // TypeProto { tensor_type (field 1) }
    let mut type_proto = Vec::new();
    pb_bytes(1, &tensor_type, &mut type_proto);

    let make_value_info = |name: &str| {
        let mut vi = Vec::new();
        pb_str(1, name, &mut vi);
        pb_bytes(2, &type_proto, &mut vi);
        vi
    };

    // NodeProto { input: ["x"], output: ["y"], name: "id", op_type: "Identity" }
    let mut node = Vec::new();
    pb_str(1, "x", &mut node);
    pb_str(2, "y", &mut node);
    pb_str(3, "id", &mut node);
    pb_str(4, "Identity", &mut node);

    // GraphProto { node, name: "probe_graph", input: [x], output: [y] }
    let mut graph = Vec::new();
    pb_bytes(1, &node, &mut graph);
    pb_str(2, "probe_graph", &mut graph);
    pb_bytes(11, &make_value_info("x"), &mut graph);
    pb_bytes(12, &make_value_info("y"), &mut graph);

    // OperatorSetIdProto { domain: "", version: 11 }
    let mut opset = Vec::new();
    pb_str(1, "", &mut opset);
    pb_varint(2, 11, &mut opset);

    // ModelProto { ir_version: 6, opset_import: [opset], graph }
    let mut model = Vec::new();
    pb_varint(1, 6, &mut model);
    pb_str(2, "bicasa-probe", &mut model);
    pb_bytes(7, &graph, &mut model);
    pb_bytes(8, &opset, &mut model);
    model
}

/// Probes the ONNX Runtime execution provider by constructing and running a tiny Identity graph.
/// Never panics; returns `"unavailable"` only if even CPU fallback fails.
pub fn probe_runtime(
    configured_mode: &str,
    cpu_thread_limit: u32,
    pause_on_browse: bool,
) -> AiProviderStatus {
    let mode = normalize_hardware_mode(configured_mode).to_string();
    let threads = cpu_thread_limit.clamp(1, 8);
    let device_name = detect_primary_gpu_name();
    let probe_model = build_tiny_identity_onnx();

    match build_session_from_memory(&probe_model, &mode, threads) {
        Ok((mut session, provider, fallback_reason)) => {
            // Run one tiny inference to guarantee the provider actually executes
            let input_res = ort::value::Tensor::from_array(([1usize, 1usize], vec![1.0f32]));
            let run_res = input_res.and_then(|t| session.run(ort::inputs!["x" => t]));
            match run_res {
                Ok(_) => AiProviderStatus {
                    configured_mode: mode,
                    active_provider: provider.to_string(),
                    device_name,
                    fallback_reason,
                    cpu_thread_limit: threads,
                    pause_on_browse,
                },
                Err(run_err) if provider == "directml" => {
                    let reason = format!(
                        "DirectML 推論測試失敗，已自動降級為 CPU：{}",
                        run_err
                    );
                    match get_ort_env().and_then(|env| build_cpu_session_from_memory(env, &probe_model, threads as usize)) {
                        Ok(mut cpu_sess) => {
                            let cpu_ok = ort::value::Tensor::from_array(([1usize, 1usize], vec![1.0f32]))
                                .and_then(|t| cpu_sess.run(ort::inputs!["x" => t]))
                                .is_ok();
                            AiProviderStatus {
                                configured_mode: mode,
                                active_provider: if cpu_ok { "cpu" } else { "unavailable" }.to_string(),
                                device_name,
                                fallback_reason: Some(reason),
                                cpu_thread_limit: threads,
                                pause_on_browse,
                            }
                        }
                        Err(cpu_err) => AiProviderStatus {
                            configured_mode: mode,
                            active_provider: "unavailable".to_string(),
                            device_name,
                            fallback_reason: Some(format!("{}；CPU 亦失敗：{}", reason, cpu_err)),
                            cpu_thread_limit: threads,
                            pause_on_browse,
                        },
                    }
                }
                Err(run_err) => AiProviderStatus {
                    configured_mode: mode,
                    active_provider: "unavailable".to_string(),
                    device_name,
                    fallback_reason: Some(format!("推論執行失敗：{}", run_err)),
                    cpu_thread_limit: threads,
                    pause_on_browse,
                },
            }
        }
        Err(err) => AiProviderStatus {
            configured_mode: mode,
            active_provider: "unavailable".to_string(),
            device_name,
            fallback_reason: Some(err),
            cpu_thread_limit: threads,
            pause_on_browse,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore]
    fn live_probe_directml_and_cpu() {
        let dml = probe_runtime("directml", default_cpu_threads(), true);
        let cpu = probe_runtime("cpu", default_cpu_threads(), true);
        println!("DIRECTML_PROBE={}", serde_json::to_string_pretty(&dml).unwrap());
        println!("CPU_PROBE={}", serde_json::to_string_pretty(&cpu).unwrap());
        assert_ne!(cpu.active_provider, "unavailable");
    }
}
