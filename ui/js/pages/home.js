import { $, el, html, template } from "../dom.js";
import { formatPlaytime, lengthText, readingProgress } from "../format.js";
import { fileUrl } from "../tauri.js";
import { register, show } from "../router.js";
import { store, subscribe } from "../store.js";
import { call, confirmButton, openDialog, segmented, setCover, toast, toggle } from "../ui.js";
import { t } from "../i18n.js";

const TEMPLATE = await template("home");

let root;
const part = (id) => $(`[data-id="${id}"]`, root);

function build(container) {
  root = container;
  root.append(html(TEMPLATE));

  part("change-cover").onclick = () => show("cover", { key: store.snapshot.key });
  part("wrong-vn").onclick = explainWrongVn;
  part("open-game").onclick = () => show("game", { key: store.snapshot.key });
  part("set-section").onclick = editSection;
  part("section").onclick = editSection;
  part("refresh").onclick = fillWindows;
  part("not-detected").onclick = pickGameWindow;
  part("window").onchange = (event) => {
    const changes = { manual_target: { exe: event.target.value, title_contains: "" } };
    call("update_settings", { changes });
  };

  part("idle-hint-on").onclick = () =>
    call("update_settings", { changes: { idle_when_unfocused: true, idle_hint: "done" } });
  part("idle-hint-no").onclick = () => call("update_settings", { changes: { idle_hint: "done" } });

  subscribe("snapshot", renderSnapshot);
  subscribe("status", renderStatus);
  subscribe("settings", renderDetection);
  subscribe("settings", renderIdleHint);

  renderSnapshot(store.snapshot);
  renderStatus(store.status);
  renderDetection();
  renderIdleHint();
}

function renderIdleHint() {
  part("idle-hint").hidden = store.settings.idle_hint !== "due" || !!store.settings.idle_when_unfocused;
}

function renderSnapshot(snap) {
  const detected = !!snap.detected;

  part("card").hidden = !detected;
  part("empty").hidden = detected;
  part("not-detected").hidden = detected || store.settings.detection_mode === "manual";
  part("paused").hidden = !snap.paused;
  part("idle").hidden = !(detected && snap.idle && !snap.paused);
  renderProcess(snap);

  if (!detected) {
    return;
  }

  part("title").textContent = snap.shown_name || snap.raw_title;
  part("sub").textContent = [snap.engine_name, snap.exe].filter(Boolean).join("  ·  ");
  const newGame = !!snap.emulator && !snap.vn;
  part("emu-hint").hidden = !newGame;
  part("emu-hint").textContent = newGame
    ? t("New {emulator} game: pick it with “Change VN / cover…” to give it its name and cover.", {
        emulator: snap.emulator,
      })
    : "";
  const manual = snap.section_type === "manual";
  part("section").hidden = !snap.section_label;
  part("section").textContent = snap.section_label;
  part("section").classList.add("editable");
  part("section").title = manual ? t("Set by you — click to change") : t("Read from the window title — click to change");
  part("set-section").hidden = !!snap.section_label;
  const length = snap.vn?.length_minutes;
  const percent = readingProgress(snap.playtime_seconds, length);
  const shownPercent = percent !== null && percent < 100 ? `  ·  ${percent}%` : "";
  part("time").textContent =
    t("{time} read", { time: formatPlaytime(snap.playtime_seconds) }) + shownPercent;
  part("time").title =
    percent === null ? "" : t("Average length on VNDB: {length}", { length: lengthText(length) });

  const cover = snap.cover || {};
  setCover(part("cover"), { path: cover.local_path, nsfw: cover.nsfw, label: snap.shown_name });

  const hidden = cover.nsfw && !store.settings.allow_nsfw_covers;
  const backdrop = cover.local_path && !hidden ? `url("${fileUrl(cover.local_path)}")` : "none";
  part("backdrop").style.backgroundImage = backdrop;

  const vn = snap.vn;
  part("vndb").hidden = !vn;
  part("vndb").onclick = () => call("open_url", { url: `https://vndb.org/${vn.id}` });

  renderActivity(snap);
}

async function editSection() {
  const snap = store.snapshot;
  const game = await call("get_game", { key: snap.key });
  const entry = game?.entry || {};
  let mode = ["custom", "hidden"].includes(entry.section_mode) ? entry.section_mode : "auto";
  const input = el("input", {
    type: "text",
    class: "wide",
    value: entry.section || "",
    placeholder: "Yoshino Route, Chapter 3…",
    maxlength: 100,
  });
  const ignore = el("input", {
    type: "text",
    class: "wide",
    value: (entry.title_ignore || []).join(", "),
    placeholder: "10th Anniversary Edition, TOP!",
    maxlength: 400,
  });
  const hint = el("p", { class: "muted small" });
  const textRow = el("label", { class: "field" }, el("span", {}, "Your text"), input);
  const ignoreRow = el(
    "label",
    { class: "field" },
    el("span", {}, "Ignore these words"),
    ignore,
    el("span", { class: "muted small" }, "Separate them with commas. They're removed from the window title."),
  );
  const HINTS = {
    auto: "Read from the window title. Your text shows only when the title says nothing.",
    custom: "Your text is always shown on Discord, whatever the window title says.",
    hidden: "Nothing is shown under the title on Discord.",
  };
  const seg = el(
    "div",
    { class: "seg" },
    el("button", { "data-v": "auto" }, "From the window"),
    el("button", { "data-v": "custom" }, "My text"),
    el("button", { "data-v": "hidden" }, "Hide"),
  );
  const paint = (value) => {
    mode = value;
    segmented(seg, mode, paint);
    hint.textContent = t(HINTS[mode]);
    textRow.hidden = mode === "hidden";
    ignoreRow.hidden = mode !== "auto";
  };
  paint(mode);

  const answer = await openDialog({
    title: "Route / chapter",
    body: el(
      "div",
      { style: { display: "grid", gap: "12px" } },
      seg,
      hint,
      el("p", { class: "muted small", style: { wordBreak: "break-word" } }, t("Window title: {title}", { title: snap.raw_title || "—" })),
      textRow,
      ignoreRow,
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Save", value: "save" },
    ],
    onOpen: (finish) => {
      for (const field of [input, ignore]) {
        field.onkeydown = (event) => {
          if (event.key === "Enter") {
            finish("save");
          }
        };
      }
    },
  });

  if (!answer) {
    return;
  }
  const words = ignore.value
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((word) => word.slice(0, 80));
  await call("update_game", {
    key: snap.key,
    fields: { section: input.value.trim(), section_mode: mode === "auto" ? "" : mode, title_ignore: words },
  });
}

async function explainWrongVn() {
  const paragraph = (text) => el("p", { class: "muted" }, text);

  const answer = await openDialog({
    title: "Wrong VN or cover?",
    body: el(
      "div",
      { style: { display: "grid", gap: "12px" } },
      paragraph(
        "The VN is guessed from the window title and the .exe name. Some games share one " +
          "launcher or a series name (Bishoujo Mangekyou has many entries, for example), " +
          "so the first match on VNDB isn't always the one you're reading.",
      ),
      paragraph(
        "Click “Change VN / cover…”, search VNDB and pick the right entry: the name, " +
          "cover and VNDB link all switch to it. Your choice is remembered for this game.",
      ),
      paragraph("Only the picture is wrong? Use the Image link tab on the same page."),
    ),
    actions: [
      { label: "Close", kind: "secondary", value: null },
      { label: "Pick the right VN…", value: "pick" },
    ],
  });

  if (answer === "pick") {
    show("cover", { key: store.snapshot.key });
  }
}

function renderProcess(snap) {
  part("process").hidden = !snap.detected;
  if (!snap.detected) {
    return;
  }

  part("process-name").textContent = snap.exe;
  part("not-vn").hidden = !!snap.emulator;
  confirmButton(part("not-vn"), "Not a VN", async () => {
    await call("not_a_vn", { exe: snap.exe });
    toast(t("{exe} won't be detected again", { exe: snap.exe }));
  });
}

function whyNothingShared(snap) {
  if (snap.paused) {
    return "Paused: nothing is shared.";
  }
  if (snap.idle) {
    return "Idle: nothing is shared until the VN is back in front.";
  }
  if (snap.privacy === "off") {
    return "This VN is set to share nothing on Discord.";
  }
  return "Nothing is shared.";
}

function renderActivity(snap) {
  const box = part("activity");
  const activity = snap.activity;

  if (!activity) {
    box.replaceChildren(el("div", { class: "muted" }, whyNothingShared(snap)));
    return;
  }

  const cover = snap.cover || {};
  const showsCover = activity.large_image && activity.large_image === cover.discord_image;
  const picture = el("div", { class: "cover thumb" });
  setCover(picture, { path: showsCover ? cover.local_path : "", label: activity.name });

  const buttons = (activity.buttons || []).map(([label, url]) =>
    el("button", { class: "btn secondary small", onclick: () => call("open_url", { url }) }, label),
  );

  const lines = el(
    "div",
    { class: "lines" },
    el("b", {}, activity.name),
    activity.details && el("span", { class: "muted" }, activity.details),
    activity.state && el("span", { class: "muted" }, activity.state),
    activity.start && el("span", { class: "elapsed", "data-start": activity.start }),
    buttons,
  );

  box.replaceChildren(el("div", { class: "activity" }, picture, lines));
  tickElapsed();
}

function tickElapsed() {
  const pad = (n) => String(n).padStart(2, "0");

  for (const node of document.querySelectorAll(".elapsed[data-start]")) {
    const seconds = Math.max(0, Math.floor(Date.now() / 1000) - Number(node.dataset.start));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const clock = hours ? `${hours}:${pad(minutes)}` : `${minutes}`;
    node.textContent = t("{clock} elapsed", { clock: `${clock}:${pad(seconds % 60)}` });
  }
}

setInterval(tickElapsed, 1000);

function renderStatus(status) {
  part("no-discord").hidden = !!status.discord_ok || !status.discord_msg;
  const discord = t(status.discord_msg || "connecting…");
  const lines = [status.vndb_msg, `Discord: ${discord}`];
  part("status").textContent = lines.filter(Boolean).join("   ·   ");
}

function renderDetection() {
  const mode = store.settings.detection_mode === "manual" ? "manual" : "auto";

  segmented(part("mode"), mode, (value) =>
    call("update_settings", { changes: { detection_mode: value } }),
  );
  part("mode-hint").textContent =
    mode === "auto" ? t("Finds running VN engines by itself") : t("Uses the window you pick");
  part("window").hidden = mode !== "manual";
  part("refresh").hidden = mode !== "manual";
  part("split").hidden = mode !== "manual";
  part("not-detected").hidden = mode !== "auto" || !!store.snapshot.detected;
  const split = toggle("Separate games by window title", store.settings.split_by_title, (on) =>
    call("update_settings", { changes: { split_by_title: on } }),
  );
  split.title = t(
    "For emulators: each game gets its own time read, cover and VNDB entry. " +
      "Known emulators (Ryujinx, yuzu, PPSSPP…) already do it by themselves.",
  );
  part("split").replaceChildren(split);

  if (mode === "manual") {
    fillWindows();
  }
}

async function pickGameWindow() {
  const windows = await call("list_windows");
  const seen = new Set();
  let finish = () => {};
  const rows = [];
  for (const win of windows) {
    const exe = win.exe_path.split("\\").pop();
    if (!exe || !win.title.trim() || seen.has(win.exe_path.toLowerCase())) {
      continue;
    }
    seen.add(win.exe_path.toLowerCase());
    rows.push(
      el(
        "button",
        { class: "window-pick", onclick: () => finish(win) },
        el("b", {}, win.title),
        el("span", { class: "muted" }, exe),
      ),
    );
  }
  const body = el(
    "div",
    { class: "window-picks" },
    el("p", { class: "muted" }, "Pick your game. Shiori remembers it and finds it by itself from now on, in Auto."),
    ...(rows.length ? rows : [el("p", { class: "muted" }, "No open window found. Start the game first.")]),
  );
  const picked = await openDialog({
    title: "Game not detected?",
    body,
    actions: [{ label: "Cancel", value: null, kind: "secondary" }],
    onOpen: (close) => {
      finish = close;
    },
  });
  if (!picked) {
    return;
  }
  try {
    await call("add_game_window", { exePath: picked.exe_path });
    toast(t("Added. It shows up in a few seconds."));
  } catch (error) {
    toast(String(error));
  }
}

async function fillWindows() {
  const windows = await call("list_windows");
  const current = (store.settings.manual_target || {}).exe || "";
  const seen = new Set();
  const options = [el("option", { value: "" }, "Pick the game window…")];

  for (const win of windows) {
    const exe = win.exe_path.split(/[\\/]/).pop();
    if (!exe || seen.has(exe.toLowerCase())) {
      continue;
    }
    seen.add(exe.toLowerCase());
    const selected = exe.toLowerCase() === current.toLowerCase();
    options.push(el("option", { value: exe, selected }, `${win.title}  —  ${exe}`));
  }

  if (current && !seen.has(current.toLowerCase())) {
    options.push(el("option", { value: current, selected: true }, t("{exe} (not running)", { exe: current })));
  }
  part("window").replaceChildren(...options);
}

register({ id: "home", build });
