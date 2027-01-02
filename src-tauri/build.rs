use std::fs;
use std::path::{Path, PathBuf};

fn copy_if_needed(src: &Path, dst: &Path) -> Result<(), String> {
    if !src.is_file() {
        return Err(format!("source file does not exist: {}", src.display()));
    }
    if src == dst {
        return Ok(());
    }
    if let (Ok(cs), Ok(cd)) = (fs::canonicalize(src), fs::canonicalize(dst)) {
        if cs == cd {
            return Ok(());
        }
    }
    let needs_copy = match (fs::metadata(src), fs::metadata(dst)) {
        (Ok(sm), Ok(dm)) => sm.len() != dm.len(),
        (Ok(_), Err(_)) => true,
        (Err(e), _) => {
            return Err(format!(
                "failed to stat source file {}: {}",
                src.display(),
                e
            ));
        }
    };
    if needs_copy {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| {
                format!("failed to create directory {}: {}", parent.display(), e)
            })?;
        }
        fs::copy(src, dst).map_err(|e| {
            format!(
                "failed to copy {} -> {}: {}",
                src.display(),
                dst.display(),
                e
            )
        })?;
    }
    Ok(())
}

fn find_profile_dir(out_path: &Path) -> Option<PathBuf> {
    // Support both classic `.../target/{profile}/build/bicasa-<hash>/out`
    // and newer `.../target/{profile}/build/bicasa/<hash>/out`.
    for anc in out_path.ancestors() {
        if anc.file_name().and_then(|n| n.to_str()) == Some("build") {
            return anc.parent().map(|p| p.to_path_buf());
        }
    }
    None
}

fn stage_directml_dll(is_release: bool) {
    #[cfg(target_os = "windows")]
    {
        let Ok(out_dir) = std::env::var("OUT_DIR") else {
            if is_release {
                panic!("OUT_DIR environment variable is missing; cannot stage DirectML.dll");
            }
            println!("cargo:warning=OUT_DIR environment variable is missing; skipping DirectML.dll staging");
            return;
        };
        let out_path = PathBuf::from(out_dir);
        let Some(profile_dir) = find_profile_dir(&out_path) else {
            if is_release {
                panic!("failed to locate target profile directory from OUT_DIR={}", out_path.display());
            }
            println!("cargo:warning=failed to locate target profile directory; skipping DirectML.dll staging");
            return;
        };
        let Some(target_root) = profile_dir.parent() else {
            if is_release {
                panic!("failed to locate target root directory from profile_dir={}", profile_dir.display());
            }
            println!("cargo:warning=failed to locate target root directory; skipping DirectML.dll staging");
            return;
        };

        let dml_in_profile = profile_dir.join("DirectML.dll");
        let staged_dml = target_root.join("bicasa-resources").join("DirectML.dll");
        println!("cargo:rerun-if-changed={}", dml_in_profile.display());

        let candidates = [
            dml_in_profile.clone(),
            target_root.join("release").join("DirectML.dll"),
            target_root.join("debug").join("DirectML.dll"),
            staged_dml.clone(),
        ];

        let Some(found) = candidates.iter().find(|p| p.is_file()) else {
            let msg = format!(
                "DirectML.dll not found in any candidate path: {:?}",
                candidates.iter().map(|p| p.display().to_string()).collect::<Vec<_>>()
            );
            if is_release {
                panic!("{}", msg);
            }
            println!("cargo:warning={}", msg);
            return;
        };

        let targets = [
            profile_dir.join("deps").join("DirectML.dll"),
            dml_in_profile,
            staged_dml,
        ];
        for dst in &targets {
            if let Err(err) = copy_if_needed(found, dst) {
                if is_release {
                    panic!("failed to stage DirectML.dll: {}", err);
                }
                println!("cargo:warning=failed to stage DirectML.dll: {}", err);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = is_release;
    }
}

#[cfg(target_os = "windows")]
const MSVC_CRT_DLLS: &[&str] = &[
    "msvcp140.dll",
    "msvcp140_1.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
];

#[cfg(target_os = "windows")]
fn has_all_msvc_crt_dlls(dir: &Path) -> bool {
    dir.is_dir() && MSVC_CRT_DLLS.iter().all(|name| dir.join(name).is_file())
}

#[cfg(target_os = "windows")]
fn parse_version_tuple(name: &str) -> Vec<u64> {
    name.split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<u64>().ok())
        .collect()
}

#[cfg(target_os = "windows")]
fn collect_crt_subdirs(x64_dir: &Path, out: &mut Vec<(Vec<u64>, PathBuf)>, parent_ver: Vec<u64>) {
    let Ok(entries) = fs::read_dir(x64_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("Microsoft.VC") && name.ends_with(".CRT") && has_all_msvc_crt_dlls(&path)
        {
            let mut key = parent_ver.clone();
            key.extend(parse_version_tuple(&name));
            out.push((key, path));
        }
    }
}

#[cfg(target_os = "windows")]
fn find_msvc_crt_dir() -> Option<PathBuf> {
    let mut found: Vec<(Vec<u64>, PathBuf)> = Vec::new();

    if let Ok(redist_env) = std::env::var("VCToolsRedistDir") {
        let trimmed = redist_env.trim();
        if !trimmed.is_empty() {
            let base = PathBuf::from(trimmed);
            let env_ver = base
                .file_name()
                .and_then(|n| n.to_str())
                .map(parse_version_tuple)
                .unwrap_or_default();
            collect_crt_subdirs(&base.join("x64"), &mut found, env_ver.clone());
            if found.is_empty() && has_all_msvc_crt_dlls(&base.join("x64")) {
                return Some(base.join("x64"));
            }
            if found.is_empty() && has_all_msvc_crt_dlls(&base) {
                return Some(base);
            }
            if !found.is_empty() {
                found.sort_by(|a, b| b.0.cmp(&a.0));
                return Some(found[0].1.clone());
            }
        }
    }

    for vs_root_str in [
        r"C:\Program Files (x86)\Microsoft Visual Studio",
        r"C:\Program Files\Microsoft Visual Studio",
    ] {
        let vs_root = Path::new(vs_root_str);
        let Ok(years) = fs::read_dir(vs_root) else {
            continue;
        };
        for year in years.flatten() {
            let year_path = year.path();
            if !year_path.is_dir() {
                continue;
            }
            let Ok(editions) = fs::read_dir(&year_path) else {
                continue;
            };
            for edition in editions.flatten() {
                let msvc_root = edition.path().join("VC").join("Redist").join("MSVC");
                let Ok(versions) = fs::read_dir(&msvc_root) else {
                    continue;
                };
                for ver_entry in versions.flatten() {
                    let ver_path = ver_entry.path();
                    if !ver_path.is_dir() {
                        continue;
                    }
                    let ver_name = ver_entry.file_name().to_string_lossy().to_string();
                    let ver_tuple = parse_version_tuple(&ver_name);
                    if ver_tuple.is_empty() {
                        continue;
                    }
                    collect_crt_subdirs(&ver_path.join("x64"), &mut found, ver_tuple);
                }
            }
        }
    }

    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().next().map(|(_, p)| p)
}

fn stage_msvc_crt_dlls(is_release: bool) {
    #[cfg(target_os = "windows")]
    {
        println!("cargo:rerun-if-env-changed=VCToolsRedistDir");

        let Ok(out_dir) = std::env::var("OUT_DIR") else {
            if is_release {
                panic!("OUT_DIR environment variable is missing; cannot stage MSVC CRT DLLs");
            }
            println!("cargo:warning=OUT_DIR environment variable is missing; skipping MSVC CRT DLL staging");
            return;
        };
        let out_path = PathBuf::from(out_dir);
        let Some(profile_dir) = find_profile_dir(&out_path) else {
            if is_release {
                panic!("failed to locate target profile directory from OUT_DIR={}", out_path.display());
            }
            println!("cargo:warning=failed to locate target profile directory; skipping MSVC CRT DLL staging");
            return;
        };
        let Some(target_root) = profile_dir.parent() else {
            if is_release {
                panic!("failed to locate target root directory from profile_dir={}", profile_dir.display());
            }
            println!("cargo:warning=failed to locate target root directory; skipping MSVC CRT DLL staging");
            return;
        };

        let Some(crt_dir) = find_msvc_crt_dir() else {
            let msg = format!(
                "MSVC redistributable CRT directory containing {:?} not found via VCToolsRedistDir or Visual Studio installations",
                MSVC_CRT_DLLS
            );
            if is_release {
                panic!("{}", msg);
            }
            println!("cargo:warning={}", msg);
            return;
        };

        println!("cargo:rerun-if-changed={}", crt_dir.display());
        let resources_dir = target_root.join("bicasa-resources");
        let deps_dir = profile_dir.join("deps");

        for dll_name in MSVC_CRT_DLLS {
            let src = crt_dir.join(dll_name);
            for dst in [
                resources_dir.join(dll_name),
                profile_dir.join(dll_name),
                deps_dir.join(dll_name),
            ] {
                if let Err(err) = copy_if_needed(&src, &dst) {
                    if is_release {
                        panic!("failed to stage MSVC CRT DLL {}: {}", dll_name, err);
                    }
                    println!("cargo:warning=failed to stage MSVC CRT DLL {}: {}", dll_name, err);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = is_release;
    }
}

fn main() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon-1024.png");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=icons/128x128@2x.png");
    println!("cargo:rerun-if-changed=windows/installer/sidebar.bmp");
    println!("cargo:rerun-if-changed=windows/installer/header.bmp");
    println!("cargo:rerun-if-changed=windows/installer/dialog.bmp");
    println!("cargo:rerun-if-changed=windows/installer/banner.bmp");
    println!("cargo:rerun-if-changed=windows/hooks.nsh");
    println!("cargo:rerun-if-changed=windows/nsis/TradChinese.nsh");
    println!("cargo:rerun-if-changed=windows/nsis/English.nsh");

    let is_release = std::env::var("PROFILE").as_deref() == Ok("release");
    stage_directml_dll(is_release);
    stage_msvc_crt_dlls(is_release);
    tauri_build::build()
}
