use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::updater::{get_json, is_newer, Release, CURRENT, REPO};

pub fn find_update() -> Result<Option<Release>, String> {
    let data = get_json(&format!(
        "https://api.github.com/repos/{REPO}/releases/latest"
    ))?;

    let tag = data["tag_name"].as_str().unwrap_or("");
    let draft = data["draft"].as_bool().unwrap_or(false);
    let prerelease = data["prerelease"].as_bool().unwrap_or(false);
    if draft || prerelease || !is_newer(tag, CURRENT) {
        return Ok(None);
    }

    let assets = data["assets"].as_array().cloned().unwrap_or_default();
    let names: Vec<&str> = assets
        .iter()
        .map(|asset| asset["name"].as_str().unwrap_or(""))
        .collect();
    let Some(asset) = pick_asset(&names).map(|i| &assets[i]) else {
        return Ok(None);
    };

    let digest = asset["digest"].as_str().unwrap_or("");
    Ok(Some(Release {
        version: tag.trim_start_matches(['v', 'V']).to_string(),
        url: asset["browser_download_url"]
            .as_str()
            .unwrap_or("")
            .to_string(),
        size: asset["size"].as_u64().unwrap_or(0),
        sha256: digest.strip_prefix("sha256:").unwrap_or("").to_lowercase(),
        notes: data["body"].as_str().unwrap_or("").trim().to_string(),
        page: data["html_url"].as_str().unwrap_or("").to_string(),
    }))
}

fn pick_asset(names: &[&str]) -> Option<usize> {
    let lower: Vec<String> = names.iter().map(|name| name.to_lowercase()).collect();
    lower
        .iter()
        .position(|name| name == "shiori.exe")
        .or_else(|| {
            lower
                .iter()
                .position(|name| name.ends_with(".exe") && !name.contains("setup"))
        })
}

fn base_stem(stem: &str) -> &str {
    let mut base = stem;
    while let Some(rest) = base
        .strip_suffix(".new")
        .or_else(|| base.strip_suffix(".old"))
    {
        base = rest;
    }
    base
}

fn stem_of(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn staging_path(target: &Path) -> PathBuf {
    target.with_file_name(format!("{}.new.exe", stem_of(target)))
}

fn retired_path(target: &Path) -> PathBuf {
    target.with_file_name(format!("{}.old.exe", stem_of(target)))
}

fn free_slot(first: PathBuf, next: fn(&Path) -> PathBuf) -> PathBuf {
    let mut path = first;
    for _ in 0..5 {
        if !path.exists() || fs::remove_file(&path).is_ok() {
            return path;
        }
        path = next(&path);
    }
    path
}

fn access_text(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::PermissionDenied {
        "Windows blocked the update because Shiori is still running somewhere. Quit Shiori from its tray icon, open it again and retry.".into()
    } else {
        error.to_string()
    }
}

fn swap_in(new_exe: &Path, target: &Path) -> Result<PathBuf, String> {
    let retired = free_slot(retired_path(target), retired_path);
    if target.exists() {
        fs::rename(target, &retired).map_err(access_text)?;
    }
    if let Err(e) = fs::rename(new_exe, target) {
        let _ = fs::rename(&retired, target);
        return Err(access_text(e));
    }
    Ok(retired)
}

fn is_leftover(name: &str, base: &str) -> bool {
    let name = name.to_lowercase();
    let Some(rest) = name.strip_prefix(&format!("{}.", base.to_lowercase())) else {
        return false;
    };
    let Some(marks) = rest
        .strip_suffix(".exe.part")
        .or_else(|| rest.strip_suffix(".exe"))
    else {
        return false;
    };
    marks.split('.').all(|mark| mark == "new" || mark == "old")
}

pub fn clean_leftovers() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let base = stem_of(&exe);
    let Some(dir) = exe.parent().map(Path::to_path_buf) else {
        return;
    };
    std::thread::spawn(move || {
        for _ in 0..5 {
            let mut left = false;
            for file in fs::read_dir(&dir).into_iter().flatten().flatten() {
                if is_leftover(&file.file_name().to_string_lossy(), &base) {
                    left |= fs::remove_file(file.path()).is_err();
                }
            }
            if !left {
                return;
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

const AFTER_UPDATE: &str = "--after-update";

pub fn wait_for_previous() {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };

    let args: Vec<String> = std::env::args().collect();
    let pid = args
        .iter()
        .position(|arg| arg == AFTER_UPDATE)
        .and_then(|i| args.get(i + 1))
        .and_then(|pid| pid.parse::<u32>().ok());
    let Some(pid) = pid else {
        return;
    };
    unsafe {
        if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(process, 20_000);
            let _ = CloseHandle(process);
        }
    }
}

pub fn heal_name() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let stem = stem_of(&exe);
    let base = base_stem(&stem);
    if base == stem || base.is_empty() {
        return false;
    }
    let target = exe.with_file_name(format!("{base}.exe"));
    if swap_in(&exe, &target).is_err() {
        return false;
    }
    let args = std::env::args().skip(1);
    std::process::Command::new(&target)
        .args(args)
        .spawn()
        .is_ok()
}

fn uninstall_key(flags: u32) -> Option<winreg::RegKey> {
    use winreg::enums::HKEY_CURRENT_USER;

    winreg::RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Shiori RPC", flags)
        .ok()
}

fn is_installed_copy(key: &winreg::RegKey) -> bool {
    let folder: String = key.get_value("InstallLocation").unwrap_or_default();
    let folder = PathBuf::from(folder.trim_matches('"'));
    std::env::current_exe().is_ok_and(|exe| exe.parent() == Some(folder.as_path()))
}

pub fn sync_installed_version() {
    use winreg::enums::{KEY_READ, KEY_SET_VALUE};

    let Some(key) = uninstall_key(KEY_READ | KEY_SET_VALUE) else {
        return;
    };
    if is_installed_copy(&key) {
        let _ = key.set_value("DisplayVersion", &CURRENT);
    }
}

pub fn download(release: &Release, dest: &Path) -> Result<PathBuf, String> {
    if !release.url.starts_with(&format!("https://github.com/{REPO}/releases/download/")) {
        return Err("the update link doesn't point to the official releases".into());
    }
    let bytes = reqwest::blocking::Client::builder()
        .user_agent(format!("ShioriRPC/{CURRENT}"))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?
        .get(&release.url)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.bytes())
        .map_err(|e| e.to_string())?;

    let wrong_size = release.size > 0 && bytes.len() as u64 != release.size;
    let hash: String = Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let wrong_hash = release.sha256.len() != 64 || hash != release.sha256;
    if wrong_size || wrong_hash {
        return Err("the downloaded file is incomplete or corrupted".into());
    }

    let dest = free_slot(dest.to_path_buf(), staging_path);
    let part = dest.with_extension("exe.part");
    let mut file = fs::File::create(&part).map_err(access_text)?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&part, &dest).map_err(access_text)?;
    Ok(dest)
}

pub fn install(new_exe: &Path) -> Result<(), String> {
    let target = std::env::current_exe().map_err(|e| e.to_string())?;
    let retired = swap_in(new_exe, &target)?;

    let started = std::process::Command::new(&target)
        .arg(AFTER_UPDATE)
        .arg(std::process::id().to_string())
        .spawn();
    if let Err(e) = started {
        let _ = fs::rename(&target, new_exe);
        let _ = fs::rename(&retired, &target);
        return Err(e.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_updates_from_the_installer() {
        let setup = "shiori_setup.exe";
        assert_eq!(pick_asset(&[setup, "shiori.exe"]), Some(1));
        assert_eq!(pick_asset(&[setup, "other.exe"]), Some(1));
        assert_eq!(pick_asset(&[setup]), None);
        let named = ["shiori_3.3.0_windows_x64_setup.exe", "shiori_3.3.0_windows_x64.exe"];
        assert_eq!(pick_asset(&named), Some(1));
    }

    #[test]
    fn recognises_what_a_failed_update_left_behind() {
        assert_eq!(base_stem("shiori.new.new"), "shiori");
        assert_eq!(base_stem("shiori"), "shiori");
        assert!(is_leftover("shiori.new.exe", "shiori"));
        assert!(is_leftover("SHIORI.new.new.exe", "shiori"));
        assert!(is_leftover("shiori.old.exe", "shiori"));
        assert!(is_leftover("shiori.new.exe.part", "shiori"));
        assert!(!is_leftover("shiori.exe", "shiori"));
        assert!(!is_leftover("shiori.backup.exe", "shiori"));
        assert!(!is_leftover("other.new.exe", "shiori"));
    }

    #[test]
    fn swaps_the_exe_even_in_a_non_ascii_folder() {
        let dir = std::env::temp_dir().join(format!("shiori-swap-é更新-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("shiori.exe");
        let staged = staging_path(&target);
        fs::write(&target, "old").unwrap();
        fs::write(&staged, "new").unwrap();

        swap_in(&staged, &target).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(fs::read_to_string(retired_path(&target)).unwrap(), "old");
        assert!(!staged.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn swaps_even_when_an_old_copy_is_still_running() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("shiori-swap-busy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("shiori.exe");
        let staged = staging_path(&target);
        let stuck = retired_path(&target);
        fs::write(&target, "old").unwrap();
        fs::write(&staged, "new").unwrap();
        fs::write(&stuck, "older").unwrap();
        let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&stuck).unwrap();

        let retired = swap_in(&staged, &target).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_ne!(retired, stuck);
        assert!(is_leftover(&retired.file_name().unwrap().to_string_lossy(), "shiori"));
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }
}
