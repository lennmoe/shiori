import { $, el, html, template } from "../dom.js";
import { fullDate, plural } from "../format.js";
import { fileUrl, invoke } from "../tauri.js";
import { register, show } from "../router.js";
import { store, subscribe } from "../store.js";
import { call, flashLabel } from "../ui.js";
import { t } from "../i18n.js";
import { openClipEditor } from "../components/clip-editor.js";
import { actualHotkey } from "../components/hotkey-input.js";

const TEMPLATE = await template("screenshots");

const THUMB_W = 420;
const THUMB_H = 236;
const THUMB_WORKERS = 4;
const CHUNK = 120;
const KEEP_FULL = 5;
const SIZE_KEY = "screenshots-size";

let root;
let games = [];
let extra = null;
let allShots = [];
let shots = [];
let filterKey = "";
let index = -1;
let hotkey = "";
let backTo = null;
let backKey = "";
let boxOpen = false;
let box = null;
let viewer = null;
let loadRun = 0;
let size = Number(localStorage.getItem(SIZE_KEY)) || 220;

const thumbs = new Map();
const waiting = [];
const wanted = new Map();
let working = 0;
const full = new Map();

const part = (id) => $(`[data-id="${id}"]`, root);
const isClip = (path) => /\.mp4$/i.test(path || "");
const isEditable = (path) => /\.(mp4|png|jpe?g|webp|bmp)$/i.test(path || "");
const fileName = (path) => path.split(/[\\/]/).pop();
const shortName = (path) => fileName(path).replace(/\.[^.]+$/, "");
const view = () => (["wall", "folder"].includes(store.settings.screenshots_view) ? "wall" : "viewer");
const order = () => (store.settings.screenshots_order === "date" ? "date" : "game");

function clock(seconds) {
  const date = new Date(seconds * 1000);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function when(seconds) {
  return `${fullDate(new Date(seconds * 1000))}, ${clock(seconds)}`;
}

function formatTaken(text, fallback) {
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    return when(fallback);
  }
  return when(date.getTime() / 1000);
}

async function primeThumbs(paths) {
  const missing = paths.filter((path) => !thumbs.has(path) && !isClip(path));
  for (let i = 0; i < missing.length; i += 300) {
    const chunk = missing.slice(i, i + 300);
    const found = await invoke("cached_thumbnails", { paths: chunk, width: THUMB_W, height: THUMB_H }).catch(() => []);
    found.forEach((thumb, n) => thumb && thumbs.set(chunk[n], fileUrl(thumb)));
  }
}

function paint(media, url) {
  if (!url || media.dataset.src === url) {
    return;
  }
  media.dataset.src = url;
  if (media.tagName === "VIDEO") {
    media.addEventListener("loadeddata", () => media.classList.add("ready"), { once: true });
    media.src = url;
    return;
  }
  media.src = url;
  media
    .decode()
    .catch(() => {})
    .finally(() => media.classList.add("ready"));
}

function want(media, path) {
  if (isClip(path)) {
    paint(media, `${fileUrl(path)}#t=0.5`);
    return;
  }
  if (thumbs.has(path)) {
    paint(media, thumbs.get(path));
    return;
  }
  wanted.set(media, path);
  waiting.push(media);
  pump();
}

function pump() {
  while (working < THUMB_WORKERS && waiting.length) {
    const media = waiting.pop();
    const path = wanted.get(media);
    if (!path) {
      continue;
    }
    wanted.delete(media);
    if (thumbs.has(path)) {
      paint(media, thumbs.get(path));
      continue;
    }
    working += 1;
    invoke("thumbnail", { path, width: THUMB_W, height: THUMB_H })
      .then((thumb) => {
        thumbs.set(path, fileUrl(thumb));
        paint(media, thumbs.get(path));
      })
      .catch(() => media.classList.add("ready"))
      .finally(() => {
        working -= 1;
        pump();
      });
  }
}

function watcher(scroller, margin = "600px") {
  return new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const media = entry.target.firstElementChild;
        if (entry.isIntersecting) {
          want(media, entry.target.dataset.path);
        } else {
          wanted.delete(media);
        }
      }
    },
    { root: scroller, rootMargin: margin },
  );
}

function loadFull(path) {
  if (full.has(path)) {
    const hit = full.get(path);
    full.delete(path);
    full.set(path, hit);
    return hit;
  }
  const img = new Image();
  img.decoding = "async";
  img.draggable = false;
  img.alt = "";
  img.src = fileUrl(path);
  const ready = img.decode().then(
    () => img,
    () => img,
  );
  full.set(path, ready);
  while (full.size > KEEP_FULL) {
    full.delete(full.keys().next().value);
  }
  return ready;
}

function preloadAround(i) {
  for (const n of [i + 1, i - 1, i + 2]) {
    const shot = shots[n];
    if (shot && !isClip(shot.path)) {
      loadFull(shot.path);
    }
  }
}

function build(container) {
  root = container;
  root.append(html(TEMPLATE));

  part("back").onclick = goBack;
  for (const button of part("views").querySelectorAll("button")) {
    button.onclick = () => {
      if (view() === button.dataset.view) {
        return;
      }
      store.settings.screenshots_view = button.dataset.view;
      call("update_settings", { changes: { screenshots_view: button.dataset.view } });
      closeBox();
      render();
    };
  }
  part("game").onchange = (event) => {
    filterKey = event.target.value;
    index = -1;
    closeBox();
    render();
  };
  part("order").onchange = (event) => {
    store.settings.screenshots_order = event.target.value;
    call("update_settings", { changes: { screenshots_order: event.target.value } });
    closeBox();
    render();
  };
  part("size").value = size;
  part("size").oninput = (event) => {
    size = Number(event.target.value);
    root.style.setProperty("--shots-size", `${size}px`);
  };
  part("size").onchange = () => localStorage.setItem(SIZE_KEY, String(size));
  root.style.setProperty("--shots-size", `${size}px`);
  part("folder").onclick = () => call("open_screenshot_folder", { key: filterKey || null });

  subscribe("screenshots", () => root.classList.contains("active") && load());
}

function goBack() {
  if (backTo === "game") {
    show("game", { key: backKey });
  }
}

async function showPage({ key = "", select = null, back = null } = {}) {
  backTo = back;
  backKey = key;
  part("back").hidden = !back;
  if (filterKey !== (key || "")) {
    filterKey = key || "";
    index = -1;
  }
  closeBox();
  await load(select);
  if (select && view() === "wall") {
    const n = shots.findIndex((shot) => shot.path === select);
    if (n >= 0) {
      index = n;
      openBox(n);
    }
  }
}

async function load(keep = null) {
  const run = ++loadRun;
  const data = await call("list_screenshots", { key: filterKey || null });
  const shortcut = await actualHotkey("screenshot", data.hotkey);
  if (run !== loadRun) {
    return;
  }
  const current = keep || shots[index]?.path;
  games = data.games;
  extra = data.extra;
  hotkey = shortcut;
  const all = games.flatMap((game) =>
    game.shots.map((path, i) => ({ key: game.key, name: game.name, path, time: game.times?.[i] || 0 })),
  );
  all.sort((a, b) => b.time - a.time);
  await primeThumbs(all.slice(0, 400).map((shot) => shot.path));
  if (run !== loadRun) {
    return;
  }
  allShots = all;
  part("game").replaceChildren(
    el("option", { value: "" }, "All games"),
    ...games.map((game) => el("option", { value: game.key }, `${game.name}  (${game.shots.length})`)),
    extra && el("option", { value: extra.key }, extra.name),
  );
  const known = games.some((game) => game.key === filterKey) || extra?.key === filterKey;
  filterKey = known ? filterKey : "";
  part("game").value = filterKey;
  render(current);
  primeThumbs(all.slice(400).map((shot) => shot.path));
}

function groupsFor(list) {
  if (order() === "game" && !filterKey) {
    const byGame = new Map();
    for (const shot of list) {
      if (!byGame.has(shot.key)) {
        byGame.set(shot.key, { title: shot.name, items: [] });
      }
      byGame.get(shot.key).items.push(shot);
    }
    return [...byGame.values()];
  }
  const days = [];
  for (const shot of list) {
    const title = fullDate(new Date(shot.time * 1000));
    if (days.at(-1)?.title !== title) {
      days.push({ title, items: [] });
    }
    days.at(-1).items.push(shot);
  }
  return days;
}

function render(keepPath = null) {
  const current = view();
  for (const button of part("views").querySelectorAll("button")) {
    button.classList.toggle("on", button.dataset.view === current);
  }
  part("order").value = order();
  part("order").hidden = !!filterKey;
  part("size").hidden = current !== "wall";

  const list = allShots.filter((shot) => !filterKey || shot.key === filterKey);
  const groups = groupsFor(list);
  shots = groups.flatMap((group) => group.items);
  part("count").textContent = shots.length ? plural(shots.length, "screenshot") : "";

  const wantedPath = keepPath || shots[index]?.path;
  const found = shots.findIndex((shot) => shot.path === wantedPath);
  index = found >= 0 ? found : shots.length && current === "viewer" ? 0 : -1;

  const body = part("body");
  body.className = `shots-body shots-${current}`;
  viewer = null;
  if (!shots.length) {
    body.replaceChildren(emptyState());
    return;
  }
  if (current === "viewer") {
    viewerView(body, groups);
  } else {
    wallView(body, groups);
  }
}

function emptyState() {
  const hint = hotkey
    ? t("Press {key} while reading to capture the game's window.", { key: hotkey })
    : t("Pick a screenshot key in Settings to capture the game's window.");
  return el("div", { class: "shots-empty" }, el("b", {}, "No screenshots yet"), el("div", { class: "muted small-text" }, hint));
}

function tile(shot, i, observer) {
  const media = isClip(shot.path)
    ? el("video", { muted: true, preload: "metadata", playsinline: true, disablepictureinpicture: true })
    : el("img", { alt: "", draggable: "false", decoding: "async" });
  const node = el(
    "button",
    { class: "shots-tile", "data-path": shot.path, "data-i": i, title: shortName(shot.path) },
    media,
    isClip(shot.path) && el("span", { class: "shots-clip" }, "▶"),
    el("span", { class: "shots-tile-time" }, clock(shot.time)),
  );
  node.onclick = () => pick(i);
  node.ondblclick = () => openFile(shot);
  node.oncontextmenu = (event) => {
    event.preventDefault();
    pick(i);
    copyShot(shot, null);
  };
  observer.observe(node);
  return node;
}

function stage() {
  const low = el("img", { class: "shots-low", alt: "", draggable: "false" });
  const holder = el("div", { class: "shots-hi" });
  const node = el("div", { class: "shots-stage" }, low, holder);
  let showing = "";
  return {
    node,
    async show(shot) {
      if (!shot || showing === shot.path) {
        return;
      }
      showing = shot.path;
      if (isClip(shot.path)) {
        low.removeAttribute("src");
        holder.replaceChildren(el("video", { src: fileUrl(shot.path), controls: true, preload: "metadata", playsinline: true }));
        return;
      }
      const thumb = thumbs.get(shot.path);
      if (thumb) {
        low.src = thumb;
      } else {
        low.removeAttribute("src");
      }
      const img = await loadFull(shot.path);
      if (showing === shot.path) {
        holder.replaceChildren(img);
      }
    },
  };
}

function infoBar() {
  const title = el("b", { class: "shots-title" });
  const meta = el("div", { class: "muted small-text shots-meta" });
  const copy = el("button", { class: "btn small" }, "Copy");
  const edit = el("button", { class: "btn small secondary" }, "Edit");
  const open = el("button", { class: "btn small secondary" }, "Open");
  const reveal = el("button", { class: "btn small secondary" }, "Show in folder");
  const remove = el("button", { class: "btn small danger" }, "Delete");
  const node = el(
    "div",
    { class: "shots-info" },
    el("div", { class: "shots-info-text" }, title, meta),
    el("div", { class: "row" }, copy, edit, open, reveal, remove),
  );
  let run = 0;
  return {
    node,
    async fill(shot, i) {
      const mine = ++run;
      copy.hidden = isClip(shot.path);
      edit.hidden = !isEditable(shot.path);
      copy.onclick = () => copyShot(shot, copy);
      edit.onclick = () => editShot(shot);
      open.onclick = () => openFile(shot);
      reveal.onclick = () => call("show_in_folder", { path: shot.path });
      remove.onclick = () => removeShot(i);
      const counter = `${i + 1} / ${shots.length}`;
      title.textContent = shot.name;
      meta.textContent = [counter, when(shot.time), fileName(shot.path)].join("   ·   ");
      const info = await invoke("screenshot_info", { path: shot.path }).catch(() => null);
      if (mine !== run || !info) {
        return;
      }
      title.textContent = info.section ? `${shot.name}  ·  ${info.section}` : shot.name;
      const bits = [counter, formatTaken(info.taken, shot.time)];
      if (info.width) {
        bits.push(`${info.width}×${info.height}`);
      }
      bits.push(info.file_name || fileName(shot.path));
      meta.textContent = bits.join("   ·   ");
    },
  };
}

function arrows(node) {
  const prev = el("button", { class: "shots-arrow left", title: "Previous" }, "‹");
  const next = el("button", { class: "shots-arrow right", title: "Next" }, "›");
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  node.append(prev, next);
}

function viewerView(body, groups) {
  const view = stage();
  const info = infoBar();
  arrows(view.node);
  view.node.ondblclick = (event) => !event.target.closest("button") && shots[index] && openFile(shots[index]);
  view.node.oncontextmenu = (event) => {
    event.preventDefault();
    shots[index] && copyShot(shots[index], null);
  };

  const strip = el("div", { class: "shots-strip" });
  const observer = watcher(strip, "0px 800px");
  const tiles = [];
  let n = 0;
  for (const [g, group] of groups.entries()) {
    if (g > 0 && groups.length > 1) {
      strip.append(el("span", { class: "shots-strip-sep", title: group.title }));
    }
    for (const shot of group.items) {
      const node = tile(shot, n, observer);
      tiles.push(node);
      strip.append(node);
      n += 1;
    }
  }
  strip.onwheel = (event) => {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      strip.scrollLeft += event.deltaY;
      event.preventDefault();
    }
  };

  body.replaceChildren(el("div", { class: "shots-main" }, view.node, info.node), strip);
  viewer = {
    pick(i, smooth = true) {
      const shot = shots[i];
      if (!shot) {
        return;
      }
      strip.querySelector(".shots-tile.on")?.classList.remove("on");
      const node = tiles[i];
      node.classList.add("on");
      const left = node.offsetLeft - strip.clientWidth / 2 + node.offsetWidth / 2;
      strip.scrollTo({ left, behavior: smooth ? "smooth" : "auto" });
      view.show(shot);
      info.fill(shot, i);
      preloadAround(i);
    },
  };
  if (index >= 0) {
    viewer.pick(index, false);
  }
}

function wallView(body, groups) {
  const scroller = el("div", { class: "shots-scroll" });
  const observer = watcher(scroller);
  body.replaceChildren(scroller);
  let groupAt = 0;
  let itemAt = 0;
  let n = 0;
  let grid = null;
  const sentinel = el("div", { class: "shots-sentinel" });
  const more = () => {
    sentinel.remove();
    let made = 0;
    while (groupAt < groups.length && made < CHUNK) {
      const group = groups[groupAt];
      if (itemAt === 0) {
        scroller.append(
          el("div", { class: "shots-group" }, el("b", {}, group.title), el("span", {}, plural(group.items.length, "screenshot"))),
        );
        grid = el("div", { class: "shots-grid" });
        scroller.append(grid);
      }
      while (itemAt < group.items.length && made < CHUNK) {
        grid.append(tile(group.items[itemAt], n, observer));
        itemAt += 1;
        n += 1;
        made += 1;
      }
      if (itemAt >= group.items.length) {
        groupAt += 1;
        itemAt = 0;
      }
    }
    if (groupAt < groups.length) {
      scroller.append(sentinel);
    }
  };
  new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && more(), {
    root: scroller,
    rootMargin: "1200px",
  }).observe(sentinel);
  more();
}

function pick(i) {
  index = i;
  if (view() === "viewer") {
    viewer?.pick(i);
  } else {
    openBox(i);
  }
}

function step(delta) {
  if (!shots.length || (view() === "wall" && !boxOpen)) {
    return;
  }
  const next = Math.min(Math.max(0, index + delta), shots.length - 1);
  if (next === index) {
    return;
  }
  index = next;
  if (view() === "viewer") {
    viewer?.pick(index);
  } else if (boxOpen) {
    box?.pick(index);
  }
}

function openBox(i) {
  const node = part("box");
  const view = stage();
  const info = infoBar();
  const close = el("button", { class: "shots-close", title: "Close" }, "✕");
  close.onclick = closeBox;
  arrows(view.node);
  view.node.onclick = (event) => !event.target.closest("img, video, button") && closeBox();
  node.replaceChildren(close, view.node, info.node);
  node.hidden = false;
  requestAnimationFrame(() => node.classList.add("open"));
  boxOpen = true;
  box = {
    pick(n) {
      view.show(shots[n]);
      info.fill(shots[n], n);
      preloadAround(n);
      $(`.shots-tile[data-i="${n}"]`, part("body"))?.scrollIntoView({ block: "nearest" });
    },
  };
  box.pick(i);
}

function closeBox() {
  if (!boxOpen) {
    return;
  }
  boxOpen = false;
  const node = part("box");
  node.classList.remove("open");
  setTimeout(() => {
    if (!boxOpen) {
      node.hidden = true;
      node.replaceChildren();
    }
  }, 180);
}

async function copyShot(shot, button) {
  if (isClip(shot.path)) {
    return;
  }
  await call("copy_image_file", { path: shot.path });
  if (button) {
    flashLabel(button, "Copied", "Copy");
  }
}

function editShot(shot) {
  openClipEditor({
    path: shot.path,
    key: shot.key,
    name: shot.name,
    image: !isClip(shot.path),
    onDone: (output) => load(output),
  });
}

function openFile(shot) {
  call("open_path", { path: shot.path });
}

async function removeShot(i) {
  const shot = shots[i];
  if (!shot) {
    return;
  }
  const after = shots[i + 1]?.path || shots[i - 1]?.path || null;
  try {
    await call("delete_screenshot", { key: shot.key, path: shot.path });
  } finally {
    if (!after) {
      closeBox();
    }
    await load(after);
    if (boxOpen && after) {
      const n = shots.findIndex((item) => item.path === after);
      if (n >= 0) {
        index = n;
        box.pick(n);
      }
    }
  }
}

function onKey(event) {
  const shot = shots[index];
  const inViewer = view() === "viewer";
  const actions = {
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    ArrowUp: () => inViewer && step(-1),
    ArrowDown: () => inViewer && step(1),
    Delete: () => shot && (inViewer || boxOpen) && removeShot(index),
    Enter: () => shot && openFile(shot),
    Escape: () => (boxOpen ? closeBox() : goBack()),
  };
  if (event.ctrlKey && event.key.toLowerCase() === "c") {
    if (shot && (inViewer || boxOpen)) {
      copyShot(shot, null);
    }
  } else if (!event.ctrlKey && actions[event.key]) {
    actions[event.key]();
  } else {
    return;
  }
  event.preventDefault();
}

register({ id: "screenshots", fill: true, build, show: showPage, onKey });
