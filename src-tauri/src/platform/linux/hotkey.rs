use std::sync::Arc;
use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
use futures_util::StreamExt;
use tauri::{AppHandle, Manager};
use std::sync::Mutex;

static TRIGGERS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
use crate::state::Shared;
use crate::shell::host_command;
pub use super::super::unix::run_action;

pub fn parse(_text: &str) -> Option<(u32, u32)> { None }
pub fn normalize(text: &str) -> String { text.to_string() }

pub fn portal_triggers() -> Vec<(String, String)> {
    TRIGGERS.lock().unwrap().clone()
}

pub fn open_shortcut_settings() {
    let _ = host_command("systemsettings").arg("kcm_keys").spawn();
}

fn shared(app: &AppHandle) -> Arc<Shared> {
    Arc::clone(&app.state::<Arc<Shared>>())
}

pub fn run(shared: Arc<Shared>) {
    let app = shared.app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = listen(app).await {
            eprintln!("global shortcuts unavailable: {e}");
        }
    });
}

const ICON: &[u8] = include_bytes!("../../../icons/128x128.png");

fn ensure_desktop_entry(app_id: &str) {
    let Some(home) = std::env::var_os("HOME") else { return };
    let home = std::path::PathBuf::from(home);
    let apps = home.join(".local/share/applications");
    let icons = home.join(".local/share/icons");
    let icon_path = icons.join(format!("{app_id}.png"));

    let _ = std::fs::create_dir_all(&icons);
    if std::fs::read(&icon_path).ok().as_deref() != Some(ICON) {
        let _ = std::fs::write(&icon_path, ICON);
    }

    let exe = match std::env::var_os("APPIMAGE") {
        Some(path) => std::path::PathBuf::from(path),
        None => match std::env::current_exe() {
            Ok(path) => path,
            Err(_) => return,
        },
    };
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Shiori RPC\nExec=\"{}\"\nIcon={}\nCategories=Utility;\n",
        exe.display(),
        icon_path.display()
    );
    let path = apps.join(format!("{app_id}.desktop"));
    if std::fs::read_to_string(&path).ok().as_deref() == Some(entry.as_str()) {
        return;
    }
    let _ = std::fs::create_dir_all(&apps);
    let _ = std::fs::write(path, entry);
}

async fn listen(app: AppHandle) -> ashpd::Result<()> {
    let id = app.config().identifier.clone();
    ensure_desktop_entry(&id);
    if let Ok(app_id) = id.parse::<ashpd::AppID>() {
        if let Err(e) = ashpd::register_host_app(app_id).await {
            eprintln!("couldn't register app id: {e}");
        }
    }

    let portal = GlobalShortcuts::new().await?;
    let session = portal.create_session(Default::default()).await?;
    let shortcuts = [
        NewShortcut::new("screenshot", "Take screenshot"),
        NewShortcut::new("clip", "Start/stop clip"),
        NewShortcut::new("replay", "Save replay"),
        NewShortcut::new("walkthrough", "Toggle walkthrough"),
        NewShortcut::new("mascot", "Toggle mascot"),
    ];

    let mut activated = portal.receive_activated().await?;
    let bound = portal
        .bind_shortcuts(&session, &shortcuts, None, Default::default())
        .await?
        .response()?;
    *TRIGGERS.lock().unwrap() = bound
        .shortcuts()
        .iter()
        .map(|s| (s.id().to_string(), s.trigger_description().to_string()))
        .collect();
    shared(&app).emit("shortcuts-changed", serde_json::json!({}));

    let changed_app = app.clone();
    let mut changed = portal.receive_shortcuts_changed().await?;
    tauri::async_runtime::spawn(async move {
        while let Some(event) = changed.next().await {
            *TRIGGERS.lock().unwrap() = event
                .shortcuts()
                .iter()
                .map(|s| (s.id().to_string(), s.trigger_description().to_string()))
                .collect();
            shared(&changed_app).emit("shortcuts-changed", serde_json::json!({}));
        }
    });

    while let Some(event) = activated.next().await {
        run_action(&app, event.shortcut_id());
    }
    Ok(())
}

pub fn trigger_for(action: &str) -> Option<String> {
    portal_triggers()
        .into_iter()
        .find(|(id, _)| id == action)
        .map(|(_, key)| key)
        .filter(|key| !key.is_empty())
}