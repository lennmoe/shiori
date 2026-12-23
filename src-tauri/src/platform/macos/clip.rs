use std::sync::Arc;

use serde_json::{json, Value};

use crate::state::Shared;
use crate::ui_windows::{self, Toast};

fn not_yet(shared: &Shared) {
    ui_windows::show_toast(
        &shared.app,
        Toast {
            title: "No clip".into(),
            detail: "Clips aren't available on macOS yet".into(),
            image: None,
            ok: false,
            ..Default::default()
        },
        None,
    );
}

pub fn state() -> Value {
    json!({ "recording": false, "replay": false })
}

pub fn toggle(shared: &Arc<Shared>) {
    not_yet(shared);
}

pub fn save_replay(shared: &Arc<Shared>) {
    not_yet(shared);
}

pub fn start_replay_watch(_shared: &Arc<Shared>) {}

pub fn stop_on_exit() {}
