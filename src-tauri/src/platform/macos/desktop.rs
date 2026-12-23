use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::super::unix::guess_title;
use crate::engines::is_helper_exe;

#[derive(Debug, Clone, serde::Serialize)]
pub struct WindowInfo {
    pub hwnd: isize,
    pub title: String,
    pub pid: u32,
    pub exe_path: String,
    pub class_name: String,
    pub area: i64,
}

impl WindowInfo {
    pub fn exe(&self) -> &str {
        self.exe_path.rsplit(['/', '\\']).next().unwrap_or("")
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunningGame {
    pub pid: u32,
    pub title: String,
    pub exe_path: String,
}

const STEAM_CLIENT: &[&str] = &[
    "steam.exe",
    "steamwebhelper.exe",
    "steamservice.exe",
    "steamerrorreporter.exe",
    "gameoverlayui.exe",
];

fn is_drive_at(bytes: &[u8], at: usize) -> bool {
    at + 2 < bytes.len()
        && bytes[at].is_ascii_alphabetic()
        && bytes[at + 1] == b':'
        && matches!(bytes[at + 2], b'\\' | b'/')
        && (at == 0 || matches!(bytes[at - 1], b' ' | b'"' | b'\''))
}

fn exe_in(command: &str) -> Option<&str> {
    let bytes = command.as_bytes();
    let lower = command.to_ascii_lowercase();
    let end = lower.match_indices(".exe").map(|(at, _)| at + 4).find(|&end| {
        end == bytes.len() || matches!(bytes[end], b' ' | b'"' | b'\'')
    })?;
    let start = match (0..end).rev().find(|&at| is_drive_at(bytes, at)) {
        Some(at) => at,
        None => match command[..end].rfind(" /") {
            Some(at) => at + 1,
            None if command.starts_with('/') => 0,
            None => return None,
        },
    };
    Some(&command[start..end])
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

fn wine_prefixes() -> Vec<PathBuf> {
    let home = home();
    let mut prefixes: Vec<PathBuf> = fs::read_dir(home.join("Library/Application Support/CrossOver/Bottles"))
        .map(|dir| dir.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default();
    prefixes.push(home.join(".wine"));
    prefixes
}

fn unix_path(exe: &str) -> String {
    let path = exe.replace('\\', "/");
    let bytes = path.as_bytes();
    if !is_drive_at(bytes, 0) {
        return path;
    }
    let drive = bytes[0].to_ascii_lowercase() as char;
    let rest = &path[2..];
    if drive == 'z' {
        return rest.to_string();
    }
    for prefix in wine_prefixes() {
        let root = if drive == 'c' {
            prefix.join("drive_c")
        } else {
            match fs::canonicalize(prefix.join(format!("dosdevices/{drive}:"))) {
                Ok(root) => root,
                Err(_) => continue,
            }
        };
        let full = format!("{}{rest}", root.display());
        if Path::new(&full).exists() {
            return full;
        }
    }
    path
}

fn game_from(pid: u32, command: &str) -> Option<RunningGame> {
    let exe = exe_in(command)?;
    let lower = exe.to_lowercase().replace('\\', "/");
    if lower.starts_with("c:/windows/") || lower.contains("/drive_c/windows/") {
        return None;
    }
    if ["crashhandler", "crashpad", "unitycrash", "/codeweavers/"].iter().any(|word| lower.contains(word)) {
        return None;
    }
    let name = lower.rsplit('/').next().unwrap_or("");
    if is_helper_exe(name) || STEAM_CLIENT.contains(&name) {
        return None;
    }
    let path = unix_path(exe);
    Some(RunningGame { pid, title: guess_title(&path), exe_path: path })
}

fn games_in(listing: &str) -> Vec<RunningGame> {
    let mut games: Vec<RunningGame> = Vec::new();
    for line in listing.lines() {
        let Some((pid, command)) = line.trim_start().split_once(' ') else { continue };
        let Ok(pid) = pid.parse::<u32>() else { continue };
        let Some(game) = game_from(pid, command.trim()) else { continue };
        match games.iter_mut().find(|known| known.exe_path == game.exe_path) {
            Some(known) if known.pid < game.pid => *known = game,
            Some(_) => {}
            None => games.push(game),
        }
    }
    games
}

fn scan() -> Vec<RunningGame> {
    let Ok(out) = Command::new("ps").args(["-axww", "-o", "pid=,command="]).output() else {
        return Vec::new();
    };
    games_in(&String::from_utf8_lossy(&out.stdout))
}

static CACHE: Mutex<Option<(Instant, Vec<RunningGame>)>> = Mutex::new(None);

pub fn running_games() -> Vec<RunningGame> {
    let mut cache = CACHE.lock().unwrap();
    if let Some((at, games)) = cache.as_ref() {
        if at.elapsed() < Duration::from_millis(800) {
            return games.clone();
        }
    }
    let games = scan();
    *cache = Some((Instant::now(), games.clone()));
    games
}

fn game_for(h: isize) -> Option<RunningGame> {
    running_games().into_iter().find(|g| g.pid as isize == h)
}

pub fn window_title(h: isize) -> String {
    game_for(h).map(|g| g.title).unwrap_or_default()
}

pub fn window_pid(h: isize) -> u32 {
    h as u32
}

pub fn is_window_visible(h: isize) -> bool {
    h > 0 && game_for(h).is_some()
}

pub fn foreground_window() -> isize {
    running_games().first().map(|g| g.pid as isize).unwrap_or(0)
}

pub fn window_exe(h: isize) -> String {
    game_for(h).map(|g| g.exe_path).unwrap_or_default()
}

pub fn is_fullscreen(_h: isize) -> bool {
    false
}

pub fn content_window(h: isize) -> isize {
    h
}

pub fn list_top_level_windows() -> Vec<WindowInfo> {
    running_games()
        .into_iter()
        .map(|g| WindowInfo {
            hwnd: g.pid as isize,
            title: g.title,
            pid: g.pid,
            exe_path: g.exe_path,
            class_name: String::new(),
            area: 0,
        })
        .collect()
}

pub fn make_no_activate(_h: isize) {}

pub fn ensure_topmost(_h: isize) -> bool {
    false
}

pub fn lift(_h: isize, _topmost: bool) {}

pub fn stack_above(_h: isize, _under: isize) {}

pub fn under_desktop(_h: isize) -> bool {
    false
}

pub fn hide_from_taskbar(_h: isize) {}

pub fn screen_colors(_points: &[(i32, i32)]) -> Option<Vec<[u8; 3]>> {
    None
}

pub fn cursor_pos() -> Option<(i32, i32)> {
    None
}

pub fn work_area() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}

pub fn work_area_at(_x: i32, _y: i32) -> (i32, i32, i32, i32) {
    work_area()
}

pub fn virtual_screen() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}

#[cfg(test)]
mod tests {
    use super::{exe_in, games_in};

    #[test]
    fn finds_the_windows_exe_in_a_command() {
        let cases = [
            ("C:\\Program Files\\My Game\\game.exe", Some("C:\\Program Files\\My Game\\game.exe")),
            ("wine64-preloader C:\\Games\\Foo\\Foo.EXE -fullscreen", Some("C:\\Games\\Foo\\Foo.EXE")),
            ("/Applications/CrossOver.app/wine \"C:/Games/Foo/foo.exe\"", Some("C:/Games/Foo/foo.exe")),
            ("wine /Users/me/Games/Foo/foo.exe", Some("/Users/me/Games/Foo/foo.exe")),
            ("/Users/me/Games/foo.exe", Some("/Users/me/Games/foo.exe")),
            ("C:\\Games\\Foo\\foo.exe.config", None),
            ("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder", None),
        ];
        for (command, want) in cases {
            assert_eq!(exe_in(command), want, "command: {command}");
        }
    }

    #[test]
    fn keeps_one_game_per_exe_and_skips_system_processes() {
        let listing = "\
  101 /Applications/CrossOver.app/bin/wine --bottle VN C:\\Games\\Foo\\foo.exe
  205 C:\\Games\\Foo\\foo.exe
  206 C:\\windows\\system32\\services.exe
  207 C:\\Program Files (x86)\\Steam\\steamwebhelper.exe
  208 C:\\Games\\Foo\\launcher.exe
  300 /usr/sbin/cfprefsd agent
";
        let games = games_in(listing);
        assert_eq!(games.len(), 1);
        assert_eq!(games[0].pid, 205);
        assert_eq!(games[0].title, "foo");
    }
}
