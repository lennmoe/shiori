use std::path::{Path, PathBuf};

use crate::updater::Release;

pub fn find_update() -> Result<Option<Release>, String> {
    Ok(None)
}

pub fn download(_release: &Release, _dest: &Path) -> Result<PathBuf, String> {
    Err("automatic updates aren't supported on macOS yet".into())
}

pub fn staging_path(target: &Path) -> PathBuf {
    target.with_extension("new")
}

pub fn install(_new_exe: &Path) -> Result<(), String> {
    Err("automatic updates aren't supported on macOS yet".into())
}

pub fn sync_installed_version() {}

pub fn clean_leftovers() {}

pub fn wait_for_previous() {}

pub fn heal_name() -> bool {
    false
}
