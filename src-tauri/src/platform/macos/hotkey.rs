use std::sync::Arc;

use crate::state::Shared;

pub use super::super::unix::run_action;

pub fn normalize(text: &str) -> String {
    text.to_string()
}

pub fn portal_triggers() -> Vec<(String, String)> {
    Vec::new()
}

pub fn open_shortcut_settings() {}

pub fn run(_shared: Arc<Shared>) {}
