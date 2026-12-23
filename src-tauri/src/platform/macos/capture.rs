use image::RgbImage;
use std::process::{Command, Stdio};

#[derive(Default, Debug, Clone, Copy)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

pub fn capture_window(_handle: isize) -> Result<RgbImage, String> {
    let file = std::env::temp_dir().join(format!("shiori-shot-{}.png", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let status = Command::new("screencapture")
        .arg("-x")
        .arg(&file)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("screencapture: {e}"))?;
    if !status.success() || !file.exists() {
        return Err("screencapture failed: allow Shiori RPC in System Settings > Privacy & Security > Screen Recording".into());
    }
    let img = image::open(&file).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&file);
    img.map(|i| i.to_rgb8())
}

pub fn client_rect_on_screen(_handle: isize) -> ScreenRect {
    ScreenRect::default()
}
