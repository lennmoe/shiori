pub mod autostart;
pub mod capture;
pub mod clip;
pub mod clipboard;
pub mod desktop;
pub mod hotkey;
pub mod recorder;
pub mod self_update;
pub mod shell;

#[path = "../linux/native_crash.rs"]
pub mod native_crash;
#[path = "../linux/sound.rs"]
pub mod sound;

use std::process::Command;

pub fn no_console(cmd: &mut Command) -> &mut Command {
    cmd
}

pub fn system_locale() -> String {
    let apple = Command::new("defaults")
        .args(["read", "-g", "AppleLocale"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|text| !text.is_empty());
    apple
        .or_else(|| {
            ["LC_ALL", "LC_MESSAGES", "LANG"]
                .iter()
                .find_map(|key| std::env::var(key).ok().filter(|v| !v.is_empty()))
        })
        .unwrap_or_default()
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .replace('_', "-")
        .to_lowercase()
}

pub fn with_browser_args<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
    _args: &str,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    builder
}

pub fn window_handle<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) -> Option<isize> {
    None
}
