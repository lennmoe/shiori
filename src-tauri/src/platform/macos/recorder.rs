use std::path::PathBuf;

use crate::state::Shared;

pub fn exe(_shared: &Shared) -> Option<PathBuf> {
    None
}

pub fn status(_shared: &Shared) -> serde_json::Value {
    serde_json::json!({})
}

pub fn cancel() {}

pub fn remove(_shared: &Shared) -> Result<(), String> {
    Ok(())
}

pub fn clean_unfinished(_shared: &Shared) {}

pub fn download(_shared: &Shared) -> Result<bool, String> {
    Ok(false)
}
