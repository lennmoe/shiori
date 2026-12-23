use std::path::PathBuf;
use std::sync::Arc;

use serde_json::Value;
use tauri::AppHandle;

use super::app::{allow_screenshot_folder, quit_app};
use super::{blocking, SharedState};
use crate::state::Cmd;
use crate::platform::self_update;
use crate::updater::{self, Notes, Release};
use crate::{backup, mascot};

#[tauri::command(async)]
pub fn backup_default_name() -> String {
    backup::default_name()
}

#[tauri::command]
pub async fn export_data(
    shared: SharedState<'_>,
    path: String,
    shots: Option<bool>,
    mascots: Option<bool>,
) -> Result<usize, String> {
    let shared = Arc::clone(&shared);
    let (shots, mascots) = (shots.unwrap_or(false), mascots.unwrap_or(false));
    blocking(move || {
        if !shots && !mascots {
            return backup::export(&shared.config.lock().unwrap(), &PathBuf::from(path));
        }
        let (contents, extras) = {
            let mut cfg = shared.config.lock().unwrap();
            let shots = if shots { shot_folders(&mut cfg) } else { Vec::new() };
            let mascots = if mascots { cfg.dir.join("mascots") } else { PathBuf::new() };
            (backup::contents(&cfg, &[])?, backup::Extras { shots, mascots })
        };
        backup::export_everything(contents, &PathBuf::from(path), &extras)
    })
    .await
}

fn shot_folders(cfg: &mut crate::config::Config) -> Vec<(String, PathBuf)> {
    let keys: Vec<String> = cfg.all_games().keys().cloned().collect();
    keys.into_iter()
        .filter_map(|key| {
            let folder = crate::screenshots::folder_for(cfg, &key, false)?;
            folder.is_dir().then_some((key, folder))
        })
        .collect()
}

#[tauri::command]
pub async fn export_sizes(shared: SharedState<'_>) -> Result<Value, String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        let extras = {
            let mut cfg = shared.config.lock().unwrap();
            backup::Extras { shots: shot_folders(&mut cfg), mascots: cfg.dir.join("mascots") }
        };
        let (shots, mascots) = backup::extra_sizes(&extras);
        Ok(serde_json::json!({ "shots": shots, "mascots": mascots }))
    })
    .await
}

#[tauri::command]
pub async fn import_data(
    shared: SharedState<'_>,
    app: AppHandle,
    path: String,
) -> Result<usize, String> {
    let shared = Arc::clone(&shared);
    let count = {
        let shared = Arc::clone(&shared);
        blocking(move || backup::import(&mut shared.config.lock().unwrap(), &PathBuf::from(path)))
            .await?
    };

    shared.send(Cmd::Reload);
    allow_screenshot_folder(&shared);
    mascot::apply_settings(&app);
    let settings: Value = shared.config.lock().unwrap().data().clone().into();
    shared.emit("settings-changed", settings);
    shared.emit("library-changed", serde_json::json!({}));
    Ok(count)
}

#[tauri::command]
pub async fn list_backups(shared: SharedState<'_>) -> Result<Vec<backup::LocalBackup>, String> {
    let shared = Arc::clone(&shared);
    blocking(move || Ok(backup::list(&shared.config.lock().unwrap()))).await
}

#[tauri::command]
pub async fn backup_now(shared: SharedState<'_>) -> Result<(), String> {
    let shared = Arc::clone(&shared);
    blocking(move || backup::save_local(&shared.config.lock().unwrap(), "manual").map(|_| ())).await
}

#[tauri::command]
pub async fn delete_backup(shared: SharedState<'_>, name: String) -> Result<(), String> {
    let shared = Arc::clone(&shared);
    blocking(move || backup::remove_local(&shared.config.lock().unwrap(), &name)).await
}

#[tauri::command(async)]
pub fn data_folder(shared: SharedState) -> String {
    shared.config.lock().unwrap().dir.to_string_lossy().to_string()
}

#[tauri::command(async)]
pub fn backup_folder(shared: SharedState) -> String {
    backup::backup_dir(&shared.config.lock().unwrap())
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
pub async fn check_update() -> Result<Option<Release>, String> {
    blocking(self_update::find_update).await
}

#[tauri::command]
pub async fn install_update(
    shared: SharedState<'_>,
    app: AppHandle,
    release: Release,
) -> Result<(), String> {
    let path = blocking(move || {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        self_update::download(&release, &self_update::staging_path(&exe))
    })
    .await?;

    self_update::install(&path)?;
    quit_app(&app, &shared);
    Ok(())
}

#[tauri::command]
pub async fn release_notes() -> Result<Vec<Notes>, String> {
    blocking(updater::release_notes).await
}
