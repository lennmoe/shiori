use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::{blocking, SharedState};
use crate::config::{Config, Entry, STATUSES};
use crate::engines::{blacklist_set, is_windows_app, normalize_exe};
use crate::launcher::{self, LaunchError};
use crate::screenshots;
use crate::shell;
use crate::state::{Cmd, Shared};
use crate::vndb::VnResult;
use crate::vndb_list;

fn text(entry: &Entry, field: &str) -> String {
    entry
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub fn in_library(cfg: &Config) -> impl Fn(&str, &Entry) -> bool {
    let user: Vec<String> = cfg
        .get("blacklist_exe")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let blacklist = blacklist_set(user.iter().map(String::as_str));
    move |key: &str, entry: &Entry| {
        let path = text(entry, "path");
        let exe = if path.is_empty() {
            key.split('@').next().unwrap_or("").to_string()
        } else {
            path
        };
        !blacklist.contains(&normalize_exe(&exe)) && !is_windows_app(&exe)
    }
}

pub fn visible_games(cfg: &Config) -> Vec<(String, Entry)> {
    let shown = in_library(cfg);
    cfg.all_games()
        .iter()
        .filter(|(key, entry)| shown(key, entry))
        .map(|(key, entry)| (key.clone(), entry.clone()))
        .collect()
}

fn cover_of(cfg: &Config, entry: &Entry) -> Option<String> {
    cfg.cached_cover(entry)
        .map(|p| p.to_string_lossy().to_string())
}

fn has_year(date: &str) -> bool {
    date.as_bytes().get(..4).is_some_and(|year| year.iter().all(u8::is_ascii_digit))
}

fn release_date_pending(entry: &Entry) -> bool {
    !text(entry, "vndb_release_id").is_empty()
        && !entry.get("vndb_release_released").is_some_and(Value::is_string)
}

fn library_release_date(entry: &Entry, vn_id: &str) -> String {
    let release_date = text(entry, "vndb_release_released");
    if !text(entry, "vndb_release_id").is_empty() && has_year(&release_date) {
        release_date
    } else if !vn_id.is_empty() && text(entry, "released_vn") == vn_id {
        text(entry, "released")
    } else {
        String::new()
    }
}

fn vn_date_pending(entry: &Entry, vn_id: &str) -> bool {
    !vn_id.is_empty()
        && (release_date_pending(entry)
            || text(entry, "vndb_release_id").is_empty()
            || !has_year(&text(entry, "vndb_release_released")))
        && text(entry, "released_vn") != vn_id
}

fn selected_release_date_update(entry: &Entry, release_id: &str, date: Option<&str>) -> Option<Entry> {
    (text(entry, "vndb_release_id") == release_id && release_date_pending(entry))
        .then(|| Map::from_iter([("vndb_release_released".into(), json!(date.unwrap_or("")))]))
}

#[tauri::command(async)]
pub fn get_library(shared: SharedState) -> Vec<Value> {
    let cfg = shared.config.lock().unwrap();

    visible_games(&cfg)
        .into_iter()
        .map(|(key, entry)| {
            let vn_id = [text(&entry, "vndb_id"), text(&entry, "matched_vndb_id")]
                .into_iter()
                .find(|id| !id.is_empty())
                .unwrap_or_default();

            json!({
                "key": key,
                "name": screenshots::display_name(&key, &entry, cfg.titles()),
                "other_names": screenshots::other_names(&key, &entry, cfg.titles()),
                "status": text(&entry, "status"),
                "playtime": entry.get("playtime_seconds").and_then(Value::as_i64).unwrap_or(0),
                "daily": entry.get("daily").cloned().unwrap_or(json!({})),
                "last_played": entry.get("last_played").and_then(Value::as_i64).unwrap_or(0),
                "finished_at": entry.get("finished_at").and_then(Value::as_i64).unwrap_or(0),
                "started_at": entry.get("started_at").and_then(Value::as_i64).unwrap_or(0),
                "nsfw": entry.get("cover_nsfw").and_then(Value::as_bool).unwrap_or(false),
                "has_path": !launcher::launch_exe(&entry).is_empty(),
                "installed": std::path::Path::new(&launcher::launch_exe(&entry)).is_file(),
                "by_hand": entry.get("added_by_hand").and_then(Value::as_bool).unwrap_or(false),
                "archived": entry.get("archived").and_then(Value::as_bool).unwrap_or(false),
                "from_vndb": entry.get("vndb_list_only").and_then(Value::as_bool).unwrap_or(false)
                    && launcher::launch_exe(&entry).is_empty(),
                "released": library_release_date(&entry, &vn_id),
                "release_date_pending": release_date_pending(&entry) || vn_date_pending(&entry, &vn_id),
                "vndb_id": vn_id,
                "cover": cover_of(&cfg, &entry),
                "collections": screenshots::collections_of(&entry),
            })
        })
        .collect()
}

fn original_title_update(entry: &Entry, vn_id: &str, title: &str, original: &str) -> Option<Entry> {
    if crate::config::vn_id(entry) != vn_id || !crate::config::original_title_pending(entry) {
        return None;
    }
    let shows_vn = !text(entry, "vndb_id").is_empty() || text(entry, "name") == title;
    Some(Map::from_iter([
        ("original_title".into(), json!(if shows_vn { original.trim() } else { "" })),
        ("original_title_vn".into(), json!(vn_id)),
    ]))
}

#[tauri::command]
pub async fn fill_original_titles(shared: SharedState<'_>, offline: bool) -> Result<usize, String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        let pending: Vec<(String, String)> = {
            let cfg = shared.config.lock().unwrap();
            if !cfg.titles().original {
                return Ok(0);
            }
            cfg.all_games()
                .iter()
                .filter(|(_, entry)| crate::config::original_title_pending(entry))
                .map(|(key, entry)| (key.clone(), crate::config::vn_id(entry).to_string()))
                .collect()
        };
        let mut found = std::collections::HashMap::new();
        let mut missing = Vec::new();
        for (_, id) in &pending {
            if found.contains_key(id) || missing.contains(id) {
                continue;
            }
            match shared.vndb.cached_titles(id) {
                Some(titles) => {
                    found.insert(id.clone(), titles);
                }
                None => missing.push(id.clone()),
            }
        }
        let mut failed = None;
        if !missing.is_empty() && !offline {
            match shared.vndb.titles(&missing) {
                Ok(mut titles) => {
                    for id in missing {
                        let known = titles.remove(&id).unwrap_or_default();
                        found.insert(id, known);
                    }
                }
                Err(error) => failed = Some(error),
            }
        }
        let mut updated = 0;
        {
            let mut cfg = shared.config.lock().unwrap();
            for (key, id) in &pending {
                let Some((title, original)) = found.get(id) else { continue };
                let Some(fields) = cfg.all_games().get(key).and_then(|entry| original_title_update(entry, id, title, original)) else {
                    continue;
                };
                cfg.set_game(key, fields);
                updated += 1;
            }
        }
        if updated > 0 {
            shared.send(Cmd::Reload);
            shared.emit("library-changed", json!({}));
        }
        match failed {
            Some(error) => Err(error),
            None => Ok(updated),
        }
    })
    .await
}

#[tauri::command]
pub async fn fill_release_dates(shared: SharedState<'_>) -> Result<usize, String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        let (missing_vns, missing_releases): (Vec<_>, Vec<_>) = {
            let cfg = shared.config.lock().unwrap();
            let mut vns = Vec::new();
            let mut releases = Vec::new();
            for (key, entry) in visible_games(&cfg) {
                let vn_id = [text(&entry, "vndb_id"), text(&entry, "matched_vndb_id")]
                    .into_iter()
                    .find(|id| !id.is_empty())
                    .unwrap_or_default();
                if vn_date_pending(&entry, &vn_id) {
                    vns.push((key.clone(), vn_id));
                }
                if release_date_pending(&entry) {
                    releases.push((key, text(&entry, "vndb_release_id")));
                }
            }
            (vns, releases)
        };
        if missing_vns.is_empty() && missing_releases.is_empty() {
            return Ok(0);
        }
        let mut ids: Vec<String> = missing_vns.iter().map(|(_, id)| id.clone()).collect();
        ids.sort();
        ids.dedup();
        let mut release_ids: Vec<String> = missing_releases.iter().map(|(_, id)| id.clone()).collect();
        release_ids.sort();
        release_ids.dedup();
        let dates = if ids.is_empty() { Ok(Default::default()) } else { shared.vndb.release_dates(&ids) };
        let release_dates =
            if release_ids.is_empty() { Ok(Default::default()) } else { shared.vndb.selected_release_dates(&release_ids) };
        let failed = dates.as_ref().err().or(release_dates.as_ref().err()).cloned();
        let dates = dates.ok();
        let release_dates = release_dates.ok();
        let mut updated = 0;
        {
            let mut cfg = shared.config.lock().unwrap();
            for (key, vn_id) in missing_vns.iter().filter(|_| dates.is_some()) {
                let dates = dates.as_ref().unwrap();
                let Some(entry) = cfg.all_games().get(key) else { continue };
                let current_vn = [text(entry, "vndb_id"), text(entry, "matched_vndb_id")]
                    .into_iter()
                    .find(|id| !id.is_empty())
                    .unwrap_or_default();
                if current_vn != *vn_id || !vn_date_pending(entry, vn_id) {
                    continue;
                }
                let date = dates.get(vn_id).cloned().unwrap_or_default();
                cfg.set_game(
                    key,
                    Map::from_iter([
                        ("released".into(), json!(date)),
                        ("released_vn".into(), json!(vn_id)),
                    ]),
                );
                updated += 1;
            }
            for (key, release_id) in missing_releases.iter().filter(|_| release_dates.is_some()) {
                let release_dates = release_dates.as_ref().unwrap();
                let Some(entry) = cfg.all_games().get(key) else { continue };
                let date = release_dates.get(release_id).map(String::as_str);
                if let Some(fields) = selected_release_date_update(entry, release_id, date) {
                    cfg.set_game(key, fields);
                    updated += 1;
                }
            }
        }
        shared.send(Cmd::Reload);
        shared.emit("library-changed", json!({}));
        match failed {
            Some(error) => Err(error),
            None => Ok(updated),
        }
    })
    .await
}

#[tauri::command(async)]
pub fn get_game(shared: SharedState, key: String) -> Value {
    let mut cfg = shared.config.lock().unwrap();
    let entry = cfg.game(&key);

    let folder = screenshots::folder_for(&mut cfg, &key, false);
    let shots = screenshots::list_shots(folder.as_deref());
    let launcher_name = text(&entry, "launcher");
    let tool = launcher::tool_path(&cfg, &launcher_name);
    let duplicates: Vec<Value> = cfg
        .duplicates_of(&key)
        .into_iter()
        .map(|other| {
            let other_entry = cfg.game(&other);
            json!({
                "key": other,
                "name": screenshots::display_name(&other, &other_entry, cfg.titles()),
                "playtime": other_entry.get("playtime_seconds").and_then(Value::as_i64).unwrap_or(0),
                "vndb_id": text(&other_entry, "vndb_id"),
                "vndb_release_id": text(&other_entry, "vndb_release_id"),
            })
        })
        .collect();

    json!({
        "key": key,
        "name": screenshots::display_name(&key, &entry, cfg.titles()),
        "entry": entry,
        "cover": cover_of(&cfg, &entry),
        "shots": shots.iter().take(60).map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
        "shot_count": shots.len(),
        "shots_folder": folder.as_ref().map(|p| p.to_string_lossy().to_string()),
        "tool": tool.map(|p| p.to_string_lossy().to_string()),
        "has_token": !cfg.str("vndb_token").trim().is_empty(),
        "vndb_sync": cfg.bool("vndb_sync"),
        "hotkey": cfg.str("screenshot_hotkey"),
        "duplicates": duplicates,
    })
}

fn changed(shared: &Shared, key: &str) {
    shared.send(Cmd::Reload);
    shared.emit("library-changed", json!({ "key": key }));
}

#[tauri::command(async)]
pub fn update_game(
    shared: SharedState,
    key: String,
    fields: Map<String, Value>,
) -> Result<(), String> {
    const EDITABLE: [&str; 9] = [
        "status",
        "archived",
        "privacy",
        "site",
        "title",
        "launcher",
        "section",
        "section_mode",
        "title_ignore",
    ];

    for (field, value) in &fields {
        if !EDITABLE.contains(&field.as_str()) {
            return Err(format!("{field} can't be edited"));
        }
        if field == "status" && !(value == "" || STATUSES.iter().any(|s| value == *s)) {
            return Err(format!("unknown status {value}"));
        }
        if field == "archived" && !value.is_boolean() {
            return Err("archived must be true or false".into());
        }
        if field == "site" && !(value == "shown" || value == "hidden") {
            return Err(format!("unknown site setting {value}"));
        }
        if field == "section_mode" && !["", "auto", "custom", "hidden"].iter().any(|m| value == *m) {
            return Err(format!("unknown section mode {value}"));
        }
        if field == "title_ignore" {
            let words = value.as_array().ok_or("title_ignore must be a list")?;
            if words.len() > 20 || words.iter().any(|w| w.as_str().is_none_or(|w| w.chars().count() > 80)) {
                return Err("too many or too long ignored words".into());
            }
        }
    }

    let status = fields
        .get("status")
        .and_then(Value::as_str)
        .map(str::to_string);
    let vn_id = {
        let mut cfg = shared.config.lock().unwrap();
        cfg.set_game(&key, fields);
        text(&cfg.game(&key), "vndb_id")
    };

    if let Some(status) = status {
        if !vn_id.is_empty() {
            vndb_list::sync_status(&shared, &key, &vn_id, &status, false);
        }
    }

    changed(&shared, &key);
    Ok(())
}

fn picked_day(date: &str, what: &str) -> Result<i64, String> {
    let date = date.trim();
    if date.is_empty() {
        return Ok(0);
    }
    let at = vndb_list::finished_at(date);
    if at <= 0 {
        return Err(format!("the {what} date isn't valid"));
    }
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    if date > today.as_str() {
        return Err(format!("the {what} date is in the future"));
    }
    Ok(at)
}

#[tauri::command(async)]
pub fn set_game_dates(
    shared: SharedState,
    key: String,
    started: String,
    finished: String,
) -> Result<(), String> {
    let started_at = picked_day(&started, "start")?;
    let finished_at = picked_day(&finished, "finish")?;
    if started_at > 0 && finished_at > 0 && started_at > finished_at {
        return Err("the start date is after the finish date".into());
    }
    let (vn_id, status) = {
        let mut cfg = shared.config.lock().unwrap();
        if cfg.game(&key).is_empty() {
            return Err("this VN isn't in your library".into());
        }
        cfg.set_game(
            &key,
            Map::from_iter([
                ("started_at".into(), json!(started_at)),
                ("finished_at".into(), json!(finished_at)),
            ]),
        );
        let entry = cfg.game(&key);
        (text(&entry, "vndb_id"), text(&entry, "status"))
    };
    if !vn_id.is_empty() && !status.is_empty() {
        vndb_list::sync_dates(&shared, &key, &vn_id, &status);
    }
    changed(&shared, &key);
    Ok(())
}

#[tauri::command(async)]
pub fn set_playtime(shared: SharedState, key: String, seconds: i64) {
    shared.send(Cmd::SetPlaytime(key.clone(), seconds));
    shared.emit("library-changed", json!({ "key": key }));
}

#[tauri::command]
pub fn set_play_days(shared: SharedState, key: String, days: Map<String, Value>) {
    let days = days
        .into_iter()
        .filter_map(|(day, seconds)| Some((day, seconds.as_i64()?)))
        .collect();
    shared.send(Cmd::SetDays(key.clone(), days));
    shared.emit("library-changed", json!({ "key": key }));
}

fn forget_game(shared: &Shared, key: &str, with_files: bool) -> Result<usize, String> {
    let snap = shared.snapshot();
    if snap.detected && snap.key == key {
        return Err("Close the game before removing it.".into());
    }
    let files = {
        let mut cfg = shared.config.lock().unwrap();
        let files = if with_files {
            cfg.files_of(key)
        } else {
            vec![]
        };
        if let Some(id) = key.strip_prefix(vndb_list::IMPORTED_PREFIX) {
            let mut ignored = cfg
                .get("vndb_import_ignored")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            ignored.push(json!(id));
            let _ = cfg.update(Map::from_iter([(
                "vndb_import_ignored".into(),
                json!(ignored),
            )]));
        }
        cfg.remove_game(key);
        files
    };
    let removed = files
        .iter()
        .filter(|file| std::fs::remove_file(file).is_ok())
        .count();
    changed(shared, key);
    Ok(removed)
}

#[tauri::command(async)]
pub fn add_vn(
    shared: SharedState,
    vn_id: String,
    title: String,
    image_url: String,
    nsfw: bool,
    status: String,
) -> Result<String, String> {
    let digits = vn_id.strip_prefix('v').unwrap_or("");
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err("that isn't a VNDB id".into());
    }
    if !(status.is_empty() || STATUSES.iter().any(|s| status == *s)) {
        return Err(format!("unknown status {status}"));
    }
    let key = format!("{}{}", vndb_list::IMPORTED_PREFIX, vn_id);
    {
        let mut cfg = shared.config.lock().unwrap();
        let shown = in_library(&cfg);
        let owned = cfg
            .all_games()
            .iter()
            .find(|(key, entry)| shown(key, entry) && [text(entry, "vndb_id"), text(entry, "matched_vndb_id")].contains(&vn_id))
            .map(|(key, _)| key.clone());
        if let Some(owned) = owned {
            return Ok(owned);
        }
        let mut entry = Map::from_iter([
            ("title".into(), json!(title.chars().take(300).collect::<String>())),
            ("vndb_id".into(), json!(vn_id)),
            ("match_checked".into(), json!(true)),
            ("status".into(), json!(status)),
            ("cover_nsfw".into(), json!(nsfw)),
            ("vndb_list_only".into(), json!(true)),
            ("added_by_hand".into(), json!(true)),
        ]);
        if status == "finished" {
            entry.insert("finished_at".into(), json!(chrono::Utc::now().timestamp()));
        }
        cfg.set_game(&key, entry);
        vndb_list::unignore(&mut cfg, &vn_id);
    }
    if !status.is_empty() {
        vndb_list::sync_status(&shared, &key, &vn_id, &status, true);
    }
    changed(&shared, &key);
    if image_url.starts_with("https://") {
        let shared = Arc::clone(&shared);
        let key = key.clone();
        std::thread::spawn(move || {
            shared.vndb.cover_path(&vn_id, &image_url);
            changed(&shared, &key);
        });
    }
    Ok(key)
}

#[tauri::command(async)]
pub fn remove_game(shared: SharedState, key: String) -> Result<(), String> {
    forget_game(&shared, &key, false).map(|_| ())
}

#[tauri::command(async)]
pub fn delete_game(shared: SharedState, key: String) -> Result<usize, String> {
    forget_game(&shared, &key, true)
}

#[tauri::command]
pub async fn recommendations(
    shared: SharedState<'_>,
    refresh: bool,
) -> Result<crate::reco::Recommendations, String> {
    let shared = Arc::clone(&shared);
    blocking(move || crate::reco::recommendations(&shared, refresh)).await
}

#[tauri::command]
pub async fn vndb_pull_preview(shared: SharedState<'_>) -> Result<Value, String> {
    let shared = Arc::clone(&shared);
    blocking(move || vndb_list::pull_preview(&shared)).await
}

#[tauri::command]
pub async fn vndb_pull_apply(shared: SharedState<'_>, picks: Value) -> Result<usize, String> {
    let shared = Arc::clone(&shared);
    blocking(move || vndb_list::pull_apply(&shared, &picks)).await
}

#[tauri::command]
pub fn remove_before_time(shared: SharedState<'_>, key: String) -> Result<(), String> {
    vndb_list::remove_before_time(&shared, &key)
}

#[tauri::command(async)]
pub fn merge_games(shared: SharedState, from: String, into: String) -> Result<(), String> {
    let snap = shared.snapshot();
    if snap.detected && (snap.key == from || snap.key == into) {
        return Err("Close the game before merging.".into());
    }
    let (from_shots, into_shots) = {
        let mut cfg = shared.config.lock().unwrap();
        let from_shots = screenshots::folder_for(&mut cfg, &from, false);
        let into_shots = screenshots::folder_for(&mut cfg, &into, false);
        cfg.merge_games(&from, &into);
        (from_shots, into_shots)
    };
    if let (Some(from_shots), Some(into_shots)) = (from_shots, into_shots) {
        screenshots::move_shots(&from_shots, &into_shots)?;
    }
    changed(&shared, &into);
    shared.emit("screenshots-changed", json!({ "key": into }));
    Ok(())
}

#[tauri::command(async)]
pub fn confirm_match(shared: SharedState, key: String) {
    {
        let mut cfg = shared.config.lock().unwrap();
        let entry = cfg.game(&key);
        let vn_id = text(&entry, "matched_vndb_id");
        if vn_id.is_empty() {
            return;
        }
        let mut fields = Map::from_iter([
            ("vndb_id".into(), json!(vn_id)),
            ("match_checked".into(), json!(true)),
        ]);
        let name = text(&entry, "name");
        if !name.is_empty() {
            fields.insert("title".into(), json!(name));
        }
        cfg.set_game(&key, fields);
    }
    changed(&shared, &key);
}

#[tauri::command(async)]
pub fn match_checked(shared: SharedState, key: String) {
    shared
        .config
        .lock()
        .unwrap()
        .set_game(&key, Map::from_iter([("match_checked".into(), json!(true))]));
    changed(&shared, &key);
}

#[tauri::command(async)]
pub fn set_game_path(shared: SharedState, key: String, path: String) {
    shared
        .config
        .lock()
        .unwrap()
        .set_game(&key, Map::from_iter([("launch_path".into(), json!(path))]));
    changed(&shared, &key);
}

#[tauri::command(async)]
pub fn set_tool_path(shared: SharedState, launcher: String, path: String) -> Result<(), String> {
    let setting = launcher::tool_setting(&launcher);
    if setting.is_empty() {
        return Err(format!("unknown launcher {launcher}"));
    }
    let settings = {
        let mut cfg = shared.config.lock().unwrap();
        cfg.update(Map::from_iter([(setting.into(), json!(path))]))
            .map_err(|e| e.to_string())?;
        cfg.data().clone()
    };
    shared.emit("settings-changed", settings);
    Ok(())
}

#[tauri::command(async)]
pub fn create_shortcut(shared: SharedState, key: String) -> Result<String, LaunchError> {
    let (entry, titles) = {
        let cfg = shared.config.lock().unwrap();
        (cfg.game(&key), cfg.titles())
    };
    let name = screenshots::display_name(&key, &entry, titles);
    let app_exe = std::env::current_exe().map_err(|e| LaunchError::Failed(e.to_string()))?;
    let game_exe = PathBuf::from(launcher::launch_exe(&entry));
    if !game_exe.is_file() {
        return Err(LaunchError::GameMissing);
    }

    let file_name: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    let dest = shell::desktop_folder().join(format!("{}.lnk", file_name.trim()));
    let shortcut = shell::Shortcut {
        target: &app_exe,
        arguments: &format!("--play \"{key}\""),
        icon: &game_exe,
        description: &format!("Play {name} with Shiori RPC"),
    };
    shell::create_shortcut(&dest, &shortcut).map_err(LaunchError::Failed)?;
    Ok(dest.to_string_lossy().to_string())
}

pub fn play_from_shortcut(shared: &Shared, key: &str) -> bool {
    let cfg = shared.config.lock().unwrap();
    let entry = cfg.game(key);
    !entry.is_empty() && launcher::launch(&cfg, &entry).is_ok()
}

#[tauri::command(async)]
pub fn play_game(shared: SharedState, key: String) -> Result<(), LaunchError> {
    let cfg = shared.config.lock().unwrap();
    let entry = cfg.game(&key);
    launcher::launch(&cfg, &entry)
}

#[tauri::command]
pub async fn vn_length(shared: SharedState<'_>, vn_id: String) -> Result<i64, String> {
    let shared = Arc::clone(&shared);
    blocking(move || Ok(shared.vndb.get(&vn_id)?.map_or(0, |vn| vn.length_minutes))).await
}

#[tauri::command]
pub async fn get_vote(shared: SharedState<'_>, key: String) -> Result<Option<i64>, String> {
    let shared = Arc::clone(&shared);
    blocking(move || vndb_list::vote(&shared, &key)).await
}

#[tauri::command]
pub async fn set_vote(
    shared: SharedState<'_>,
    key: String,
    vote: Option<i64>,
) -> Result<(), String> {
    let shared = Arc::clone(&shared);
    blocking(move || vndb_list::set_vote(&shared, &key, vote)).await
}

fn token_and_library(shared: &Shared) -> Result<(String, Vec<String>), String> {
    let cfg = shared.config.lock().unwrap();
    let ids: Vec<String> = cfg
        .all_games()
        .values()
        .flat_map(|e| [text(e, "vndb_id"), text(e, "matched_vndb_id")])
        .filter(|id| !id.is_empty())
        .collect();
    let token = cfg.str("vndb_token").trim().to_string();
    if token.is_empty() {
        return Err("add your VNDB token in Settings first".into());
    }
    Ok((token, ids))
}

#[tauri::command]
pub async fn get_vndb_labels(shared: SharedState<'_>) -> Result<Value, String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        let (token, _) = token_and_library(&shared)?;
        let mut labels = shared.vndb.labels(&token)?;
        let shared_ids = crate::vndb_list::shared_labels(&shared.config.lock().unwrap());
        for label in &mut labels {
            let on = label["id"].as_i64().is_some_and(|id| shared_ids.contains(&id));
            label["shared"] = json!(on);
        }
        Ok(json!({ "labels": labels }))
    })
    .await
}

#[tauri::command]
pub async fn get_vndb_list(shared: SharedState<'_>, label: i64) -> Result<Value, String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        let (token, in_library) = token_and_library(&shared)?;
        let vns: Vec<VnResult> = shared.vndb.label_list(&token, label)?;
        let mut cfg = shared.config.lock().unwrap();
        if crate::vndb_list::shared_labels(&cfg).contains(&label) {
            crate::vndb_list::share_snapshot(&mut cfg, label, None, Some(&vns));
        }
        drop(cfg);
        Ok(json!({ "vns": vns, "in_library": in_library }))
    })
    .await
}

#[tauri::command]
pub async fn share_vndb_list(shared: SharedState<'_>, label: i64, name: String, public: bool) -> Result<(), String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        if public {
            let (token, _) = token_and_library(&shared)?;
            let vns: Vec<VnResult> = shared.vndb.label_list(&token, label)?;
            crate::vndb_list::share_snapshot(&mut shared.config.lock().unwrap(), label, Some(name.trim()), Some(&vns));
        } else {
            crate::vndb_list::share_snapshot(&mut shared.config.lock().unwrap(), label, None, None);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn get_wishlist(shared: SharedState<'_>) -> Result<Value, String> {
    let shared = Arc::clone(&shared);
    blocking(move || {
        let (token, in_library) = {
            let cfg = shared.config.lock().unwrap();
            let ids: Vec<String> = cfg
                .all_games()
                .values()
                .flat_map(|e| [text(e, "vndb_id"), text(e, "matched_vndb_id")])
                .filter(|id| !id.is_empty())
                .collect();
            (cfg.str("vndb_token").trim().to_string(), ids)
        };
        if token.is_empty() {
            return Err("add your VNDB token in Settings first".into());
        }

        let wishlist: Vec<VnResult> = shared.vndb.wishlist(&token)?;
        Ok(json!({ "wishlist": wishlist, "in_library": in_library }))
    })
    .await
}

#[cfg(test)]
mod release_date_tests {
    use super::*;

    #[test]
    fn release_date_prefers_selected_release_and_falls_back_to_matching_vn() {
        let mut entry = Map::from_iter([
            ("vndb_release_id".into(), json!("r1")),
            ("vndb_release_released".into(), json!("2022-10-28")),
            ("released".into(), json!("2010-01-01")),
            ("released_vn".into(), json!("v1")),
        ]);
        assert_eq!(library_release_date(&entry, "v1"), "2022-10-28");
        assert!(!vn_date_pending(&entry, "v2"));
        entry.insert("vndb_release_released".into(), json!("tba"));
        assert_eq!(library_release_date(&entry, "v1"), "2010-01-01");
        assert_eq!(library_release_date(&entry, "v2"), "");
        assert!(vn_date_pending(&entry, "v2"));
        entry.insert("vndb_release_id".into(), json!(""));
        entry.insert("vndb_release_released".into(), json!("2022-10-28"));
        assert_eq!(library_release_date(&entry, "v1"), "2010-01-01");
    }

    #[test]
    fn old_selection_is_fetched_once_and_stale_results_are_rejected() {
        let mut entry = Map::from_iter([("vndb_release_id".into(), json!("r1"))]);
        assert!(release_date_pending(&entry));
        assert!(selected_release_date_update(&entry, "r2", Some("2020-01-01")).is_none());
        entry.extend(selected_release_date_update(&entry, "r1", Some("tba")).unwrap());
        assert!(!release_date_pending(&entry));
        assert!(selected_release_date_update(&entry, "r1", Some("2020-01-01")).is_none());
        entry.insert("vndb_release_id".into(), json!(""));
        assert!(!release_date_pending(&entry));
    }

    #[test]
    fn missing_release_uses_vn_date_without_retrying() {
        let mut entry = Map::from_iter([
            ("vndb_release_id".into(), json!("r1")),
            ("released".into(), json!("2010-01-01")),
            ("released_vn".into(), json!("v1")),
        ]);
        assert!(release_date_pending(&entry));
        assert!(selected_release_date_update(&entry, "r2", None).is_none());
        entry.extend(selected_release_date_update(&entry, "r1", None).unwrap());
        assert_eq!(entry["vndb_release_released"], "");
        assert!(!release_date_pending(&entry));
        assert_eq!(library_release_date(&entry, "v1"), "2010-01-01");
    }
}

#[cfg(test)]
mod original_title_tests {
    use super::*;

    fn entry(fields: &[(&str, &str)]) -> Entry {
        fields.iter().map(|(field, value)| (field.to_string(), json!(value))).collect()
    }

    #[test]
    fn original_titles_fill_only_for_the_vn_whose_title_is_shown() {
        let picked = entry(&[("vndb_id", "v1"), ("title", "Older romanization")]);
        let fields = original_title_update(&picked, "v1", "Title", " 原題 ").unwrap();
        assert_eq!(fields["original_title"], "原題");
        assert_eq!(fields["original_title_vn"], "v1");
        assert!(original_title_update(&picked, "v2", "Title", "原題").is_none());

        let mut filled = picked.clone();
        filled.extend(fields);
        assert!(original_title_update(&filled, "v1", "Title", "原題").is_none());

        let matched = entry(&[("matched_vndb_id", "v1"), ("name", "Title")]);
        assert_eq!(original_title_update(&matched, "v1", "Title", "原題").unwrap()["original_title"], "原題");

        let guessed = entry(&[("matched_vndb_id", "v1"), ("name", "Window title")]);
        let fields = original_title_update(&guessed, "v1", "Title", "原題").unwrap();
        assert_eq!(fields["original_title"], "");
        assert_eq!(fields["original_title_vn"], "v1");
    }
}
