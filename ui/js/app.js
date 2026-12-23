import { $, $$ } from "./dom.js";
import { invoke, listen, currentWindow } from "./tauri.js";
import { store, update, subscribe } from "./store.js";
import { show } from "./router.js";
import { resolveTheme, applyPalette } from "./themes.js";
import { applyBackground } from "./background.js";
import { call, setCover, toast } from "./ui.js";
import { formatPlaytime } from "./format.js";
import { openSearch } from "./labs/search.js";
import { offerUpdate } from "./components/update.js";
import { offerRecap } from "./components/recap.js";
import { offerCommunity } from "./components/community.js";
import { COMMUNITY_URL } from "./links.js";
import { watchNewVns } from "./components/new-vn.js";
import { welcome } from "./components/welcome.js";
import { loadLanguage, t, translateTree } from "./i18n.js";

import "./pages/home.js";
import "./pages/cover.js";
import "./pages/library.js";
import "./pages/lists.js";
import "./pages/game.js";
import "./pages/wishlist.js";
import "./pages/vndb-lists.js";
import "./pages/foryou.js";
import "./pages/screenshots.js";
import "./pages/share.js";
import "./pages/mascots.js";
import "./pages/settings.js";
import "./pages/whatsnew.js";
import "./labs/index.js";

// F11: full screen, like a browser.
document.addEventListener("keydown", async (event) => {
  if (event.key !== "F11") {
    return;
  }
  event.preventDefault();
  const window = currentWindow();
  await window.setFullscreen(!(await window.isFullscreen()));
});

function applyTheme() {
  const palette = resolveTheme(store.settings.theme || "system", store.settings.custom_theme);
  applyPalette(palette);
  applyBackground(store.settings);
  currentWindow()
    .setTheme(palette.mode)
    .catch(() => {});
}

matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  if ((store.settings.theme || "system") === "system") {
    applyTheme();
  }
});

subscribe("settings", applyTheme);

for (const button of $$("nav button")) {
  button.onclick = () => show(button.dataset.page);
}

$("#pause-btn").onclick = () => call("set_paused", { paused: !store.snapshot.paused });
let siteUnread = 0;
function renderUnread(count) {
  siteUnread = Number(count) || 0;
  const badge = $("#community-unread");
  badge.hidden = !siteUnread;
  badge.textContent = siteUnread > 99 ? "99+" : String(siteUnread);
}
$("#community-btn").onclick = () => {
  const url = siteUnread ? `${COMMUNITY_URL}notifications` : COMMUNITY_URL;
  if (siteUnread) {
    invoke("clear_site_unread").catch(() => {});
  }
  call("open_url", { url });
};
$("#top-pause").onclick = () => call("set_paused", { paused: !store.snapshot.paused });
$("#now-chip").onclick = () => show("home");
$("#top-search").onclick = () => openSearch();
$("#content").addEventListener("scroll", () => $(".topbar").classList.toggle("scrolled", $("#content").scrollTop > 4), { passive: true });

let chipCover = "";

function renderTopbar(snap) {
  const reading = !!snap.detected;
  $("#top-pause-label").textContent = snap.paused ? t("Resume") : t("Pause");
  $("#top-pause").classList.toggle("paused", !!snap.paused);
  $("#top-game").className = "status-dot" + (reading ? " ok" : "");
  $("#now-chip").hidden = !reading;
  $("#topbar-idle").hidden = reading;
  $("#topbar-idle").textContent = snap.paused ? t("Paused: nothing is shared.") : t("Waiting for a visual novel");
  if (!reading) {
    return;
  }
  $("#now-chip").classList.toggle("idle", !!snap.idle);
  $("#now-chip-label").textContent = snap.idle ? t("Idle") : t("Now reading");
  $("#now-chip-name").textContent = snap.shown_name;
  $("#now-chip-time").textContent = formatPlaytime(snap.playtime_seconds || 0);
  const cover = snap.cover || {};
  const id = `${cover.local_path}|${snap.shown_name}|${!!cover.nsfw}`;
  if (id !== chipCover) {
    chipCover = id;
    setCover($("#now-chip-cover"), { path: cover.local_path, nsfw: cover.nsfw, label: snap.shown_name });
  }
}

function renderClip(state) {
  const recording = !!state?.recording;
  $("#top-rec").hidden = !recording;
  document.documentElement.classList.toggle("recording-clip", recording);
  if (recording) {
    const seconds = state.seconds || 0;
    $("#top-rec-time").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
}

$("#top-rec").onclick = () => call("toggle_clip");

function renderSidebar() {
  const snap = store.snapshot;
  $("#pause-label").textContent = snap.paused ? t("Resume") : t("Pause");
  $("#pause-btn").classList.toggle("paused", !!snap.paused);
  $("#pause-btn").title = snap.paused ? t("Resume") : t("Pause");
  $("#pill-game").className = "pill" + (snap.detected ? " ok" : "");
  renderTopbar(snap);
}

function renderDiscordPill() {
  const status = store.status;
  $("#pill-discord").className = "pill " + (status.discord_ok ? "ok" : "bad");
  $("#pill-discord").title = status.discord_msg || "";
  $("#top-discord").className = "status-dot " + (status.discord_ok ? "ok" : "bad");
  $("#top-discord").title = `Discord: ${t(status.discord_msg || "connecting…")}`;
}

let fillingTitles = false;
let fillTitlesAgain = false;
let titlesOffline = false;

async function fillOriginalTitles() {
  if (store.settings.app_title_language !== "original") {
    return;
  }
  if (fillingTitles) {
    fillTitlesAgain = true;
    return;
  }
  fillingTitles = true;
  await invoke("fill_original_titles", { offline: titlesOffline }).catch(() => {
    titlesOffline = true;
  });
  fillingTitles = false;
  if (fillTitlesAgain) {
    fillTitlesAgain = false;
    fillOriginalTitles();
  }
}

subscribe("settings", fillOriginalTitles);
subscribe("library", fillOriginalTitles);
subscribe("snapshot", renderSidebar);
subscribe("status", renderDiscordPill);

subscribe("notice", (notice) => toast(notice.title, { error: !notice.ok }));

function openPage(target) {
  const [page, tab] = String(target).split("/");
  show(page, tab ? { tab } : {});
}

async function showWhatsNewOnce() {
  const last = store.settings.last_seen_version;
  if (last === store.version) {
    return false;
  }
  const changes = { last_seen_version: store.version };
  if (!last) {
    changes.welcome_done = false;
  }
  await invoke("update_settings", { changes });
  update("settings", { ...store.settings, ...changes });

  const updated = last && last !== store.version;
  if (updated) {
    show("whatsnew", { since: last });
  }
  return updated;
}

async function start() {
  const state = await invoke("get_state");
  store.language = state.language;
  await loadLanguage(state.language);
  translateTree(document.body);

  store.version = state.version;
  store.dataDir = state.data_dir;
  store.autostart = state.autostart;
  store.screenshotRoot = state.screenshot_root;
  store.defaultScreenshotRoot = state.default_screenshot_root;
  update("settings", state.settings);
  update("snapshot", state.snapshot);
  update("status", state.status);

  await listen("snapshot", (event) => update("snapshot", event.payload));
  await listen("status", (event) => update("status", event.payload));
  await listen("settings-changed", (event) => update("settings", event.payload));
  await listen("library-changed", (event) => update("library", event.payload));
  await listen("screenshots-changed", (event) => update("screenshots", event.payload));
  await listen("navigate", (event) => openPage(event.payload));
  await listen("toast", (event) => update("notice", event.payload));
  await listen("clip-state", (event) => renderClip(event.payload));
  await listen("site-unread", (event) => renderUnread(event.payload));
  invoke("site_unread").then(renderUnread).catch(() => {});
  invoke("clip_state").then(renderClip).catch(() => {});

  const showedNotes = await showWhatsNewOnce();
  if (!showedNotes) {
    openPage(state.pending_page || "home");
  }
  const firstRun = store.settings.welcome_done === false;
  if (firstRun) {
    await welcome();
  }
  watchNewVns();

  if (store.settings.check_updates) {
    await offerUpdate();
  }
  const offeredRecap = await offerRecap();
  if (!offeredRecap && !firstRun) {
    offerCommunity();
  }
}

start();
