import { $, el, html, template } from "../dom.js";
import {
  addDays,
  formatPlaytime,
  isoDay,
  lastPlayed,
  lengthText,
  midnight,
  parseDay,
  readingProgress,
  shortDate,
  shortDuration,
  weekdayDate,
} from "../format.js";
import { invoke, fileUrl, listen } from "../tauri.js";
import { register, show } from "../router.js";
import { store, subscribe, update } from "../store.js";
import { ask, call, openDialog, segmented, setCover, toast } from "../ui.js";
import { drawChart } from "../components/chart.js";
import {
  SOURCES,
  choiceCount,
  findWalkthrough,
  nextChoice,
  raw,
  routeArt,
  say,
  secret,
  stepRow,
} from "../components/walkthrough.js";
import { LAUNCHERS, createShortcut, locateGame, locateTool, playGame } from "../components/play.js";
import { chooseFolder, collectionList, newCollection } from "../components/collections.js";
import { language, t } from "../i18n.js";

const TEMPLATE = await template("game");

const PRIVACY_HELP = {
  full: "Discord shows the name, the current section and the cover.",
  partial: "Discord shows the name and cover, but not where you are in the story.",
  private: "Discord only shows a generic “Visual Novel” — no name, no cover.",
  off: "Nothing is shared on Discord while this game is open.",
};

const SITE_HELP = {
  shown: "Your page and the feed show this VN and your activity on it.",
  hidden: "This VN and your past activity on it are hidden on the website.",
};

const VOTES = [0];
for (let vote = 100; vote >= 10; vote -= 5) {
  VOTES.push(vote);
}

let root;
let key = "";
let game = null;
let range = "days";
let tab = "overview";
let guide = null;
let guideFor = "";
let lastScroll = null;
let translating = false;

const part = (id) => $(`[data-id="${id}"]`, root);

function build(container) {
  root = container;
  root.append(html(TEMPLATE));

  part("back").onclick = () => show("library");
  part("change-cover").onclick = () => show("cover", { key, back: "game" });
  part("all-shots").onclick = () => show("screenshots", { key, back: "game" });
  part("play").onclick = () => playGame(key);
  part("shortcut").onclick = () => createShortcut(key, game.name);
  part("locate").onclick = async () => (await locateGame(key)) && load();
  part("vote").onchange = saveVote;

  part("edit-total").onclick = editTotal;
  for (const button of part("tabs").querySelectorAll("button")) {
    button.onclick = () => showTab(button.dataset.v);
  }

  subscribe("library", (change) => isShown() && (!change?.key || change.key === key) && load());
  subscribe("screenshots", (change) => isShown() && change?.key === key && load());

  part("guide-overlay").onclick = () => call("toggle_walkthrough_overlay");
  part("guide-english").onchange = async (event) => {
    const changes = { walkthrough_english: event.target.checked };
    update("settings", { ...store.settings, ...changes });
    await call("update_settings", { changes });
    renderGuide();
    ensureEnglish();
  };
  part("guide-spoilers").onchange = async (event) => {
    const changes = { walkthrough_spoilers: event.target.checked };
    update("settings", { ...store.settings, ...changes });
    await call("update_settings", { changes });
    renderGuide();
  };
  listen("chars-changed", (event) => {
    const change = event.payload;
    if (!isShown() || !game || change?.key !== key) {
      return;
    }
    game.entry.chars = change.total;
    game.entry.chars_daily = { ...(game.entry.chars_daily || {}), [isoDay(new Date())]: change.today };
    renderChars(game.entry);
  });
  listen("walkthrough-changed", (event) => {
    if (isShown() && event.payload?.key === key) {
      loadGuide(false, true);
    }
  });
}

function isShown() {
  return root.classList.contains("active");
}

async function showPage(params) {
  if (params.key !== key) {
    range = "days";
    tab = "overview";
  }
  key = params.key;
  await load();
}

async function load() {
  game = await call("get_game", { key });
  const entry = game.entry;

  part("name").textContent = game.name;
  const exe = entry.launch_path || entry.path;
  part("path").textContent = exe || t("Executable not located yet");
  part("path").disabled = !exe;
  part("path").onclick = () => call("show_in_folder", { path: exe });
  setCover(part("cover"), { path: game.cover, nsfw: entry.cover_nsfw, label: game.name });

  renderVndb(entry);
  renderStatus(entry);
  renderDates(entry);
  renderPrivacy(entry.privacy || "full");
  renderSite(entry);
  renderVote(entry);
  renderLauncher(entry);
  renderDuplicates();
  renderCollections(entry);
  renderShotsFolder(entry);
  renderStats(entry);
  renderChars(entry);
  renderRecent(entry);
  renderProgress(entry);
  renderChart();
  renderShots();
  const guideOn = store.settings.walkthrough_enabled !== false;
  part("guide-tab").hidden = !guideOn;
  showTab(tab === "guide" && !guideOn ? "overview" : tab);
  if (guideOn && guideFor !== key) {
    loadGuide(false);
  }
  document.dispatchEvent(new CustomEvent("game-loaded", { detail: game }));

  part("play").hidden = !exe;
  part("shortcut").hidden = !exe;
  const archived = !!entry.archived;
  part("archive").textContent = t(archived ? "Restore" : "Archive");
  part("archive").title = t(archived ? "Put it back in your library" : "Hide it from your library. Its time stays on your profile.");
  part("archive").onclick = () => archiveGame(key, game.name, !archived);
  part("remove").textContent = t("Delete…");
  part("remove").onclick = () => deleteGame(key, game.name);
}

async function archiveGame(key, name, on) {
  await call("update_game", { key, fields: { archived: on } });
  toast(
    on
      ? t("{name} was archived. Its time stays on your profile.", { name })
      : t("{name} is back in your library", { name }),
  );
  show(on ? "library" : "game", { key });
}

async function deleteGame(key, name) {
  const sure = await openDialog({
    title: t("Delete {name}?", { name }),
    body: el(
      "div",
      { class: "delete-list" },
      el("p", { class: "muted" }, "This removes from Shiori:"),
      el(
        "ul",
        {},
        el("li", {}, "its time read, history and status"),
        el("li", {}, "its covers and VNDB info saved on this PC"),
        el("li", {}, "its hours on your Shiori profile"),
      ),
      el("p", { class: "hint-text" }, "Screenshots are kept. If you start it again, it comes back as a new VN."),
      el("p", { class: "hint-text" }, "Just making space? Uninstall the game and archive it here instead: you keep its time."),
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: false },
      { label: "Archive instead", kind: "secondary", value: "archive" },
      { label: "Delete", kind: "danger", value: true },
    ],
  });
  if (sure === "archive") {
    return archiveGame(key, name, true);
  }
  if (!sure) {
    return;
  }
  await call("delete_game", { key });
  toast(t("{name} was deleted (its screenshots are kept)", { name }));
  show("library");
}

function renderVndb(entry) {
  const box = part("vndb");
  const vnId = entry.vndb_id;
  const matched = entry.matched_vndb_id;
  const link = (id) =>
    el(
      "button",
      {
        class: "btn secondary small",
        onclick: () => call("open_url", { url: `https://vndb.org/${id}` }),
      },
      `VNDB ${id}`,
    );

  if (vnId) {
    const children = [link(vnId)];
    if (entry.vndb_release_id) {
      children.push(link(entry.vndb_release_id));
    }
    box.replaceChildren(...children);
  } else if (matched) {
    const confirm = el("button", { class: "btn small", onclick: confirmMatch }, "Confirm");
    box.replaceChildren(
      link(matched),
      el("span", { class: "muted small-text" }, "found automatically"),
      confirm,
    );
  } else {
    box.replaceChildren(
      el(
        "span",
        { class: "muted small-text" },
        "Not matched on VNDB — pick it with “Change VN / cover…”.",
      ),
    );
  }
}

async function confirmMatch() {
  await call("confirm_match", { key });
  toast("VNDB entry confirmed");
}

function showTab(name) {
  tab = name;
  for (const button of part("tabs").querySelectorAll("button")) {
    button.classList.toggle("on", button.dataset.v === name);
  }
  for (const panel of root.querySelectorAll("[data-panel]")) {
    panel.hidden = panel.dataset.panel !== name;
  }
}

function choose(select, value, onPick) {
  select.value = value;
  select.onchange = () => onPick(select.value);
}

function renderStatus(entry) {
  choose(part("status"), entry.status || "", async (status) => {
    await call("update_game", { key, fields: { status } });
  });
}

function dayOf(seconds) {
  return seconds > 0 ? isoDay(new Date(seconds * 1000)) : "";
}

function firstReadDay(entry) {
  const days = Object.entries(entry.daily || {}).filter(([, seconds]) => seconds > 0).map(([day]) => day);
  return days.sort()[0] || "";
}

function renderDates(entry) {
  const started = part("started");
  const finished = part("finished");
  const today = isoDay(new Date());
  const auto = !(entry.started_at > 0);
  started.value = auto ? firstReadDay(entry) : dayOf(entry.started_at);
  finished.value = dayOf(entry.finished_at);
  started.max = today;
  finished.max = today;
  part("finished-wrap").hidden = entry.status !== "finished";
  part("dates-note").textContent =
    auto && started.value ? t("The start date is your first reading day. Pick another one to change it.") : "";
  const save = async () => {
    const changedStart = started.value !== (auto ? firstReadDay(entry) : dayOf(entry.started_at));
    const startValue = changedStart ? started.value : auto ? "" : dayOf(entry.started_at);
    try {
      await call("set_game_dates", { key, started: startValue, finished: finished.value });
      toast("Dates saved");
    } catch {
      renderDates(entry);
    }
  };
  started.onchange = save;
  finished.onchange = save;
}

function renderPrivacy(value) {
  part("privacy-help").textContent = t(PRIVACY_HELP[value] || "");
  choose(part("privacy"), value, async (picked) => {
    await call("update_game", { key, fields: { privacy: picked } });
    game.entry.privacy = picked;
    renderPrivacy(picked);
    renderSite(game.entry);
  });
}

function siteOf(entry) {
  if (entry.site === "shown" || entry.site === "hidden") {
    return entry.site;
  }
  return ["private", "off"].includes(entry.privacy) ? "hidden" : "shown";
}

function renderSite(entry) {
  const value = siteOf(entry);
  part("site-help").textContent = t(SITE_HELP[value]);
  choose(part("site"), value, async (picked) => {
    await call("update_game", { key, fields: { site: picked } });
    entry.site = picked;
    renderSite(entry);
  });
}

function voteLabel(vote) {
  return vote ? String(vote / 10) : "No rating";
}

function renderVote(entry) {
  const canRate = game.has_token && !!entry.vndb_id;
  const select = part("vote");
  const current = entry.vndb_vote || 0;

  const choices = VOTES.includes(current)
    ? VOTES
    : [...VOTES, current].sort((a, b) => (a && b ? b - a : a - b));
  select.replaceChildren(
    ...choices.map((v) => el("option", { value: v, selected: v === current }, voteLabel(v))),
  );
  select.disabled = !canRate;

  let note;
  if (!game.has_token) {
    note = "Add your VNDB token in Settings to rate it and sync its status to your VNDB list.";
  } else if (!entry.vndb_id) {
    note = "Confirm the VNDB match above to rate it and sync it to your VNDB list.";
  } else if (game.vndb_sync) {
    note = "Status and rating are sent to your VNDB list.";
  } else {
    note =
      "The rating is sent to your VNDB list. Turn on list sync in Settings for the status too.";
  }
  part("vndb-note").textContent = t(note);
  part("vote-state").textContent = "";

  if (canRate) {
    refreshVote();
  }
}

async function refreshVote() {
  const forKey = key;
  part("vote-state").textContent = t("Checking VNDB…");
  try {
    const vote = await invoke("get_vote", { key: forKey });
    if (forKey === key && (vote || 0) !== (game.entry.vndb_vote || 0)) {
      game.entry.vndb_vote = vote || 0;
      renderVote(game.entry);
    }
    part("vote-state").textContent = "";
  } catch (error) {
    part("vote-state").textContent = String(error);
  }
}

async function saveVote() {
  const vote = Number(part("vote").value) || null;
  part("vote").disabled = true;
  part("vote-state").textContent = t("Saving…");
  try {
    await invoke("set_vote", { key, vote });
    game.entry.vndb_vote = vote || 0;
    part("vote-state").textContent = t("Saved on VNDB ✓");
  } catch (error) {
    part("vote-state").textContent = String(error);
    renderVote(game.entry);
  }
  part("vote").disabled = false;
}

function renderLauncher(entry) {
  const launcher = entry.launcher in LAUNCHERS ? entry.launcher : "";

  choose(part("launcher"), launcher, async (value) => {
    if (value && !toolIsSet(value) && !(await locateTool(value))) {
      part("launcher").value = launcher;
      return;
    }
    await call("update_game", { key, fields: { launcher: value } });
  });

  if (!launcher) {
    part("launcher-note").textContent = t(
      "For Japanese VNs with garbled text or that won't start: Play can go through Locale Emulator or NTLEA.",
    );
  } else if (game.tool) {
    part("launcher-note").textContent = t("Play starts it through {tool}.", { tool: game.tool });
  } else {
    part("launcher-note").textContent = t("{exe} can't be found anymore — Play will ask where it is.", {
      exe: LAUNCHERS[launcher].exe,
    });
  }
}

function toolIsSet(launcher) {
  const path = launcher === "le" ? store.settings.locale_emulator_path : store.settings.ntlea_path;
  return !!path;
}

function daySeconds(day) {
  return (game.entry.daily || {})[isoDay(day)] || 0;
}

function renderStats(entry) {
  const today = midnight(new Date());
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  let week = 0;
  for (let day = monday; day <= today; day = addDays(day, 1)) {
    week += daySeconds(day);
  }

  part("total").textContent = formatPlaytime(entry.playtime_seconds || 0);
  const before = entry.before_seconds || 0;
  part("before").hidden = !before;
  part("before").replaceChildren(
    ...(before
      ? [
          t("incl. {time} before Shiori", { time: shortDuration(before) }),
          " · ",
          el("button", { class: "link", onclick: removeBeforeTime }, t("Remove")),
        ]
      : []),
  );
  part("week").textContent = week ? t("{time} this week", { time: shortDuration(week) }) : "";
  part("sessions").textContent = entry.sessions || "—";
  const last = lastPlayed(entry.last_played);
  part("last").textContent = last ? t("Last read {when}", { when: last }) : "";
  part("today").textContent = formatPlaytime(daySeconds(today));
  const streak = streakOf(today);
  part("streak").textContent = streak > 1 ? t("{days} days in a row", { days: streak }) : "";
}

function readingSpeed(entry) {
  let chars = 0;
  let seconds = 0;
  for (const [day, count] of Object.entries(entry.chars_daily || {})) {
    const time = (entry.daily || {})[day] || 0;
    if (count > 0 && time > 0) {
      chars += count;
      seconds += time;
    }
  }
  return seconds >= 600 ? Math.round((chars / seconds) * 3600) : 0;
}

function renderChars(entry) {
  const total = entry.chars || 0;
  const on = !!store.settings.chars_enabled;
  const numbers = new Intl.NumberFormat(language);
  part("chars-stat").hidden = !total && !on;
  part("chars").textContent = numbers.format(total);
  const today = (entry.chars_daily || {})[isoDay(new Date())] || 0;
  part("chars-today").textContent = t("{count} today", { count: numbers.format(today) });
  const speed = readingSpeed(entry);
  part("speed-stat").hidden = !speed;
  part("speed").textContent = numbers.format(speed);
}

function streakOf(today) {
  let day = daySeconds(today) > 0 ? today : addDays(today, -1);
  let streak = 0;
  while (daySeconds(day) > 0) {
    streak += 1;
    day = addDays(day, -1);
  }
  return streak;
}

function renderRecent(entry) {
  const today = midnight(new Date());
  const days = Object.entries(entry.daily || {})
    .filter(([, seconds]) => seconds > 0)
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 7);
  const biggest = Math.max(1, ...days.map(([, seconds]) => seconds));
  part("recent").replaceChildren(
    ...(days.length
      ? days.map(([day, seconds]) =>
          el(
            "div",
            { class: "recent-day" },
            el("b", {}, weekdayDate(parseDay(day), today)),
            el("span", { class: "day-bar" }, el("i", { style: { width: `${(seconds / biggest) * 100}%` } })),
            el("span", { class: "muted" }, formatPlaytime(seconds)),
          ),
        )
      : [el("div", { class: "muted small-text" }, "Your reading days show up here.")]),
  );
}

async function removeBeforeTime() {
  const sure = await ask(
    t("Remove time before Shiori?"),
    t("Only the time Shiori tracked stays in Total read."),
    { yes: t("Remove") },
  );
  if (!sure) {
    return;
  }
  await call("remove_before_time", { key });
  setTimeout(load, 300);
}

function renderDuplicates() {
  const releaseId = game.entry.vndb_release_id;
  const other = releaseId
    ? game.duplicates.find((candidate) =>
        candidate.vndb_id === game.entry.vndb_id && candidate.vndb_release_id === releaseId)
    : game.duplicates[0];
  part("dupe").hidden = !other;
  if (part("dupe").hidden) {
    return;
  }
  part("dupe-release").hidden = false;
  part("dupe-text").textContent = t("Looks like the same game as “{name}” ({time} read).", {
    name: other.name,
    time: formatPlaytime(other.playtime),
  });
  part("dupe-merge").onclick = () => mergeWith(other);
  part("dupe-release").onclick = () => show("cover", { key, back: "game", chooseRelease: true });
}

async function mergeWith(other) {
  const keepThis = (game.entry.playtime_seconds || 0) >= other.playtime;
  const [from, into, name] = keepThis
    ? [other.key, key, game.name]
    : [key, other.key, other.name];

  const sure = await ask(
    "Merge these entries?",
    t("Time read, history, sessions and screenshots are combined into “{name}”. This can't be undone.", {
      name,
    }),
    { yes: "Merge" },
  );
  if (!sure) {
    return;
  }
  await call("merge_games", { from, into });
  toast(t("Merged into {name}", { name }));
  show("game", { key: into });
}

async function renderProgress(entry) {
  const shownKey = key;
  const vnId = entry.vndb_id || entry.matched_vndb_id;
  const minutes = vnId ? await invoke("vn_length", { vnId }).catch(() => 0) : 0;
  if (shownKey !== key) {
    return;
  }

  const percent = readingProgress(entry.playtime_seconds, minutes);
  part("progress").hidden = percent === null;
  if (percent === null) {
    return;
  }
  part("progress-ring").style.setProperty("--p", Math.min(percent, 100));
  part("progress-percent").textContent = `${percent}%`;
  const left = minutes * 60 - (entry.playtime_seconds || 0);
  part("progress-left").textContent =
    left > 0 ? t("About {time} left", { time: shortDuration(left) }) : t("Past the average");
  part("progress-text").textContent = t("Compared with ~{length} on VNDB", { length: lengthText(minutes).replace("~", "") });
}

function dailyPoints(today) {
  const points = [];
  for (let back = 29; back >= 0; back--) {
    const day = addDays(today, -back);
    points.push({ day, seconds: daySeconds(day), tip: weekdayDate(day, today) });
  }
  return points;
}

function weeklyPoints(today) {
  const thisMonday = addDays(today, -((today.getDay() + 6) % 7));
  const points = [];
  for (let back = 11; back >= 0; back--) {
    const monday = addDays(thisMonday, -7 * back);
    let seconds = 0;
    for (let i = 0; i < 7; i++) {
      const day = addDays(monday, i);
      if (day <= today) {
        seconds += daySeconds(day);
      }
    }
    points.push({ day: monday, seconds, tip: t("Week of {date}", { date: shortDate(monday, today) }) });
  }
  return points;
}

function renderChart() {
  segmented(part("range"), range, (value) => {
    range = value;
    renderChart();
  });

  const today = midnight(new Date());
  const points = range === "weeks" ? weeklyPoints(today) : dailyPoints(today);

  const every = range === "weeks" ? 3 : 7;
  for (const [i, point] of points.entries()) {
    point.axis = (points.length - 1 - i) % every === 0 ? shortDate(point.day, today) : "";
  }
  drawChart(part("chart"), points);

  const days = Object.keys(game.entry.daily || {}).sort();
  part("history-note").textContent = days.length
    ? t("History since {date}. Time read before that only counts in the total.", {
        date: shortDate(parseDay(days[0]), today),
      })
    : t("History fills in as you read — time read before it was tracked only counts in the total.");
}

function timeInputs(seconds) {
  const hours = el("input", { type: "number", min: 0, value: Math.floor(seconds / 3600) });
  const minutes = el("input", { type: "number", min: 0, max: 59, value: Math.floor((seconds % 3600) / 60) });
  const read = () => {
    const h = Number(hours.value || 0);
    const m = Number(minutes.value || 0);
    return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && m >= 0 ? h * 3600 + m * 60 : null;
  };
  const write = (value) => {
    hours.value = Math.floor(value / 3600);
    minutes.value = Math.floor((value % 3600) / 60);
  };
  return { hours, minutes, read, write };
}

function dayRow(day, before, biggest, onChange) {
  const time = timeInputs(before);
  const fill = el("i");
  const row = { day, before, after: before };
  const paint = () => {
    fill.style.width = `${Math.min(100, (row.after / biggest) * 100)}%`;
    row.node.classList.toggle("cut", row.after === 0);
  };
  const refresh = () => {
    const typed = time.read();
    const same = typed === null || Math.floor(typed / 60) === Math.floor(before / 60);
    row.after = same ? before : Math.min(typed, 24 * 3600);
    paint();
    onChange();
  };
  row.set = (seconds) => {
    time.write(seconds);
    refresh();
  };
  const remove = el("button", { class: "btn secondary small", title: "Remove this day" }, "✕");
  remove.onclick = () => row.set(0);
  time.hours.oninput = refresh;
  time.minutes.oninput = refresh;
  row.node = el(
    "div",
    { class: "day-row" },
    el("span", { class: "day-date" }, weekdayDate(parseDay(day), new Date())),
    el("span", { class: "day-bar" }, fill),
    el("div", { class: "row day-time" }, time.hours, "h", time.minutes, "min"),
    remove,
  );
  paint();
  return row;
}

function dayEditor(onChange) {
  const days = Object.entries(game.entry.daily || {})
    .filter(([, seconds]) => seconds > 0)
    .sort((a, b) => b[1] - a[1]);
  const biggest = Math.max(days[0]?.[1] || 0, 3600);
  const rows = days.map(([day, seconds]) => dayRow(day, seconds, biggest, onChange));
  const list = el("div", { class: "day-list" }, rows.map((row) => row.node));

  const today = isoDay(new Date());
  const date = el("input", { type: "date", max: today, value: today });
  const time = timeInputs(0);
  const add = el("button", { class: "btn secondary small" }, "Add");
  add.onclick = () => {
    const seconds = time.read();
    if (!date.value || date.value > today || !seconds) {
      toast("Pick a day and the time you read.", { error: true });
      return;
    }
    let row = rows.find((known) => known.day === date.value);
    if (!row) {
      row = dayRow(date.value, 0, biggest, onChange);
      rows.unshift(row);
      list.prepend(row.node);
    }
    row.set(row.after + seconds);
    row.node.scrollIntoView({ block: "nearest" });
    time.write(0);
  };

  const node = el(
    "div",
    { class: "day-edit" },
    el("h4", {}, "By day"),
    el(
      "p",
      { class: "muted small-text" },
      "Biggest days first. Lower a day if time was counted while you weren't reading, like when the PC was asleep.",
    ),
    el("div", { class: "day-add" }, date, el("div", { class: "row day-time" }, time.hours, "h", time.minutes, "min"), add),
    list,
  );
  return { node, rows };
}

async function editTotal() {
  const seconds = game.entry.playtime_seconds || 0;
  const total = timeInputs(seconds);
  let totalTouched = false;
  total.hours.oninput = total.minutes.oninput = () => (totalTouched = true);
  const change = () => editor.rows.reduce((sum, row) => sum + row.after - row.before, 0);
  const editor = dayEditor(() => {
    if (!totalTouched) {
      total.write(Math.max(0, seconds + change()));
    }
  });

  const answer = await openDialog({
    title: "Total read",
    width: 620,
    body: el(
      "div",
      { style: { display: "grid", gap: "12px" } },
      el("div", { class: "row" }, total.hours, "h", total.minutes, "min"),
      el("p", { class: "muted small-text" }, "Time read before the app tracked it, or a correction."),
      editor.node,
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Save", value: "save" },
    ],
    onOpen: (finish) => {
      total.hours.select();
      for (const input of [total.hours, total.minutes]) {
        input.onkeydown = (event) => {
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

  const wanted = total.read();
  if (wanted === null) {
    toast("Enter whole numbers of hours and minutes.", { error: true });
    return;
  }
  const changed = editor.rows.filter((row) => row.after !== row.before);
  if (changed.length) {
    await call("set_play_days", { key, days: Object.fromEntries(changed.map((row) => [row.day, row.after])) });
  }
  if (wanted !== Math.max(0, seconds + change())) {
    await call("set_playtime", { key, seconds: wanted });
  }
  setTimeout(load, 400);
}

function renderCollections(entry) {
  const mine = entry.collections || [];
  const chips = collectionList().map((collection) => {
    const on = mine.includes(collection.id);
    const chip = el("button", { class: `chip${on ? " accent" : ""}`, title: on ? "Remove from this collection" : "Add to this collection" }, on ? `✓ ${collection.name}` : collection.name);
    chip.onclick = () =>
      call("set_game_collections", {
        key,
        ids: on ? mine.filter((id) => id !== collection.id) : [...mine, collection.id],
      });
    return chip;
  });
  const add = el("button", { class: "chip quiet" }, "+ New collection");
  add.onclick = async () => {
    const id = await newCollection();
    if (id) {
      await call("set_game_collections", { key, ids: [...mine, id] });
    }
  };
  part("collections").replaceChildren(...chips, add);
}

function renderShotsFolder(entry) {
  const own = (entry.screenshot_path || "").trim();
  const mine = entry.collections || [];
  const from = own ? null : collectionList().find((c) => mine.includes(c.id) && (c.folder || "").trim());
  const where = game.shots_folder;
  const source = own
    ? t("chosen for this game")
    : from
      ? t("from the {name} collection", { name: from.name })
      : t("default folder");

  const change = el("button", { class: "btn secondary small" }, "Change…");
  change.onclick = async () => {
    const path = await chooseFolder("Screenshot folder", own || where);
    if (path) {
      await call("set_game_folder", { key, folder: path });
      toast(t("Screenshots of {name} now go to {path}", { name: game.name, path }));
    }
  };
  const reset = own && el("button", { class: "btn secondary small" }, "Reset");
  if (reset) {
    reset.onclick = () => call("set_game_folder", { key, folder: "" });
  }

  part("shots-where").replaceChildren(
    el("span", { class: "muted small-text" }, t("Folder:")),
    where
      ? el("button", { class: "link small-text", title: "Open folder", onclick: () => call("open_screenshot_folder", { key }) }, where)
      : el("span", { class: "muted small-text" }, t("made at the first screenshot")),
    el("span", { class: "muted small-text" }, `(${source})`),
    el("span", { class: "grow" }),
    change,
    reset,
  );
}

async function renderShots() {
  const strip = part("shots");
  part("shot-count").textContent = game.shot_count ? String(game.shot_count) : "";
  part("all-shots").hidden = !game.shot_count;

  const hotkey = game.hotkey;
  part("shots-hint").hidden = game.shot_count > 0;
  part("shots-hint").textContent = hotkey
    ? t("Press {key} while reading to capture the game's window.", { key: hotkey })
    : t("Pick a screenshot key in Settings to capture the game's window.");

  strip.replaceChildren();
  const waiting = [];
  const next = () => {
    const job = waiting.shift();
    job?.().finally(next);
  };
  for (const path of game.shots) {
    const clip = /\.mp4$/i.test(path);
    const img = clip
      ? el("video", { muted: true, preload: "metadata", playsinline: true, src: `${fileUrl(path)}#t=0.5` })
      : el("img", { alt: "" });
    strip.append(
      el(
        "button",
        { onclick: () => show("screenshots", { key, select: path, back: "game" }) },
        img,
        clip && el("span", { class: "tile-clip" }, "▶"),
      ),
    );
    if (!clip) {
      waiting.push(() =>
        invoke("thumbnail", { path, width: 420, height: 236 })
          .then((thumb) => (img.src = fileUrl(thumb)))
          .catch(() => {}),
      );
    }
  }
  for (let worker = 0; worker < 4; worker++) {
    next();
  }
}

async function loadGuide(refresh, quiet = false) {
  const forKey = key;
  guideFor = key;
  if (!quiet) {
    guide = { loading: true };
    renderGuide();
  }
  try {
    const result = await invoke("walkthrough_get", { key: forKey, refresh });
    if (forKey !== key) {
      return;
    }
    guide = result.found ? result.walkthrough : { missing: true };
    ensureEnglish();
  } catch (error) {
    if (forKey !== key) {
      return;
    }
    guide = { error: String(error) };
  }
  renderGuide();
}

const wantsEnglish = () => store.settings.walkthrough_english !== false;

async function ensureEnglish() {
  if (!wantsEnglish() || !guide?.routes || guide.translated || translating) {
    return;
  }
  const forKey = key;
  translating = true;
  renderGuide();
  try {
    const result = await invoke("walkthrough_translate", { key: forKey });
    if (forKey === key && result.found) {
      guide = result.walkthrough;
    }
  } catch {
    if (forKey === key && guide) {
      guide.translateFailed = true;
    }
  }
  translating = false;
  if (forKey === key) {
    renderGuide();
  }
}

async function useSource(source) {
  if (guide?.source === source || translating) {
    return;
  }
  const previous = guide;
  guide = { loading: true };
  renderGuide();
  const result = await call("walkthrough_source", { key, source });
  if (result?.found) {
    guide = result.walkthrough;
    renderGuide();
    ensureEnglish();
    return;
  }
  guide = previous;
  renderGuide();
  if (result?.no_match) {
    const label = SOURCES.find((s) => s.id === source)?.label || source;
    toast(t("No walkthrough found on {site}. Search it yourself:", { site: label }));
    pickGuide(source);
  }
}

function sourcePicker() {
  return el(
    "div",
    { class: "guide-sources" },
    el("span", { class: "muted" }, "Source"),
    SOURCES.map((source) =>
      el(
        "button",
        {
          class: guide?.source === source.id ? "on" : "",
          title: source.hint,
          onclick: () => useSource(source.id),
        },
        source.label,
      ),
    ),
  );
}

async function pickGuide(source = "") {
  const result = await findWalkthrough(key, game.entry.title || game.name, source);
  if (result?.found) {
    guide = result.walkthrough;
    renderGuide();
    ensureEnglish();
  }
}

async function markGuide(id, done) {
  const result = await call("walkthrough_mark", { key, id, done });
  if (result?.found) {
    guide = result.walkthrough;
    renderGuide();
  }
}

async function pickRoute(route) {
  const result = await call("walkthrough_route", { key, route });
  if (result?.found) {
    guide = result.walkthrough;
    renderGuide();
  }
}

async function clearRoute() {
  const result = await call("walkthrough_clear", { key });
  if (result?.found) {
    guide = result.walkthrough;
    renderGuide();
  }
}

function guideNote(english) {
  if (guide.source === "community") {
    return "Written by a Shiori reader and checked by the team. Tick the choices as you make them.";
  }
  if (guide.source === "nook") {
    return "From NookGaming, in English. Tick the choices as you make them.";
  }
  if (!english) {
    return "From Seiya-Saiga, in Japanese. Tick the choices as you make them.";
  }
  if (translating) {
    return "Translating to English…";
  }
  if (guide.translateFailed && !guide.translated) {
    return "Couldn't translate it, so it stays in Japanese. Try again later.";
  }
  return "From Seiya-Saiga, translated by Google. Hover a line to see the Japanese.";
}

function renderGuide() {
  const box = part("guide");
  const spoilers = !!store.settings.walkthrough_spoilers;
  const english = wantsEnglish();
  part("guide-spoilers").checked = spoilers;
  part("guide-english").checked = english;
  part("guide-count").textContent = "";
  const found = guide && guide.routes;
  part("guide-overlay").hidden = !found;
  part("guide-spoilers").parentElement.hidden = !found;
  part("guide-english").parentElement.hidden =
    !found || guide.source === "nook" || guide.source === "community";

  if (!guide || guide.loading) {
    box.replaceChildren(el("div", { class: "hint-text" }, "Looking for a walkthrough…"));
    return;
  }
  if (guide.error || guide.missing) {
    box.replaceChildren(
      el(
        "div",
        { class: "guide-empty" },
        el(
          "span",
          { class: "hint-text" },
          guide.error ? "Couldn't load the walkthrough. Check your connection." : "No walkthrough found for this VN.",
        ),
        el(
          "div",
          { class: "row" },
          guide.error && el("button", { class: "btn secondary small", onclick: () => loadGuide(false) }, "Try again"),
          el("button", { class: "btn secondary small", onclick: () => pickGuide() }, "Find it…"),
        ),
      ),
      sourcePicker(),
    );
    return;
  }

  const count = choiceCount(guide);
  part("guide-count").textContent = count.total ? `${count.done}/${count.total}` : "";
  const next = nextChoice(guide);

  const tabs = el(
    "div",
    { class: "guide-tabs" },
    guide.routes.map((route, i) =>
      el(
        "button",
        { class: i === guide.route ? "on" : "", onclick: () => i !== guide.route && pickRoute(i) },
        secret("span", {}, say(guide, route.name, english), !spoilers && i !== guide.route),
      ),
    ),
  );
  const route = guide.routes[guide.route];
  const steps = el(
    "div",
    { class: "guide-steps" },
    route.steps.map((_, i) =>
      stepRow(guide, guide.route, i, {
        spoilers,
        english,
        onMark: markGuide,
        current: i === next,
      }),
    ),
  );
  const footer = el(
    "div",
    { class: "guide-footer" },
    el(
      "button",
      { class: "link", onclick: () => call("open_url", { url: guide.url }) },
      raw(
        "span",
        {},
        `${SOURCES.find((s) => s.id === guide.source)?.label || "Seiya-Saiga"} · ${guide.title}`,
      ),
    ),
    el(
      "div",
      { class: "row" },
      count.done > 0 && el("button", { class: "btn secondary small", onclick: clearRoute }, "Untick this route"),
      el("button", { class: "btn secondary small", onclick: () => pickGuide(guide.source) }, "Wrong game?"),
      el("button", { class: "btn secondary small", onclick: () => loadGuide(true) }, "Refresh"),
    ),
  );
  const scroll = steps.scrollTop;
  const sameRoute = box.dataset.route === String(guide.route);
  box.dataset.route = String(guide.route);
  box.replaceChildren(
    ...[
      el("div", { class: "guide-head" }, el("p", { class: "hint-text" }, guideNote(english)), sourcePicker()),
      tabs,
      routeArt(route),
      steps,
      footer,
    ].filter(Boolean),
  );
  const old = sameRoute ? lastScroll : null;
  if (old !== null) {
    steps.scrollTop = old;
  } else {
    const current = steps.querySelector(".current");
    steps.scrollTop = current ? Math.max(0, current.offsetTop - steps.offsetTop - 60) : scroll;
  }
  steps.onscroll = () => (lastScroll = steps.scrollTop);
  lastScroll = steps.scrollTop;
}

register({
  id: "game",
  nav: "library",
  build,
  show: showPage,
  onKey: (event) => event.key === "Escape" && show("library"),
});
