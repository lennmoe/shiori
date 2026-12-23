use std::time::Duration;

use image::RgbImage;
use windows::core::w;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
    OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

const CF_DIB: u32 = 8;
const CF_UNICODETEXT: u32 = 13;
const LONGEST_TEXT: usize = 4096;

pub fn new_text(seen: &mut u32) -> Option<String> {
    let number = unsafe { GetClipboardSequenceNumber() };
    if number == *seen {
        return None;
    }
    if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) }.is_err() {
        *seen = number;
        return None;
    }
    if unsafe { OpenClipboard(None) }.is_err() {
        return None;
    }
    *seen = number;
    let text = unsafe { read_text() };
    unsafe {
        let _ = CloseClipboard();
    }
    text
}

unsafe fn read_text() -> Option<String> {
    let handle = GetClipboardData(CF_UNICODETEXT).ok()?;
    let global = HGLOBAL(handle.0);
    let ptr = GlobalLock(global) as *const u16;
    if ptr.is_null() {
        return None;
    }
    let mut len = 0;
    while len < LONGEST_TEXT && *ptr.add(len) != 0 {
        len += 1;
    }
    let text = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
    let _ = GlobalUnlock(global);
    Some(text)
}

pub fn copy_png(png: &[u8]) -> Result<(), String> {
    let img = image::load_from_memory(png)
        .map_err(|e| e.to_string())?
        .to_rgb8();
    copy_rgb(&img, png)
}

pub fn copy_rgb(img: &RgbImage, png: &[u8]) -> Result<(), String> {
    let dib = dib_from(img);

    open_clipboard()?;
    let result = unsafe { fill_clipboard(&dib, png) };
    unsafe {
        let _ = CloseClipboard();
    }
    result
}

fn open_clipboard() -> Result<(), String> {
    for _ in 0..10 {
        if unsafe { OpenClipboard(None) }.is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err("the clipboard is busy".into())
}

unsafe fn fill_clipboard(dib: &[u8], png: &[u8]) -> Result<(), String> {
    EmptyClipboard().map_err(|e| e.to_string())?;

    let png_format = RegisterClipboardFormatW(w!("PNG"));
    for (format, data) in [(CF_DIB, dib), (png_format, png)] {
        let handle = global_copy(data)?;
        if SetClipboardData(format, Some(HANDLE(handle.0))).is_err() {
            let _ = GlobalFree(Some(handle));
            return Err("Windows refused the clipboard data".into());
        }
    }
    Ok(())
}

unsafe fn global_copy(data: &[u8]) -> Result<HGLOBAL, String> {
    let handle = GlobalAlloc(GMEM_MOVEABLE, data.len()).map_err(|_| "out of memory".to_string())?;
    let ptr = GlobalLock(handle);
    if ptr.is_null() {
        let _ = GlobalFree(Some(handle));
        return Err("out of memory".into());
    }
    std::ptr::copy_nonoverlapping(data.as_ptr(), ptr as *mut u8, data.len());
    let _ = GlobalUnlock(handle);
    Ok(handle)
}

fn dib_from(img: &RgbImage) -> Vec<u8> {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let stride = (w * 3 + 3) & !3;

    let mut out = Vec::with_capacity(40 + stride * h);
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(w as i32).to_le_bytes());
    out.extend_from_slice(&(h as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&24u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&((stride * h) as u32).to_le_bytes());
    out.extend_from_slice(&[0u8; 16]);

    for y in (0..h).rev() {
        let row_start = out.len();
        for x in 0..w {
            let [r, g, b] = img.get_pixel(x as u32, y as u32).0;
            out.extend_from_slice(&[b, g, r]);
        }
        out.resize(row_start + stride, 0);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dib_rows_are_padded_bgr_from_the_bottom_up() {
        let mut img = RgbImage::new(3, 2);
        img.put_pixel(0, 0, image::Rgb([1, 2, 3]));
        img.put_pixel(0, 1, image::Rgb([4, 5, 6]));

        let dib = dib_from(&img);
        let stride = 12;
        assert_eq!(dib.len(), 40 + stride * 2);
        assert_eq!(&dib[0..4], &40u32.to_le_bytes());
        assert_eq!(&dib[4..8], &3i32.to_le_bytes());
        assert_eq!(&dib[8..12], &2i32.to_le_bytes());
        assert_eq!(&dib[14..16], &24u16.to_le_bytes());
        assert_eq!(&dib[20..24], &((stride * 2) as u32).to_le_bytes());

        assert_eq!(&dib[40..43], &[6, 5, 4]);
        assert_eq!(&dib[40 + stride..43 + stride], &[3, 2, 1]);
        assert_eq!(&dib[49..52], &[0, 0, 0]);
    }
}
