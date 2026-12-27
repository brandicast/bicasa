use std::fs;
use std::path::{Path, PathBuf};

fn copy_if_needed(src: &Path, dst: &Path) {
    if !src.is_file() {
        return;
    }
    let needs_copy = match (fs::metadata(src), fs::metadata(dst)) {
        (Ok(sm), Ok(dm)) => sm.len() != dm.len(),
        (Ok(_), Err(_)) => true,
        _ => false,
    };
    if needs_copy {
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::copy(src, dst);
    }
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

fn stage_directml_dll() {
    #[cfg(target_os = "windows")]
    {
        let Ok(out_dir) = std::env::var("OUT_DIR") else {
            return;
        };
        let out_path = PathBuf::from(out_dir);
        let Some(profile_dir) = find_profile_dir(&out_path) else {
            return;
        };
        let Some(target_root) = profile_dir.parent() else {
            return;
        };

        let dml_in_profile = profile_dir.join("DirectML.dll");
        let staged_dml = target_root.join("bicasa-resources").join("DirectML.dll");
        println!("cargo:rerun-if-changed={}", dml_in_profile.display());

        let candidates = [
            dml_in_profile.clone(),
            target_root.join("release").join("DirectML.dll"),
            target_root.join("debug").join("DirectML.dll"),
        ];

        if let Some(found) = candidates.iter().find(|p| p.is_file()) {
            // Ensure `cargo test` binaries inside `target/{profile}/deps/` find DirectML.dll
            copy_if_needed(found, &profile_dir.join("deps").join("DirectML.dll"));
            // Ensure profile dir itself also has DirectML.dll (in case ort-sys hasn't copied it here yet)
            copy_if_needed(found, &dml_in_profile);
            // Stage resource copy for Tauri bundler (`bundle.resources`)
            copy_if_needed(found, &staged_dml);
        }
    }
}

fn main() {
    stage_directml_dll();
    tauri_build::build()
}
