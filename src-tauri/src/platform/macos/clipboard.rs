use std::process::{Command, Stdio};

pub fn copy_png(png: &[u8]) -> Result<(), String> {
    let file = std::env::temp_dir().join(format!("shiori-copy-{}.png", std::process::id()));
    std::fs::write(&file, png).map_err(|e| e.to_string())?;
    let status = Command::new("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)",
            "-e",
            "end run",
        ])
        .arg(&file)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = std::fs::remove_file(&file);
    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(_) => Err("osascript couldn't copy the image".into()),
        Err(e) => Err(format!("osascript: {e}")),
    }
}

pub fn copy_rgb(_img: &image::RgbImage, png: &[u8]) -> Result<(), String> {
    copy_png(png)
}

pub fn new_text(_seen: &mut u32) -> Option<String> {
    None
}
