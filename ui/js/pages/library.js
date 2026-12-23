import { $, el, html, template } from "../dom.js";
import {
  addDays,
  capitalize,
  formatPlaytime,
  isoDay,
  lastPlayed,
  midnight,
  parseDay,
  plural,
} from "../format.js";
import { register, show } from "../router.js";
import { store, subscribe, update } from "../store.js";
import { call, confirmButton, nameMatches, openDialog, segmented, setCover, toast } from "../ui.js";
import { playGame } from "../components/play.js";
import { drawHeatmap } from "../components/heatmap.js";
import { chooseFolder, collectionById, collectionList, newCollection, askName, pickGames } from "../components/collections.js";
import { t } from "../i18n.js";

const TEMPLATE = await template("library");

const SORTERS = {
  most: (a, b) => b.playtime - a.playtime,
  recent: (a, b) => b.last_played - a.last_played,
  az: (a, b) => a.name.localeCompare(b.name),
  release: (a, b) => b.released.localeCompare(a.released),
};

const yearOf = (game) => (/^\d{4}/.test(game.released) ? game.released.slice(0, 4) : "");

const SHELVES = [
  ["playing", "Reading"],
  ["finished", "Finished"],
  ["stalled", "Stalled"],
  ["dropped", "Dropped"],
  ["planned", "Plan to read"],
  ["", "No status"],
];

const VIEWS = {
  list: (shown, most) => shown.map((game) => row(game, most)),
  grid: (shown) => shown.map(tile),
  compact: (shown) => [compactHead(), ...shown.map(line)],
  shelves: (shown) => shelves(shown),
  years: (shown) => yearShelves(shown),
};

let root;
let games = [];
let datesInFlight = false;
let datesFailed = false;
let archiveOpen = false;

const part = (id) => $(`[data-id="${id}"]`, root);

function build(container) {
  root = container;
  root.append(html(TEMPLATE));

  part("filter").oninput = render;
  part("status").onchange = render;
  part("wishlist").onclick = () => show("vndb-lists");
  part("add-vn").onclick = addVn;
  part("goals-edit").onclick = editGoals;
  part("goals-add").onclick = editGoals;
  part("activity-hide").onclick = () => {
    update("settings", { ...store.settings, library_show_activity: false });
    call("update_settings", { changes: { library_show_activity: false } });
    toast("Hidden. You can show it again in Settings → Library.");
  };
  part("reverse").onclick = () => {
    store.settings.library_sort_reverse = !store.settings.library_sort_reverse;
    render();
    call("update_settings", { changes: { library_sort_reverse: store.settings.library_sort_reverse } });
  };

  part("view-button").onclick = () => (part("view-list").hidden = !part("view-list").hidden);
  for (const item of part("view-list").children) {
    item.onclick = () => {
      part("view-list").hidden = true;
      call("update_settings", { changes: { library_view: item.dataset.v } });
    };
  }
  document.addEventListener("click", (event) => {
    if (!part("view-menu").contains(event.target)) {
      part("view-list").hidden = true;
    }
  });

  subscribe("library", () => root.classList.contains("active") && load());
  subscribe("settings", () => root.classList.contains("active") && load());

  let shownKey = playingKey();
  subscribe("snapshot", () => {
    if (playingKey() !== shownKey) {
      shownKey = playingKey();
      if (root.classList.contains("active") && games.length) {
        render();
      }
    }
  });
}

async function load() {
  games = await call("get_library");
  render();
  renderActivity();
  renderGoals();
}

const GOALS = [
  { key: "goal_year_hours", label: "Hours this year", unit: "hours" },
  { key: "goal_month_hours", label: "Hours this month", unit: "hours" },
  { key: "goal_year_finished", label: "VNs finished this year", unit: "vns" },
];

function goalProgress(goal, now) {
  const year = String(now.getFullYear());
  const month = `${year}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  if (goal.unit === "vns") {
    return games.filter(
      (game) => game.status === "finished" && game.finished_at > 0 && new Date(game.finished_at * 1000).getFullYear() === now.getFullYear(),
    ).length;
  }
  const prefix = goal.key === "goal_year_hours" ? `${year}-` : `${month}-`;
  let seconds = 0;
  for (const game of games) {
    for (const [day, time] of Object.entries(game.daily || {})) {
      if (day.startsWith(prefix)) {
        seconds += time;
      }
    }
  }
  return seconds / 3600;
}

function periodDone(goal, now) {
  if (goal.key === "goal_month_hours") {
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return (now.getDate() - 1 + now.getHours() / 24) / days;
  }
  const start = new Date(now.getFullYear(), 0, 1);
  const end = new Date(now.getFullYear() + 1, 0, 1);
  return (now - start) / (end - start);
}

function goalRow(goal, target, now) {
  const done = goalProgress(goal, now);
  const expected = target * periodDone(goal, now);
  const shown = String(Math.floor(done));
  const unit = goal.unit === "vns" ? "" : " h";
  let pace;
  if (done >= target) {
    pace = el("span", { class: "goal-pace ahead" }, t("Done!"));
  } else if (done >= expected) {
    pace = el("span", { class: "goal-pace ahead" }, t("On track"));
  } else {
    const behind = Math.ceil(expected - done);
    pace = el(
      "span",
      { class: "goal-pace behind" },
      goal.unit === "vns" ? t("{count} behind", { count: behind }) : t("{count} h behind", { count: behind }),
    );
  }
  return el(
    "div",
    { class: "goal-row" },
    el("span", { class: "goal-name" }, goal.label),
    el("span", { class: "goal-bar" }, el("i", { style: { width: `${Math.min(100, (done / target) * 100)}%` } })),
    el("span", { class: "goal-value" }, `${shown} / ${target}${unit}`),
    pace,
  );
}

function renderGoals() {
  const now = new Date();
  const set = GOALS.filter((goal) => Number(store.settings[goal.key]) > 0);
  part("goals").hidden = !set.length;
  part("goals-add").hidden = !!set.length;
  part("goal-rows").replaceChildren(...set.map((goal) => goalRow(goal, Number(store.settings[goal.key]), now)));
}

async function editGoals() {
  const inputs = GOALS.map((goal) =>
    el("input", { type: "number", min: 0, max: 100000, value: Number(store.settings[goal.key]) || 0 }),
  );
  const answer = await openDialog({
    title: "Reading goals",
    body: el(
      "div",
      { class: "goal-edit" },
      ...GOALS.map((goal, i) => el("label", { class: "goal-field" }, el("span", {}, goal.label), inputs[i])),
      el("p", { class: "muted small-text" }, "Leave a goal at 0 to hide it."),
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Save", value: "save" },
    ],
  });
  if (!answer) {
    return;
  }
  const changes = Object.fromEntries(
    GOALS.map((goal, i) => [goal.key, Math.max(0, Math.floor(Number(inputs[i].value) || 0))]),
  );
  update("settings", { ...store.settings, ...changes });
  await call("update_settings", { changes });
  renderGoals();
}

function showLibrary() {
  datesFailed = false;
  return load();
}

function readingDays() {
  const days = {};
  for (const game of games) {
    for (const [day, seconds] of Object.entries(game.daily || {})) {
      if (seconds > 0) {
        days[day] ??= { seconds: 0, names: [] };
        days[day].seconds += seconds;
        days[day].names.push(game.name);
      }
    }
  }
  return days;
}

function milestones() {
  const marks = {};
  const add = (day, kind, name) => {
    marks[day] ??= { started: [], finished: [] };
    marks[day][kind].push(name);
  };
  for (const game of games) {
    const read = Object.entries(game.daily || {}).filter(([, seconds]) => seconds > 0).map(([day]) => day);
    if (game.started_at > 0) {
      add(isoDay(new Date(game.started_at * 1000)), "started", game.name);
    } else if (read.length) {
      add(read.sort()[0], "started", game.name);
    }
    if (game.status === "finished" && game.finished_at > 0) {
      add(isoDay(new Date(game.finished_at * 1000)), "finished", game.name);
    }
  }
  return marks;
}

function streaks(days) {
  const today = midnight(new Date());
  let day = days[isoDay(today)] ? today : addDays(today, -1);
  let current = 0;
  while (days[isoDay(day)]) {
    current++;
    day = addDays(day, -1);
  }

  let longest = 0;
  let run = 0;
  let previous = "";
  for (const text of Object.keys(days).sort()) {
    run = previous && isoDay(addDays(parseDay(previous), 1)) === text ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = text;
  }
  return { current, longest };
}

function renderActivity() {
  const days = readingDays();
  const yearAgo = isoDay(addDays(new Date(), -365));
  const lastYear = Object.keys(days).filter((day) => day > yearAgo).length;

  const shown = lastYear && store.settings.library_show_activity !== false;
  part("activity").hidden = !shown;
  if (!shown) {
    return;
  }

  const { current, longest } = streaks(days);
  part("streaks").textContent = [
    t("{days} in the last year", { days: plural(lastYear, "day") }),
    current && t("streak: {days}", { days: plural(current, "day") }),
    t("best: {days}", { days: plural(longest, "day") }),
  ]
    .filter(Boolean)
    .join("  ·  ");
  drawHeatmap(part("heatmap"), days, milestones());
}

function weekSeconds(daily) {
  const today = midnight(new Date());
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  let total = 0;
  for (let day = monday; day <= today; day = addDays(day, 1)) {
    total += daily[isoDay(day)] || 0;
  }
  return total;
}

function activeCollection() {
  const id = store.settings.library_collection || "";
  return collectionById(id) || null;
}

function pickCollection(id) {
  archiveOpen = false;
  store.settings.library_collection = id;
  render();
  call("update_settings", { changes: { library_collection: id } });
}

const inCollection = (collection) => (game) => !collection || (game.collections || []).includes(collection.id);

function openArchive() {
  archiveOpen = true;
  render();
}

function renderCollections(active, kept, archived) {
  const list = collectionList();
  const chip = (id, label, count) => {
    const button = el(
      "button",
      { class: `chip coll-chip${!archiveOpen && (active?.id || "") === id ? " accent" : ""}` },
      label,
      el("span", { class: "coll-count" }, String(count)),
    );
    button.onclick = () => pickCollection(id);
    return button;
  };
  const add = el("button", { class: "chip quiet coll-add" }, "+ New collection");
  add.onclick = async () => {
    const id = await newCollection();
    if (id) {
      pickCollection(id);
    }
  };
  const archive = el(
    "button",
    { class: `chip coll-chip coll-archive${archiveOpen ? " accent" : ""}`, title: "Games you put away: their time stays on your profile" },
    "Archived",
    el("span", { class: "coll-count" }, String(archived.length)),
  );
  archive.onclick = openArchive;
  part("collections").replaceChildren(
    ...[
      chip("", t("All games"), kept.length),
      ...list.map((c) => chip(c.id, c.name, kept.filter(inCollection(c)).length)),
      add,
      (archived.length || archiveOpen) && archive,
    ].filter(Boolean),
  );
  renderCollectionInfo(archiveOpen ? null : active, list);
}

function renderCollectionInfo(active, list) {
  const box = part("coll-info");
  box.hidden = !active;
  if (!active) {
    box.replaceChildren();
    return;
  }
  const button = (label, action, kind = "") => {
    const node = el("button", { class: `coll-act ${kind}` }, label);
    node.onclick = action;
    return node;
  };
  const dot = () => el("span", { class: "coll-dot", "aria-hidden": "true" }, "·");
  const position = list.findIndex((c) => c.id === active.id);
  const move = (by) => () => call("move_collection", { id: active.id, to: position + by });
  const remove = el("button", { class: "coll-act danger" });
  confirmButton(remove, "Delete", async () => {
    await call("delete_collection", { id: active.id });
    pickCollection("");
    toast(t("{name} was deleted. The games are still in your library.", { name: active.name }));
  });

  const folderButton = button(
    `${t("Screenshots:")} ${active.folder ? active.folder.split(/[\/]/).filter(Boolean).pop() : t("Default folder")}`,
    async () => {
      const path = await chooseFolder("Screenshot folder", active.folder);
      if (path) {
        await call("set_collection_folder", { id: active.id, folder: path });
        toast(t("Screenshots of {name} now go to {path}", { name: active.name, path }));
      }
    },
  );
  folderButton.title = active.folder || t("Screenshot folder…");
  const folderExtras = active.folder
    ? [
        button("Open folder", () => call("open_path", { path: active.folder })),
        button("Use the default folder", () => call("set_collection_folder", { id: active.id, folder: "" })),
      ]
    : [];

  const arrow = (label, title, by) => {
    const node = button(label, move(by), "arrow");
    node.title = t(title);
    return node;
  };
  const arrows = [
    position > 0 && arrow("‹", "Move left", -1),
    position < list.length - 1 && arrow("›", "Move right", 1),
  ].filter(Boolean);
  box.replaceChildren(
    button("Add or remove games", async () => {
      await pickGames(active, games);
    }, "main"),
    dot(),
    button("Rename", async () => {
      const name = await askName(t("Rename collection"), active.name);
      if (name && name !== active.name) {
        await call("save_collection", { id: active.id, name });
      }
    }),
    dot(),
    folderButton,
    ...folderExtras,
    ...(arrows.length ? [dot(), ...arrows] : []),
    dot(),
    remove,
  );
}

function render() {
  const sort = SORTERS[store.settings.library_sort] ? store.settings.library_sort : "most";
  segmented(part("sort"), sort, (value) => {
    store.settings.library_sort = value;
    render();
    call("update_settings", { changes: { library_sort: value } });
  });
  const view = VIEWS[store.settings.library_view] ? store.settings.library_view : "list";
  for (const item of part("view-list").children) {
    item.classList.toggle("on", item.dataset.v === view);
    if (item.dataset.v === view) {
      part("view-label").textContent = item.textContent;
    }
  }

  const reverse = !!store.settings.library_sort_reverse;
  part("reverse").textContent = reverse ? "↑" : "↓";
  if (!datesInFlight && !datesFailed && (sort === "release" || view === "years") && games.some((game) => game.release_date_pending)) {
    datesInFlight = true;
    call("fill_release_dates").then(() => {
      datesInFlight = false;
      load();
    }, () => {
      datesInFlight = false;
      datesFailed = true;
    });
  }

  const active = activeCollection();
  const kept = games.filter((game) => !game.archived);
  const archived = games.filter((game) => game.archived);
  if (archiveOpen && !archived.length) {
    archiveOpen = false;
  }
  renderCollections(active, kept, archived);
  const pool = archiveOpen ? archived : kept.filter(inCollection(active));

  const filter = part("filter").value.trim().toLowerCase();
  const status = part("status").value;
  const shown = pool
    .filter((game) => !filter || nameMatches(game, filter))
    .filter((game) => !status || game.status === status)
    .sort(SORTERS[sort]);
  if (reverse) {
    shown.reverse();
  }
  if (sort === "release") {
    shown.sort((a, b) => !yearOf(a) - !yearOf(b));
  }

  const total = pool.reduce((sum, game) => sum + game.playtime, 0);
  const week = pool.reduce((sum, game) => sum + weekSeconds(game.daily), 0);
  part("summary").textContent = [
    plural(pool.length, "game"),
    t("{time} read in total", { time: formatPlaytime(total) }),
    t("{time} this week", { time: formatPlaytime(week) }),
  ].join("  ·  ");

  if (!shown.length) {
    const message = archiveOpen
      ? t("Nothing matches.")
      : active && !pool.length
      ? t("Nothing in {name} yet. Use “Add or remove games”, or add a game from its page.", { name: active.name })
      : games.length
        ? t("Nothing matches.")
        : t("The VNs you read will show up here.");
    part("list").className = "lib-list";
    part("list").replaceChildren(el("div", { class: "card lib-empty" }, message));
    return;
  }

  const most = Math.max(1, ...games.map((game) => game.playtime));
  part("list").className = `lib-list view-${view}`;
  part("list").replaceChildren(...VIEWS[view](shown, most));
}

function opener(game) {
  const open = () => show("game", { key: game.key });
  return {
    role: "button",
    tabindex: "0",
    onclick: open,
    onkeydown: (event) => event.key === "Enter" && open(),
  };
}

function coverOf(game, size = "") {
  const cover = el("div", { class: `cover ${size}` });
  setCover(cover, { path: game.cover, nsfw: game.nsfw, label: game.name });
  return cover;
}

const playingKey = () => (store.snapshot?.detected ? store.snapshot.key : "");
const isPlaying = (game) => !!game.key && game.key === playingKey();

function nowBadge(game) {
  return isPlaying(game) && el("span", { class: "now-badge" }, t("Now reading"));
}

function readText(game) {
  if (game.playtime || !game.from_vndb) {
    return t("{time} read", { time: formatPlaytime(game.playtime) });
  }
  return game.by_hand ? t("Added by you") : t("From your VNDB list");
}

async function addVn() {
  let status = "finished";
  const seg = el(
    "div",
    { class: "seg" },
    ...SHELVES.map(([value, label]) => el("button", { "data-v": value }, label)),
  );
  const pickStatus = (value) => {
    status = value;
    segmented(seg, status, pickStatus);
  };
  pickStatus(status);

  const query = el("input", { type: "search", class: "wide", placeholder: "Title or VNDB id (v1234)…" });
  const note = el("div", { class: "muted small-text" });
  const results = el("div", { class: "add-vn-results" });

  const add = async (vn, button) => {
    button.disabled = true;
    try {
      const key = await call("add_vn", {
        vnId: vn.id,
        title: vn.title,
        imageUrl: vn.image_url || "",
        nsfw: !!vn.nsfw,
        status,
      });
      const already = games.some((game) => game.key === key);
      button.textContent = t(already ? "Already in your library" : "Added ✓");
    } catch {
      button.disabled = false;
    }
  };

  const resultRow = (vn) => {
    const picture = el("div", { class: "cover tiny" });
    setCover(picture, { url: vn.image_url, nsfw: vn.nsfw, label: vn.title });
    const owned = games.some((game) => game.vndb_id === vn.id && !game.archived);
    const button = el("button", { class: "btn small" }, owned ? "Already in your library" : "Add");
    button.disabled = owned;
    button.onclick = () => add(vn, button);
    return el(
      "div",
      { class: "add-vn-row" },
      picture,
      el(
        "div",
        { class: "info" },
        el("div", { class: "name" }, vn.year ? `${vn.title}  (${vn.year})` : vn.title),
        vn.alt_title && el("div", { class: "muted small-text" }, vn.alt_title),
      ),
      button,
    );
  };

  let asked = 0;
  const search = async () => {
    const text = query.value.trim();
    if (!text) {
      return;
    }
    const mine = ++asked;
    note.textContent = t("Searching…");
    let found;
    try {
      found = /^v\d+$/i.test(text)
        ? [await call("get_vndb", { vnId: text.toLowerCase() })]
        : await call("search_vndb", { query: text });
    } catch {
      found = null;
    }
    if (mine !== asked) {
      return;
    }
    if (!found) {
      note.textContent = t("Search failed.");
      return;
    }
    note.textContent = found.length ? "" : t("No results — try the original (Japanese) or a shorter title.");
    results.replaceChildren(...found.map(resultRow));
  };
  let typing = 0;
  query.oninput = () => {
    clearTimeout(typing);
    const text = query.value.trim();
    if (text.length < 2) {
      asked++;
      note.textContent = "";
      results.replaceChildren();
      return;
    }
    typing = setTimeout(search, 350);
  };
  query.onkeydown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      clearTimeout(typing);
      search();
    }
  };

  await openDialog({
    title: "Add a VN",
    wide: true,
    body: el(
      "div",
      { class: "add-vn" },
      el("p", { class: "muted" }, "For VNs you read before Shiori, or that aren't on this PC anymore. If you start the game later, its time joins this entry."),
      el("div", { class: "field-label" }, "Status"),
      seg,
      el("div", { class: "row add-vn-search" }, query, el("button", { class: "btn", onclick: search }, "Search")),
      note,
      results,
    ),
    actions: [{ label: "Close", kind: "secondary", value: null }],
    onOpen: () => query.focus(),
  });
}

function statusChip(game) {
  if (!game.status) {
    return null;
  }
  const label = SHELVES.find(([status]) => status === game.status)?.[1] || capitalize(game.status);
  return el("span", { class: `status ${game.status}` }, label);
}

function notInstalled(game) {
  return game.has_path && !game.installed && el("span", { class: "status gone", title: t("The game isn't on this PC anymore") }, t("Not installed"));
}

function archiveButtons(game) {
  if (!game.archived) {
    const archive = el("button", { class: "btn secondary small", title: "Hide it from your library. Its time stays on your profile." }, "Archive");
    archive.onclick = (event) => {
      event.stopPropagation();
      setArchived(game, true);
    };
    return [archive];
  }
  const restore = el("button", { class: "btn secondary small" }, "Restore");
  restore.onclick = (event) => {
    event.stopPropagation();
    setArchived(game, false);
  };
  const remove = el("button", { class: "btn danger small" });
  confirmButton(remove, "Remove", async () => {
    await call("remove_game", { key: game.key });
    toast(t("{name} was removed (its screenshots are kept)", { name: game.name }));
  });
  return [restore, remove];
}

async function setArchived(game, on) {
  await call("update_game", { key: game.key, fields: { archived: on } });
  toast(
    on
      ? t("{name} was archived. Its time stays on your profile.", { name: game.name })
      : t("{name} is back in your library", { name: game.name }),
  );
}

function playButton(game, label = "▶  Play", kind = "") {
  const play = el("button", { class: `btn small ${kind}`, title: "Play" }, label);
  play.onclick = (event) => {
    event.stopPropagation();
    playGame(game.key);
  };
  play.hidden = !game.has_path;
  return play;
}

function row(game, most) {
  const meta = el(
    "div",
    { class: "meta" },
    nowBadge(game),
    statusChip(game),
    notInstalled(game),
    el("span", {}, readText(game)),
    game.last_played > 0 && el("span", {}, `·  ${lastPlayed(game.last_played)}`),
    game.vndb_id && el("span", {}, `·  ${game.vndb_id}`),
  );

  const bar = el(
    "div",
    { class: "bar" },
    el("i", { style: { width: `${(game.playtime / most) * 100}%` } }),
  );

  return el(
    "div",
    { class: `card lib-row${isPlaying(game) ? " now-playing" : ""}`, ...opener(game) },
    coverOf(game, "small"),
    el("div", { class: "info" }, el("div", { class: "name" }, game.name), meta, bar),
    el("div", { class: "actions" }, playButton(game), ...archiveButtons(game)),
  );
}

function tile(game) {
  return el(
    "div",
    { class: `lib-tile${isPlaying(game) ? " now-playing" : ""}`, ...opener(game) },
    el("div", { class: "tile-cover" }, coverOf(game), statusChip(game), nowBadge(game), playButton(game, "▶")),
    el("div", { class: "name" }, game.name),
    el("div", { class: "muted small-text" }, readText(game)),
  );
}

function compactHead() {
  return el(
    "div",
    { class: "lib-line head" },
    el("span"),
    el("span", {}, "Title"),
    el("span", {}, "Status"),
    el("span", {}, "Read"),
    el("span", {}, "Last played"),
    el("span"),
  );
}

function line(game) {
  return el(
    "div",
    { class: `lib-line${isPlaying(game) ? " now-playing" : ""}`, ...opener(game) },
    coverOf(game),
    el("div", { class: "name" }, game.name, nowBadge(game)),
    el("span", {}, statusChip(game) || ""),
    el(
      "span",
      { class: "muted" },
      game.from_vndb && !game.playtime ? "—" : formatPlaytime(game.playtime),
    ),
    el("span", { class: "muted" }, game.last_played > 0 ? lastPlayed(game.last_played) : "—"),
    el("span", {}, playButton(game, "▶", "secondary")),
  );
}

function shelves(shown) {
  return SHELVES.map(([status, title]) => {
    const group = shown.filter((game) => (game.status || "") === status);
    return group.length ? shelf(title, group) : null;
  }).filter(Boolean);
}

function shelf(title, group) {
  return el(
    "div",
    { class: "shelf" },
    el("div", { class: "shelf-title" }, el("b", {}, title), el("span", { class: "muted" }, String(group.length))),
    el("div", { class: "shelf-row" }, group.map(tile)),
  );
}

function yearShelves(shown) {
  const years = [...new Set(shown.map(yearOf).filter(Boolean))].sort().reverse();
  if (store.settings.library_sort_reverse) {
    years.reverse();
  }
  return [...years, ""]
    .map((year) => {
      const group = shown.filter((game) => yearOf(game) === year);
      return group.length ? shelf(year || t("Unknown year"), group) : null;
    })
    .filter(Boolean);
}

register({
  id: "library",
  build,
  show: showLibrary,
  onKey: (event) => event.key === "Escape" && (part("view-list").hidden = true),
});
