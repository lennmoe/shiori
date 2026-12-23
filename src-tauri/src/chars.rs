use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::platform::clipboard;
use crate::state::Shared;

const POLL: Duration = Duration::from_millis(300);
const SAVE_EVERY: Duration = Duration::from_secs(15);
const LONGEST_LINE: usize = 600;

pub fn count(text: &str) -> i64 {
    text.chars().filter(|c| c.is_alphanumeric()).count() as i64
}

struct Pending {
    key: String,
    count: i64,
}

fn flush(shared: &Shared, pending: &mut Option<Pending>) {
    let Some(Pending { key, count }) = pending.take() else {
        return;
    };
    let (total, today) = shared.config.lock().unwrap().add_chars(&key, count);
    shared.emit("chars-changed", json!({ "key": key, "total": total, "today": today }));
}

pub fn watch(shared: Arc<Shared>) {
    std::thread::spawn(move || {
        let mut seen = 0u32;
        let _ = clipboard::new_text(&mut seen);
        let mut last_line = String::new();
        let mut pending: Option<Pending> = None;
        let mut saved = Instant::now();
        loop {
            std::thread::sleep(POLL);
            let text = clipboard::new_text(&mut seen);
            let on = shared.config.lock().unwrap().bool("chars_enabled");
            if let (true, Some(text)) = (on, text) {
                let snap = shared.snapshot();
                let line = text.trim();
                if snap.detected
                    && !snap.paused
                    && !snap.idle
                    && !snap.key.is_empty()
                    && line != last_line
                    && line.chars().count() <= LONGEST_LINE
                {
                    let added = count(line);
                    last_line = line.to_string();
                    if added > 0 {
                        if pending.as_ref().is_some_and(|p| p.key != snap.key) {
                            flush(&shared, &mut pending);
                        }
                        pending.get_or_insert(Pending { key: snap.key.clone(), count: 0 }).count += added;
                    }
                }
            }
            if pending.is_some() && saved.elapsed() >= SAVE_EVERY {
                flush(&shared, &mut pending);
                saved = Instant::now();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::count;

    #[test]
    fn counts_letters_and_kanji_but_not_spaces_or_punctuation() {
        assert_eq!(count("「おはよう、世界！」"), 6);
        assert_eq!(count("Hello there."), 10);
        assert_eq!(count("  \n…"), 0);
    }
}
