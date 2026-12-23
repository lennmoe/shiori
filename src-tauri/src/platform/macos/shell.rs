use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

pub struct Shortcut<'a> {
    pub target: &'a Path,
    pub arguments: &'a str,
    pub icon: &'a Path,
    pub description: &'a str,
}

pub fn set_app_id() {}

pub fn host_command(program: impl AsRef<OsStr>) -> Command {
    Command::new(program)
}

pub fn open(target: &str) -> Result<(), String> {
    host_command("open")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn start_program(program: &Path, params: &str, cwd: &Path) -> Result<(), String> {
    host_command(program)
        .args(params.split_whitespace())
        .current_dir(cwd)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn show_in_folder(path: &Path) -> Result<(), String> {
    host_command("open")
        .arg("-R")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn send_to_recycle_bin(path: &Path) -> Result<(), String> {
    let full = path.canonicalize().map_err(|e| e.to_string())?;
    let finder = host_command("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "tell application \"Finder\" to delete POSIX file (item 1 of argv)",
            "-e",
            "end run",
        ])
        .arg(&full)
        .output();
    if matches!(&finder, Ok(out) if out.status.success()) {
        return Ok(());
    }
    let trash = home().join(".Trash");
    let name = full.file_name().ok_or("no file name")?.to_string_lossy().to_string();
    let mut target = trash.join(&name);
    let mut n = 2;
    while target.exists() {
        target = trash.join(format!("{name} {n}"));
        n += 1;
    }
    std::fs::rename(&full, &target).map_err(|e| e.to_string())
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()))
}

pub fn pictures_folder() -> PathBuf {
    home().join("Pictures")
}

pub fn desktop_folder() -> PathBuf {
    home().join("Desktop")
}

pub fn create_shortcut(_dest: &Path, _shortcut: &Shortcut) -> Result<(), String> {
    Err("shortcuts aren't supported on macOS yet".into())
}
