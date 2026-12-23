use std::sync::Arc;

use tauri::Manager;

use crate::engines::is_helper_exe;
use crate::state::Shared;

const GENERIC_NAMES: &[&str] = &[
    "game", "data", "bin", "bin32", "bin64", "binaries", "win32", "win64", "x86", "x64",
    "release", "debug", "app", "application", "main", "start", "run", "play", "launch",
    "exe", "program", "system", "client", "engine",

    "nw", "krkr", "krkrz", "kirikiri", "bgi", "cs2", "ons", "onscripter", "reallive",
    "siglusengine", "renpy",
];

const BOUNDARY_FOLDERS: &[&str] = &[
    "drive_c", "program files", "program files (x86)", "windows", "users", "steamapps",
    "common", "games", "home", "usr", "opt", "mnt", "media", "pfx", "dosdevices", "compatdata",
];

fn is_generic(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    lower.is_empty()
        || (lower.is_ascii() && lower.len() < 3)
        || GENERIC_NAMES.contains(&lower.as_str())
        || is_helper_exe(&format!("{lower}.exe"))
}

fn is_boundary(folder: &str) -> bool {
    folder.ends_with(':') || BOUNDARY_FOLDERS.contains(&folder.to_lowercase().as_str())
}

pub fn guess_title(exe_path: &str) -> String {
    let mut parts = exe_path.rsplit('/').filter(|part| !part.is_empty());
    let file_name = parts.next().unwrap_or("");
    let exe_name = match file_name.len().checked_sub(4).and_then(|at| file_name.get(at..)) {
        Some(ext) if ext.eq_ignore_ascii_case(".exe") => &file_name[..file_name.len() - 4],
        _ => file_name,
    };
    if !is_generic(exe_name) {
        return exe_name.to_string();
    }
    for folder in parts.take(5) {
        if is_boundary(folder) {
            break;
        }
        if !is_generic(folder) {
            return folder.to_string();
        }
    }
    exe_name.to_string()
}

pub fn run_action(app: &tauri::AppHandle, name: &str) {
    let shared: Arc<Shared> = Arc::clone(&app.state::<Arc<Shared>>());
    match name {
        "walkthrough" => crate::ui_windows::toggle_walkthrough(&shared),
        "replay" => {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || crate::clip::save_replay(&shared));
        }
        "clip" => {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || crate::clip::toggle(&shared));
        }
        "mascot" => {
            let key = shared.config.lock().unwrap().str("mascot_click_hotkey");
            crate::mascot::toggle_view_only(&shared.app, &key);
        }
        "screenshot" => {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || crate::screenshots::take(&shared));
        }
        other => eprintln!("unknown action: {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::guess_title;

    #[test]
    fn guesses_a_title_from_the_exe_then_the_folders() {
        let cases = [
            ("/home/user/Games/Tsukihime/Game/tsukihime.exe", "tsukihime"),
            ("/home/user/Games/Tsukihime/Game/Game.exe", "Tsukihime"),
            ("/home/user/Games/Foo/bin/start.exe", "Foo"),
            ("/home/user/Games/Foo/bin64/Launcher.exe", "Foo"),
            ("/home/user/Games/Foo/nw.exe", "Foo"),
            ("/home/user/Games/Foo/Game/Release/GAME.EXE", "Foo"),
            ("/home/user/.wine/drive_c/Games/Foo/game.exe", "Foo"),
            ("C:/Games/Tsukihime/Game/Game.exe", "Tsukihime"),
            ("/home/user/Games/素晴らしき日々/start.exe", "素晴らしき日々"),
            ("/games/Foo/nine_kokoiro.exe", "nine_kokoiro"),
        ];
        for (path, want) in cases {
            assert_eq!(guess_title(path), want, "path: {path}");
        }
    }

    #[test]
    fn stops_at_folders_that_only_hold_games() {
        assert_eq!(guess_title("/home/user/Games/game.exe"), "game");
        assert_eq!(guess_title("/home/user/.wine/drive_c/Game.exe"), "Game");
        assert_eq!(guess_title("/Deep/bin/bin/bin/bin/bin/Game.exe"), "Game");
        assert_eq!(guess_title(""), "");
    }
}
