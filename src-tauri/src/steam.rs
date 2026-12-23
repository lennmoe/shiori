use std::path::{Path, PathBuf};
use std::sync::OnceLock;

struct SteamApp {
    id: String,
    name: String,
    install_dir: PathBuf,
}

#[cfg(windows)]
fn steam_path() -> Option<PathBuf> {
    crate::platform::steam_root()
}

#[cfg(not(windows))]
fn steam_path() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var("HOME").ok()?);
    let bottles = std::fs::read_dir(home.join("Library/Application Support/CrossOver/Bottles"))
        .map(|dir| {
            dir.flatten()
                .map(|bottle| bottle.path().join("drive_c/Program Files (x86)/Steam"))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    [
        home.join(".local/share/Steam"),
        home.join(".steam/steam"),
        home.join(".steam/root"),
        home.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"),
    ]
    .into_iter()
    .chain(bottles)
    .find(|p| p.join("steamapps").is_dir())
}

fn vdf_values<'a>(text: &'a str, key: &str) -> Vec<&'a str> {
    let needle = format!("\"{}\"", key.to_lowercase());
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            if !line.to_lowercase().starts_with(&needle) {
                return None;
            }
            let rest = line[needle.len()..].trim();
            rest.strip_prefix('"')?.strip_suffix('"')
        })
        .collect()
}

fn installed_apps() -> &'static Vec<SteamApp> {
    static APPS: OnceLock<Vec<SteamApp>> = OnceLock::new();
    APPS.get_or_init(|| {
        let Some(base) = steam_path() else {
            return vec![];
        };
        let mut libs = vec![base.clone()];
        if let Ok(text) = std::fs::read_to_string(base.join("steamapps").join("libraryfolders.vdf"))
        {
            libs.extend(
                vdf_values(&text, "path")
                    .into_iter()
                    .map(|p| PathBuf::from(p.replace("\\\\", "\\")))
                    .filter(|p| p.is_dir()),
            );
        }
        let mut apps = vec![];
        for lib in libs {
            let dir = lib.join("steamapps");
            for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !(name.starts_with("appmanifest_") && name.ends_with(".acf")) {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(entry.path()) else {
                    continue;
                };
                let (Some(id), Some(app_name), Some(install)) = (
                    vdf_values(&text, "appid").first().copied(),
                    vdf_values(&text, "name").first().copied(),
                    vdf_values(&text, "installdir").first().copied(),
                ) else {
                    continue;
                };
                apps.push(SteamApp {
                    id: id.to_string(),
                    name: app_name.to_string(),
                    install_dir: dir.join("common").join(install),
                });
            }
        }
        apps
    })
}

#[cfg(windows)]
const SEP: char = '\\';
#[cfg(not(windows))]
const SEP: char = '/';

fn app_for_exe(exe_path: &str) -> Option<&'static SteamApp> {
    if exe_path.is_empty() {
        return None;
    }
    let exe = Path::new(exe_path).to_string_lossy().to_lowercase();
    installed_apps().iter().find(|app| {
        let dir = app.install_dir.to_string_lossy().to_lowercase();
        exe.starts_with(&format!("{}{}", dir.trim_end_matches(SEP), SEP))
    })
}

pub fn name_for_exe(exe_path: &str) -> Option<String> {
    app_for_exe(exe_path).map(|app| app.name.clone())
}

pub fn launch_id_for_exe(exe_path: &str) -> Option<String> {
    app_for_exe(exe_path).map(|app| app.id.clone())
}
