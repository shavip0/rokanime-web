"use strict";

const state = {
  favorites: new Set(),
  favoriteItems: [],
  recentSearches: [],
  current: null,
  episodesCache: {},
  quality: "auto",
  watch: {},
  player: null,
  searchSeq: 0,
  searchTimer: null,
  workerUrl: "",
  settingsOpen: false,
};

const QUALITY_KEY = "rokanime.quality";
const WATCH_KEY = "rokanime.watch.v1";
const FAVORITES_KEY = "rokanime.favorites.v1";
const RECENT_SEARCHES_KEY = "rokanime.recentSearches.v1";
const WORKER_KEY = "rokanime.worker.v1";
const WATCH_MIN_RESUME = 5;
const WATCH_DONE_PERCENT = 90;
const WATCH_SAVE_EVERY_MS = 5000;
const QUALITY_LABELS = { auto: "تلقائي", fhd: "FHD", hd: "HD", sd: "SD" };
const QUALITY_HINTS = {
  auto: "تلقائي حسب سرعة الإنترنت (يتغير ديناميكياً)",
  fhd: "أفضل جودة متاحة (FHD ثم HD ثم SD)",
  hd: "جودة عالية (HD ثم SD)",
  sd: "حجم أصغر (SD)",
};

function resolveAutoQuality() {
  const conn = typeof navigator !== "undefined" ? (navigator.connection || navigator.mozConnection || navigator.webkitConnection) : null;
  if (conn) {
    if (conn.saveData) return "sd";
    const type = String(conn.effectiveType || "").toLowerCase();
    const downlink = Number(conn.downlink) || 0;
    if (type === "slow-2g" || type === "2g" || (downlink > 0 && downlink < 2)) return "sd";
    if (type === "3g" || (downlink > 0 && downlink < 6)) return "hd";
    if (downlink >= 6 || type === "4g") return "fhd";
  }
  return "hd";
}

function effectiveQuality(override) {
  const q = override && QUALITY_LABELS[override] ? override : (state.quality || "auto");
  return q === "auto" ? resolveAutoQuality() : q;
}

const GENRES = [
  ["Action", "أكشن · Action"], ["Adventure", "مغامرات · Adventure"], ["Comedy", "كوميدي · Comedy"],
  ["Drama", "دراما · Drama"], ["Fantasy", "خيال · Fantasy"], ["Sci-Fi", "خيال علمي · Sci-Fi"],
  ["Romance", "رومانسي · Romance"], ["Ecchi", "إيتشي · Ecchi"], ["Harem", "حريم · Harem"],
  ["Isekai", "عالم مختلف (إيسيكاي) · Isekai"], ["School", "مدرسي · School"], ["Mystery", "غموض · Mystery"],
  ["Horror", "رعب · Horror"], ["Sports", "رياضي · Sports"], ["Slice of Life", "شريحة من الحياة · Slice of Life"],
  ["Supernatural", "خارق للطبيعة · Supernatural"], ["Historical", "تاريخي · Historical"],
  ["Super Power", "قوة خارقة · Super Power"], ["Military", "عسكري · Military"], ["Mecha", "ميكا · Mecha"],
  ["Shounen", "شونين · Shounen"], ["Shoujo", "شوجو · Shoujo"], ["Seinen", "سينين · Seinen"],
  ["Josei", "جوسي · Josei"], ["Psychological", "نفسي · Psychological"], ["Thriller", "تشويق · Thriller"],
  ["Music", "موسيقي · Music"], ["Gore", "دموي · Gore"], ["Martial Arts", "فنون قتالية · Martial Arts"],
  ["Space", "فضاء · Space"], ["Detective", "تحقيق · Detective"], ["Mythology", "أساطير · Mythology"],
  ["Parody", "محاكاة ساخرة · Parody"], ["Reincarnation", "إعادة بعث · Reincarnation"],
  ["Samurai", "ساموراي · Samurai"], ["Vampire", "مصاصي دماء · Vampire"], ["Time Travel", "سفر عبر الزمن · Time Travel"],
  ["Game", "ألعاب · Game"], ["Gourmet", "طعام · Gourmet"], ["Racing", "سباق · Racing"],
  ["Kids", "أطفال · Kids"], ["Demons", "شياطين · Demons"], ["Magic", "سحر · Magic"],
];

const $ = (id) => document.getElementById(id);

function fillFilters() {
  const genreSelect = $("filter-genre");
  if (genreSelect) {
    GENRES.forEach(([value, label]) => {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      genreSelect.appendChild(opt);
    });
  }
  const yearSelect = $("filter-year");
  if (yearSelect) {
    for (let y = 2026; y >= 1980; y -= 1) {
      const opt = document.createElement("option");
      opt.value = String(y);
      opt.textContent = String(y);
      yearSelect.appendChild(opt);
    }
  }
}

/* --------------------------------------------------------------- worker url */

function normaliseWorkerUrl(value) {
  let url = String(value || "").trim();
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  return url.replace(/\/+$/, "");
}

function loadWorkerUrl() {
  let fromQuery = "";
  try {
    const params = new URLSearchParams(window.location.search);
    fromQuery = normaliseWorkerUrl(params.get("worker") || "");
  } catch (error) {
    fromQuery = "";
  }
  let stored = "";
  try {
    stored = normaliseWorkerUrl(localStorage.getItem(WORKER_KEY) || "");
  } catch (error) {
    stored = "";
  }
  const sameOrigin = typeof location !== "undefined" && /^https?:$/i.test(location.protocol)
    ? normaliseWorkerUrl(location.origin)
    : "";
  state.workerUrl = fromQuery || stored || sameOrigin || "";
  const input = $("worker-url");
  if (input) input.value = state.workerUrl;
}

function setWorkerUrl(value, persist = true) {
  const clean = normaliseWorkerUrl(value);
  state.workerUrl = clean;
  if (persist) {
    try {
      localStorage.setItem(WORKER_KEY, clean);
    } catch (error) {
      /* storage may be blocked */
    }
  }
  const input = $("worker-url");
  if (input) input.value = clean;
}

function workerBase() {
  return state.workerUrl || "";
}

function workerUrl(path, params) {
  const base = workerBase();
  if (!base) throw new Error("لم يتم ضبط عنوان عامل التشغيل (Worker) في الإعدادات");
  const url = new URL(base + path);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && String(value) !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function api(path, params) {
  const url = workerUrl(path, params);
  const response = await fetch(url);
  let data = {};
  try {
    data = await response.json();
  } catch (error) {
    data = { error: "رد غير صالح من الخادم" };
  }
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

function loadQuality() {
  try {
    const saved = localStorage.getItem(QUALITY_KEY);
    if (saved && QUALITY_LABELS[saved]) state.quality = saved;
  } catch (error) {
    /* private mode */
  }
}

function setQuality(quality, quiet) {
  if (!QUALITY_LABELS[quality]) return;
  state.quality = quality;
  try {
    localStorage.setItem(QUALITY_KEY, quality);
  } catch (error) {
    /* ignore */
  }
  document.querySelectorAll("#quality-select button").forEach((button) => {
    button.classList.toggle("active", button.dataset.quality === quality);
  });
  const playerSel = $("player-quality");
  if (playerSel && playerSel.value !== quality) playerSel.value = quality;
  const note = $("quality-note");
  const autoSuffix = quality === "auto" ? ` (${QUALITY_LABELS[resolveAutoQuality()]})` : "";
  if (note) note.textContent = (QUALITY_HINTS[quality] || "") + autoSuffix;
  if (!quiet) toast(`الجودة: ${QUALITY_LABELS[quality]}${autoSuffix}`);
}

function toast(message) {
  const node = $("toast");
  if (!node) return;
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => node.classList.remove("show"), 2600);
}

function poster(url) {
  return url ? `style="background-image:url('${String(url).replace(/'/g, "%27")}')"` : "";
}

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortGenres(text) {
  if (!text) return "";
  return String(text).split(/[,·/|]+/).map((p) => p.trim()).filter(Boolean).slice(0, 3).join(" · ");
}

function hostBadges(hosts) {
  const labels = { pixeldrain: "Pixeldrain", drive: "Drive", mediafire: "MediaFire", mega: "Mega" };
  return Object.entries(labels)
    .filter(([key]) => hosts && hosts[key])
    .map(([, label]) => `<span>${label}</span>`)
    .join(" · ");
}

/* --------------------------------------------------------------- favorites */

function loadFavorites() {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    state.favoriteItems = Array.isArray(list) ? list : [];
  } catch (error) {
    state.favoriteItems = [];
  }
  state.favorites = new Set(state.favoriteItems.map((item) => item.anime_id));
}

function saveFavorites() {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(state.favoriteItems));
  } catch (error) {
    /* ignore */
  }
}

function toggleFavorite(item) {
  const isFav = state.favorites.has(item.anime_id);
  if (isFav) {
    state.favorites.delete(item.anime_id);
    state.favoriteItems = state.favoriteItems.filter((fav) => fav.anime_id !== item.anime_id);
    toast("أُزيل من المفضلة");
  } else {
    state.favorites.add(item.anime_id);
    state.favoriteItems = [
      { anime_id: item.anime_id, title: item.title || item.anime_id, thumbnail: item.thumbnail || "" },
      ...state.favoriteItems.filter((fav) => fav.anime_id !== item.anime_id),
    ];
    toast("أُضيف إلى المفضلة");
  }
  saveFavorites();
  renderFavorites();
  syncModalFavorite();
}

function syncModalFavorite() {
  const button = $("modal-fav");
  if (!button || !state.current) return;
  const isFav = state.favorites.has(state.current.anime_id);
  button.textContent = isFav ? "★ في المفضلة" : "☆ المفضلة";
  button.classList.toggle("on", isFav);
}

function renderFavorites() {
  const grid = $("favorites-grid");
  if (!grid) return;
  grid.innerHTML = "";
  state.favoriteItems.forEach((fav) => {
    grid.appendChild(
      animeCard({
        anime_id: fav.anime_id,
        title: fav.title,
        thumbnail: fav.thumbnail,
        type: "",
        episodes: "",
      })
    );
  });
  const empty = $("favorites-empty");
  if (empty) empty.classList.toggle("hidden", state.favoriteItems.length > 0);
  const count = $("favorites-count");
  if (count) count.textContent = state.favoriteItems.length ? `${state.favoriteItems.length} عنصر` : "";
}

/* ------------------------------------------------------------------ cards */

function animeCard(item) {
  const card = document.createElement("article");
  card.className = "card";
  const isFav = state.favorites.has(item.anime_id);
  const genresText = shortGenres(item.genres);
  card.innerHTML = `
    <button class="fav-btn ${isFav ? "on" : ""}" title="المفضلة">${isFav ? "★" : "☆"}</button>
    <div class="poster" ${poster(item.thumbnail)}>
      ${item.source === "animewitcher" ? `<span class="source-pill">Anime Witcher</span>` : ""}
      <div class="play-hint">${escapeHtml(item.type || "أنمي")}${item.episodes ? " · " + escapeHtml(String(item.episodes)) + " حلقة" : ""}</div>
    </div>
    <div class="body">
      <h3 class="title">${escapeHtml(item.title)}</h3>
      <div class="meta">
        ${item.score ? `<span>★ ${escapeHtml(String(item.score))}</span>` : ""}
        ${item.aired ? `<span>${escapeHtml(String(item.aired))}</span>` : ""}
      </div>
      ${genresText ? `<div class="meta genres">${escapeHtml(genresText)}</div>` : ""}
      ${item.reason ? `<div class="reason-pill" title="${escapeHtml(item.reason)}">${escapeHtml(item.reason)}</div>` : ""}
    </div>`;
  card.querySelector(".poster").addEventListener("click", () => openAnime(item));
  card.querySelector(".title").addEventListener("click", () => openAnime(item));
  card.querySelector(".fav-btn").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleFavorite(item);
  });
  return card;
}

function triggerEpisodeDownload(anime, episodeNumber, quality) {
  try {
    const href = watchUrl(anime.anime_id, episodeNumber, anime.title, true, quality);
    const a = document.createElement("a");
    a.href = href;
    a.download = `${(anime.title || "Rokanime").trim()} - E${episodeNumber} (${QUALITY_LABELS[effectiveQuality(quality)]}).mp4`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(`بدأ تنزيل الحلقة ${episodeNumber} بجودة ${QUALITY_LABELS[effectiveQuality(quality)]}`);
  } catch (error) {
    toast(error.message);
  }
}

function closeDownloadPicker() {
  $("download-modal")?.classList.add("hidden");
}

function openDownloadPicker(anime, episode) {
  const modal = $("download-modal");
  const container = $("download-quality-options");
  const sub = $("download-modal-sub");
  if (!modal || !container) {
    triggerEpisodeDownload(anime, episode.episode, state.quality);
    return;
  }
  const available = ["fhd", "hd", "sd"].filter((tier) => episode.hosts && episode.hosts[tier]);
  const options = available.length ? available : ["fhd", "hd", "sd"];
  if (sub) sub.textContent = `${anime.title || ""} — الحلقة ${episode.episode}`;
  container.innerHTML = "";
  const fullLabels = { fhd: "FHD · 1080p", hd: "HD · 720p", sd: "SD · 480p" };
  options.forEach((tier) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dl-quality-btn";
    btn.textContent = fullLabels[tier] || QUALITY_LABELS[tier];
    btn.addEventListener("click", () => {
      closeDownloadPicker();
      triggerEpisodeDownload(anime, episode.episode, tier);
    });
    container.appendChild(btn);
  });
  modal.classList.remove("hidden");
}

function wireDownloadPicker() {
  $("download-modal-close")?.addEventListener("click", closeDownloadPicker);
  $("download-modal")?.addEventListener("click", (event) => {
    if (event.target === $("download-modal")) closeDownloadPicker();
  });
}

function episodeRow(entry) {
  const { anime, episode } = entry;
  const row = document.createElement("article");
  row.className = "ep-row";
  row.innerHTML = `
    <div class="thumb" ${poster(anime.thumbnail)}></div>
    <div class="info">
      <p class="name">${escapeHtml(anime.title)}</p>
      <span class="tag">الحلقة ${escapeHtml(String(episode.episode))}</span>
    </div>
    <div class="ep-actions">
      <button class="dl">مشاهدة</button>
      <button class="ep-dl-btn" type="button" title="تحميل الحلقة">تحميل</button>
    </div>`;
  row.querySelector(".dl").addEventListener("click", (event) => {
    event.stopPropagation();
    openPlayer(anime, episode.episode);
  });
  row.querySelector(".ep-dl-btn").addEventListener("click", (event) => {
    event.stopPropagation();
    openDownloadPicker(anime, episode);
  });
  row.addEventListener("click", () => openAnime(anime));
  return row;
}

/* ------------------------------------------------------- watch progress store */

function watchKey(animeId, episode) {
  return `${String(animeId || "")}|${String(episode ?? "")}`;
}

function loadWatch() {
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    state.watch = parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    state.watch = {};
  }
}

function saveWatchStore() {
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify(state.watch));
  } catch (error) {
    /* private mode or quota */
  }
}

function getWatch(animeId, episode) {
  return state.watch[watchKey(animeId, episode)] || null;
}

function updateWatch(animeId, episode, position, duration, ended) {
  const key = watchKey(animeId, episode);
  const existing = state.watch[key] || {};
  const pos = Math.max(0, Number(position) || 0);
  const dur = Math.max(0, Number(duration) || 0);
  const percent = dur > 0 ? (pos / dur) * 100 : 0;
  const reachedEnd = ended === true || (dur > 0 && percent >= WATCH_DONE_PERCENT);
  const watched = reachedEnd || existing.watched === true;
  const current = state.current && state.current.anime_id === animeId ? state.current : {};
  const entry = Object.assign({}, existing, {
    animeId, episode,
    position: reachedEnd ? 0 : pos,
    duration: dur || existing.duration || 0,
    watched,
    updatedAt: Date.now(),
    title: existing.title || current.title || "",
    thumbnail: existing.thumbnail || current.thumbnail || "",
  });
  state.watch[key] = entry;
  saveWatchStore();
  return entry;
}

function toggleWatched(animeId, episode, title, thumbnail) {
  const key = watchKey(animeId, episode);
  const existing = state.watch[key] || { animeId, episode, position: 0, duration: 0 };
  const nowWatched = existing.watched !== true;
  state.watch[key] = Object.assign({}, existing, {
    animeId, episode,
    title: title || existing.title || "",
    thumbnail: thumbnail || existing.thumbnail || "",
    watched: nowWatched,
    position: nowWatched ? 0 : existing.position || 0,
    updatedAt: Date.now(),
  });
  saveWatchStore();
  return state.watch[key];
}

function removeWatch(animeId, episode) {
  delete state.watch[watchKey(animeId, episode)];
  saveWatchStore();
}

function watchPercent(entry) {
  if (!entry || !entry.duration) return 0;
  return Math.min(100, Math.max(0, (entry.position / entry.duration) * 100));
}

function isResumable(entry) {
  return Boolean(entry) && entry.watched !== true && entry.position > WATCH_MIN_RESUME && watchPercent(entry) < WATCH_DONE_PERCENT;
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function renderContinueWatching() {
  const grid = $("continue-grid");
  const empty = $("continue-empty");
  const count = $("continue-count");
  if (!grid) return;
  const entries = Object.values(state.watch)
    .filter((entry) => isResumable(entry))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 12);
  grid.innerHTML = "";
  entries.forEach((entry) => {
    const card = document.createElement("article");
    card.className = "continue-card";
    const percent = Math.round(watchPercent(entry));
    card.innerHTML = `
      <div class="thumb" ${poster(entry.thumbnail)}></div>
      <div class="info">
        <p class="name">${escapeHtml(entry.title || "—")}</p>
        <span class="ep">الحلقة ${escapeHtml(String(entry.episode))}</span>
        <span class="pct">استكمال من ${formatClock(entry.position)} · ${percent}%</span>
        <div class="wp-bar"><i style="width:${percent}%"></i></div>
      </div>
      <button class="remove" title="إزالة من متابعة المشاهدة" aria-label="إزالة">✕</button>`;
    card.addEventListener("click", (event) => {
      if (event.target.closest(".remove")) return;
      openPlayer({ anime_id: entry.animeId, title: entry.title || "", thumbnail: entry.thumbnail || "" }, entry.episode);
    });
    card.querySelector(".remove").addEventListener("click", (event) => {
      event.stopPropagation();
      removeWatch(entry.animeId, entry.episode);
      renderContinueWatching();
    });
    grid.appendChild(card);
  });
  if (empty) empty.classList.toggle("hidden", entries.length > 0);
  if (count) count.textContent = entries.length ? `${entries.length} حلقة` : "";
}

/* ----------------------------------------------------------- inline player */

function watchUrl(animeId, episode, title, download = false, qualityOverride = null) {
  const params = { animeId, episode, quality: effectiveQuality(qualityOverride), title: title || "" };
  if (download) params.download = "1";
  return workerUrl("/api/watch", params);
}

function findEpisodeCard(episode) {
  return Array.from(document.querySelectorAll("#episode-grid .ep-card")).find(
    (node) => String(node.dataset.episode) === String(episode)
  );
}

function sortedEpisodesList(animeId) {
  const raw = state.episodesCache[animeId];
  if (!Array.isArray(raw) || !raw.length) return [];
  return [...raw].sort((a, b) => {
    const na = parseFloat(a.episode);
    const nb = parseFloat(b.episode);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return String(a.episode).localeCompare(String(b.episode), undefined, { numeric: true });
  });
}

function getNextEpisode(animeId, currentEpisode) {
  const sorted = sortedEpisodesList(animeId);
  if (!sorted.length) return null;
  const idx = sorted.findIndex((ep) => String(ep.episode) === String(currentEpisode));
  if (idx < 0 || idx + 1 >= sorted.length) return null;
  return sorted[idx + 1].episode;
}

function renderPlayerEpisodes() {
  const wrap = $("player-episodes-wrap");
  const list = $("player-episodes");
  const count = $("player-episodes-count");
  if (!wrap || !list) return;
  if (!state.player) {
    wrap.classList.add("hidden");
    list.innerHTML = "";
    return;
  }
  const sorted = sortedEpisodesList(state.player.anime.anime_id);
  if (!sorted.length) {
    wrap.classList.add("hidden");
    list.innerHTML = "";
    return;
  }
  list.innerHTML = "";
  sorted.forEach((ep) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = String(ep.episode) === String(state.player.episode);
    const entry = getWatch(state.player.anime.anime_id, ep.episode);
    const isWatched = Boolean(entry && entry.watched === true);
    btn.className = `player-ep-btn${isActive ? " active" : ""}${isWatched ? " watched" : ""}`;
    btn.textContent = `${isWatched && !isActive ? "✓ " : ""}الحلقة ${ep.episode}`;
    btn.addEventListener("click", () => {
      if (!state.player || isActive) return;
      const anime = state.player.anime;
      persistPlayer(false);
      openPlayer(anime, ep.episode);
    });
    list.appendChild(btn);
  });
  if (count) count.textContent = `${sorted.length} حلقة`;
  wrap.classList.remove("hidden");
}

function updatePlayerNextButton() {
  const btn = $("player-next");
  if (btn && state.player) {
    const nextEp = getNextEpisode(state.player.anime.anime_id, state.player.episode);
    if (nextEp == null) {
      btn.classList.add("hidden");
    } else {
      btn.textContent = `الحلقة التالية (${nextEp}) ⏭`;
      btn.classList.remove("hidden");
    }
  }
  renderPlayerEpisodes();
}

async function ensurePlayerEpisodes(anime) {
  if (!anime || !anime.anime_id) return;
  if (Array.isArray(state.episodesCache[anime.anime_id])) {
    updatePlayerNextButton();
    return;
  }
  try {
    const data = await api("/api/anime", {
      id: anime.anime_id,
      source: anime.source || (String(anime.anime_id).startsWith("aw:") ? "animewitcher" : "animeify"),
      title: anime.title || "",
    });
    state.episodesCache[anime.anime_id] = data.episodes || [];
    if (state.player && state.player.anime.anime_id === anime.anime_id) {
      updatePlayerNextButton();
    }
  } catch (error) {
    /* keep next button hidden if episode list fails to load */
  }
}

function openPlayer(anime, episode) {
  const video = $("player-video");
  if (!video) return;
  let src;
  try {
    src = watchUrl(anime.anime_id, episode, anime.title);
  } catch (error) {
    toast(error.message);
    return;
  }
  const existing = getWatch(anime.anime_id, episode);
  const resumeAt = isResumable(existing) ? Number(existing.position) || 0 : 0;
  const sourceKey = `${anime.anime_id}|${episode}|${Date.now()}`;
  state.player = {
    anime: {
      anime_id: anime.anime_id,
      title: anime.title || "",
      thumbnail: anime.thumbnail || "",
      source: anime.source || "",
      aired: anime.aired || "",
      type: anime.type || "",
      genres: anime.genres || "",
    },
    episode,
    resumeAt,
    lastSaved: Date.now(),
    sourceKey,
  };
  $("player-title").textContent = `${anime.title || anime.anime_id} — الحلقة ${episode}`;
  $("player-meta").textContent = [anime.aired, anime.type].filter(Boolean).join(" · ");
  updatePlayerNextButton();
  ensurePlayerEpisodes(state.player.anime);
  $("player-status").textContent = resumeAt > 0
    ? `جارٍ التحميل… سيتم الاستكمال من ${formatClock(resumeAt)}`
    : "جارٍ التحميل…";
  $("player").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  video.pause();
  video.dataset.sourceKey = sourceKey;
  video.src = src;
  video.load();
  video.onloadedmetadata = () => {
    if (!state.player || video.dataset.sourceKey !== state.player.sourceKey) return;
    const target = state.player.resumeAt;
    if (target > 0 && target < (Number(video.duration) || 0) - 1) {
      try {
        video.currentTime = target;
      } catch (error) {
        /* seeking before seekable is harmless */
      }
    }
    $("player-status").textContent = "";
  };
  video.onerror = () => {
    $("player-status").textContent = "تعذر تشغيل الحلقة (قد يكون المصدر غير متاح).";
  };
  video.play().catch(() => {
    /* autoplay may be blocked */
  });
}

function persistPlayer(useEnded) {
  if (!state.player) return;
  const video = $("player-video");
  if (!video) return;
  const anime = state.player.anime;
  const episode = state.player.episode;
  const duration = Number(video.duration) || 0;
  const ended = useEnded === true || video.ended === true;
  const position = ended && duration > 0 ? duration : Number(video.currentTime) || 0;
  updateWatch(anime.anime_id, episode, position, duration, ended);
  state.player.lastSaved = Date.now();
  renderContinueWatching();
  paintEpisodeWatch(findEpisodeCard(episode), episode);
}

let playerWakeLock = null;

async function acquireWakeLock() {
  try {
    if (typeof navigator === "undefined" || !navigator.wakeLock || typeof navigator.wakeLock.request !== "function") return;
    if (playerWakeLock && !playerWakeLock.released) return;
    playerWakeLock = await navigator.wakeLock.request("screen");
    playerWakeLock.addEventListener?.("release", () => {
      playerWakeLock = null;
    });
  } catch (error) {
    playerWakeLock = null;
  }
}

function releaseWakeLock() {
  if (!playerWakeLock) return;
  try {
    playerWakeLock.release?.().catch(() => undefined);
  } catch (error) {
    /* ignore */
  }
  playerWakeLock = null;
}

function closePlayer() {
  releaseWakeLock();
  if (state.player) persistPlayer(false);
  const video = $("player-video");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  state.player = null;
  $("player").classList.add("hidden");
  document.body.style.overflow = "";
}

function togglePlayerFullscreen() {
  const video = $("player-video");
  const container = $("player");
  if (!video) return;
  // iOS Safari: only the <video> element can enter native fullscreen, via this call.
  if (typeof video.webkitEnterFullscreen === "function") {
    try {
      video.webkitEnterFullscreen();
      return;
    } catch (error) {
      /* fall through to element fullscreen */
    }
  }
  if (document.fullscreenElement) {
    if (document.exitFullscreen) document.exitFullscreen();
    return;
  }
  if (container.requestFullscreen) {
    container.requestFullscreen().catch(() => undefined);
  } else if (container.webkitRequestFullscreen) {
    container.webkitRequestFullscreen();
  }
}

function wirePlayer() {
  const video = $("player-video");
  if (!video) return;
  setInterval(() => {
    if (!state.player || video.paused || video.ended) return;
    if (Date.now() - state.player.lastSaved < WATCH_SAVE_EVERY_MS) return;
    persistPlayer(false);
  }, 2000);
  video.addEventListener("play", () => {
    if (state.player) acquireWakeLock();
  });
  video.addEventListener("pause", () => {
    releaseWakeLock();
    if (state.player) persistPlayer(false);
  });
  video.addEventListener("ended", () => {
    releaseWakeLock();
    if (state.player) persistPlayer(true);
  });
  $("player-next")?.addEventListener("click", () => {
    if (!state.player) return;
    const nextEp = getNextEpisode(state.player.anime.anime_id, state.player.episode);
    if (nextEp == null) return;
    const anime = state.player.anime;
    persistPlayer(false);
    openPlayer(anime, nextEp);
  });
  $("player-anime")?.addEventListener("click", () => {
    if (!state.player) return;
    const anime = state.player.anime;
    closePlayer();
    openAnime(anime);
  });
  $("player-close").addEventListener("click", closePlayer);
  $("player-fullscreen").addEventListener("click", togglePlayerFullscreen);
  $("player-quality")?.addEventListener("change", (event) => {
    const chosen = event.target.value;
    setQuality(chosen, false);
    if (!state.player) return;
    const resumeAt = Math.max(0, Number(video.currentTime) || 0);
    const wasPaused = video.paused;
    const { anime, episode } = state.player;
    let newSrc;
    try {
      newSrc = watchUrl(anime.anime_id, episode, anime.title, false, chosen);
    } catch (error) {
      toast(error.message);
      return;
    }
    state.player.resumeAt = resumeAt;
    const sourceKey = `${anime.anime_id}|${episode}|${chosen}|${Date.now()}`;
    state.player.sourceKey = sourceKey;
    video.dataset.sourceKey = sourceKey;
    $("player-status").textContent = `جارٍ التبديل إلى ${QUALITY_LABELS[effectiveQuality(chosen)]}…`;
    video.src = newSrc;
    video.load();
    if (!wasPaused) video.play().catch(() => undefined);
  });
  $("player").addEventListener("click", (event) => {
    if (event.target === $("player")) closePlayer();
  });
  window.addEventListener("beforeunload", () => {
    releaseWakeLock();
    if (state.player) persistPlayer(false);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (state.player) persistPlayer(false);
    } else if (state.player && !video.paused && !video.ended) {
      acquireWakeLock();
    }
  });
}

function paintEpisodeWatch(card, episode) {
  if (!card || !state.current) return;
  const entry = getWatch(state.current.anime_id, episode);
  const percent = Math.round(watchPercent(entry));
  const watched = Boolean(entry) && entry.watched === true;
  const resumable = isResumable(entry);
  const badge = card.querySelector(".watched-badge");
  const bar = card.querySelector(".watch-progress i");
  const watchBtn = card.querySelector(".watch-btn");
  const toggleBtn = card.querySelector(".watched-toggle");
  if (badge) badge.classList.toggle("hidden", !watched);
  if (bar) bar.style.width = watched ? "100%" : resumable ? `${percent}%` : "0%";
  if (watchBtn) {
    watchBtn.textContent = resumable ? `استكمال ${formatClock(entry.position)}` : "مشاهدة";
    watchBtn.classList.toggle("resuming", resumable);
  }
  if (toggleBtn) {
    toggleBtn.textContent = watched ? "✓ تمت" : "☐ شوهدت";
    toggleBtn.classList.toggle("watched", watched);
    toggleBtn.title = watched ? "إلغاء تحديد المشاهدة" : "تحديد كمشاهد";
  }
}

/* ------------------------------------------------------------------ modal */

async function openAnime(item) {
  state.current = item;
  $("modal-title").textContent = item.title;
  $("modal-meta").textContent = [item.type, item.aired, item.genres].filter(Boolean).join(" · ");
  $("modal").classList.remove("hidden");
  closeTrailer();
  $("related-panel").classList.add("hidden");
  $("related-grid").innerHTML = "";
  syncModalFavorite();
  setQuality(state.quality, true);
  const grid = $("episode-grid");
  grid.innerHTML = `<p class="empty">جارٍ تحميل الحلقات…</p>`;
  try {
    const data = await api("/api/anime", {
      id: item.anime_id,
      source: item.source || (String(item.anime_id).startsWith("aw:") ? "animewitcher" : "animeify"),
      title: item.title || "",
    });
    state.episodesCache[item.anime_id] = data.episodes || [];
    renderEpisodes(data.episodes || []);
  } catch (error) {
    grid.innerHTML = `<p class="empty">تعذر تحميل الحلقات: ${escapeHtml(error.message)}</p>`;
  }
}

function renderEpisodes(episodes) {
  const grid = $("episode-grid");
  grid.innerHTML = "";
  if (!episodes.length) {
    grid.innerHTML = `<p class="empty">لا حلقات متاحة لهذا الأنمي.</p>`;
    return;
  }
  episodes.forEach((episode) => grid.appendChild(episodeCard(episode)));
}

function episodeCard(episode) {
  const card = document.createElement("div");
  card.className = "ep-card";
  card.dataset.episode = episode.episode;
  const tiers = ["fhd", "hd", "sd"].filter((tier) => episode.hosts && episode.hosts[tier]).map((tier) => QUALITY_LABELS[tier]);
  card.innerHTML = `
    <div class="num">الحلقة ${escapeHtml(String(episode.episode))}</div>
    <span class="watched-badge hidden">✓ تمت المشاهدة</span>
    <div class="hosts">${hostBadges(episode.hosts) || "لا سيرفرات"}</div>
    <div class="quality-tag">${tiers.length ? tiers.join(" · ") : "—"}</div>
    <div class="watch-progress"><i></i></div>
    <div class="watch-row">
      <button class="watch-btn">مشاهدة</button>
      <button class="ep-download" title="تنزيل الحلقة">تنزيل</button>
      <button class="watched-toggle" title="تحديد كمشاهد">☐ شوهدت</button>
    </div>`;
  card.querySelector(".watch-btn").addEventListener("click", (event) => {
    event.stopPropagation();
    openPlayer(state.current, episode.episode);
  });
  card.querySelector(".ep-download").addEventListener("click", (event) => {
    event.stopPropagation();
    try {
      const href = watchUrl(state.current.anime_id, episode.episode, state.current.title, true);
      const a = document.createElement("a");
      a.href = href;
      a.download = `${(state.current.title || "Rokanime").trim()} - E${episode.episode}.mp4`;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast(`بدأ تنزيل الحلقة ${episode.episode}`);
    } catch (error) {
      toast(error.message);
    }
  });
  card.querySelector(".watched-toggle").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleWatched(state.current.anime_id, episode.episode, state.current.title, state.current.thumbnail);
    paintEpisodeWatch(card, episode.episode);
    renderContinueWatching();
  });
  paintEpisodeWatch(card, episode.episode);
  return card;
}

/* ------------------------------------------------------------------- home */

async function loadRecommendations() {
  const section = $("recommend-section");
  const grid = $("recommend-grid");
  if (!section || !grid || !workerBase()) return;
  const watchSorted = Object.values(state.watch).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const seedTitles = [];
  const seenSeeds = new Set();
  const excludeIds = new Set();
  const excludeTitles = new Set();
  for (const w of watchSorted) {
    if (w.animeId) excludeIds.add(String(w.animeId));
    if (w.title) {
      excludeTitles.add(String(w.title));
      const key = String(w.title).toLowerCase().trim();
      if (!seenSeeds.has(key) && seedTitles.length < 2) {
        seenSeeds.add(key);
        seedTitles.push(w.title);
      }
    }
  }
  for (const fav of state.favoriteItems) {
    if (fav.anime_id) excludeIds.add(String(fav.anime_id));
    if (fav.title) {
      excludeTitles.add(String(fav.title));
      const key = String(fav.title).toLowerCase().trim();
      if (!seenSeeds.has(key) && seedTitles.length < 2) {
        seenSeeds.add(key);
        seedTitles.push(fav.title);
      }
    }
  }
  if (!seedTitles.length) {
    section.classList.add("hidden");
    grid.innerHTML = "";
    return;
  }
  try {
    const data = await api("/api/recommend", {
      seeds: seedTitles.join("||"),
      excludeIds: Array.from(excludeIds).join(","),
      excludeTitles: Array.from(excludeTitles).join("||"),
    });
    const list = data.results || [];
    grid.innerHTML = "";
    if (!list.length) {
      section.classList.add("hidden");
      return;
    }
    list.forEach((item) => grid.appendChild(animeCard(item)));
    section.classList.remove("hidden");
  } catch (error) {
    section.classList.add("hidden");
  }
}

async function loadHome() {
  if (!workerBase()) {
    showWorkerNeeded();
    return;
  }
  try {
    const data = await api("/api/home");
    const episodesList = $("episodes-list");
    episodesList.innerHTML = "";
    (data.new_episodes || []).forEach((entry) => episodesList.appendChild(episodeRow(entry)));
    if (!(data.new_episodes || []).length) {
      episodesList.innerHTML = `<p class="empty">تعذر تحميل الحلقات الجديدة.</p>`;
    }
    const animeGrid = $("anime-grid");
    animeGrid.innerHTML = "";
    (data.new_anime || []).forEach((item) => animeGrid.appendChild(animeCard(item)));
    if (!(data.new_anime || []).length) {
      animeGrid.innerHTML = `<p class="empty">تعذر تحميل الأنميات الجديدة.</p>`;
    }
    if (data.errors && Object.keys(data.errors).length) console.warn("home errors", data.errors);
  } catch (error) {
    toast(`تعذر تحميل الصفحة: ${error.message}`);
  }
}

function showWorkerNeeded() {
  const grid = $("anime-grid");
  if (grid) grid.innerHTML = `<p class="empty">اضبط عنوان عامل التشغيل (Worker) من زر الإعدادات بالأعلى، أو أضف <code dir="ltr">?worker=https://…</code> إلى الرابط.</p>`;
  const episodesList = $("episodes-list");
  if (episodesList) episodesList.innerHTML = "";
  openSettings(true);
}

/* ----------------------------------------------------------------- search */

function loadRecentSearches() {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    state.recentSearches = Array.isArray(parsed) ? parsed.filter((s) => typeof s === "string" && s.trim()).slice(0, 8) : [];
  } catch (error) {
    state.recentSearches = [];
  }
}

function saveRecentSearch(term) {
  const clean = String(term || "").trim();
  if (clean.length < 2) return;
  state.recentSearches = [clean, ...state.recentSearches.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(state.recentSearches));
  } catch (error) {
    /* ignore storage quota */
  }
  renderRecentSearches();
}

function clearRecentSearches() {
  state.recentSearches = [];
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch (error) {
    /* ignore */
  }
  renderRecentSearches();
}

function renderRecentSearches() {
  const wrap = $("recent-searches");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (!state.recentSearches.length) {
    wrap.classList.add("hidden");
    return;
  }
  state.recentSearches.forEach((term) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-chip";
    btn.textContent = term;
    btn.addEventListener("click", () => {
      $("search-input").value = term;
      runSearch(term, undefined, undefined, { saveHistory: true });
    });
    wrap.appendChild(btn);
  });
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "recent-clear";
  clearBtn.textContent = "مسح السجل";
  clearBtn.addEventListener("click", clearRecentSearches);
  wrap.appendChild(clearBtn);
  wrap.classList.remove("hidden");
}

async function runSearch(query, genre, year, options = {}) {
  const q = (query !== undefined ? query : $("search-input").value).trim();
  const g = genre !== undefined ? genre : ($("filter-genre") ? $("filter-genre").value : "");
  const y = year !== undefined ? year : ($("filter-year") ? $("filter-year").value : "");
  const section = $("search-section");
  const grid = $("search-grid");
  const hint = $("search-hint");
  if (!q && !g && !y) {
    state.searchSeq += 1;
    section.classList.add("hidden");
    if (hint) hint.classList.add("hidden");
    grid.innerHTML = "";
    return;
  }
  if (!workerBase()) {
    toast("اضبط عنوان Worker أولاً من الإعدادات");
    openSettings(true);
    return;
  }
  if (options.saveHistory && q) saveRecentSearch(q);
  const seq = ++state.searchSeq;
  section.classList.remove("hidden");
  if (hint) hint.classList.add("hidden");
  grid.innerHTML = `<p class="empty">جارٍ البحث…</p>`;
  try {
    const data = await api("/api/search", { q, genre: g, year: y });
    if (seq !== state.searchSeq) return;
    grid.innerHTML = "";
    if (hint) {
      if (data.effective_query && data.effective_query !== q && data.results.length) {
        hint.textContent = `نتائج ذكية لـ «${data.effective_query}»`;
        hint.classList.remove("hidden");
      } else {
        hint.classList.add("hidden");
      }
    }
    if (!data.results.length) {
      const label = [q, g, y].filter(Boolean).join(" · ");
      grid.innerHTML = `<p class="empty">لا نتائج لـ «${escapeHtml(label)}».</p>`;
      return;
    }
    data.results.forEach((item) => grid.appendChild(animeCard(item)));
  } catch (error) {
    if (seq !== state.searchSeq) return;
    grid.innerHTML = `<p class="empty">فشل البحث: ${escapeHtml(error.message)}</p>`;
  }
}

/* ---------------------------------------------------------------- trailer */

function closeTrailer() {
  const panel = $("trailer-panel");
  if (!panel) return;
  panel.classList.add("hidden");
  const iframe = $("trailer-iframe");
  if (iframe) iframe.removeAttribute("src");
  const frame = $("trailer-frame");
  if (frame) frame.classList.add("hidden");
  const link = $("trailer-link");
  if (link) link.classList.add("hidden");
}

async function loadTrailer() {
  if (!state.current) return;
  const panel = $("trailer-panel");
  if (!panel.classList.contains("hidden")) {
    closeTrailer();
    return;
  }
  if (!workerBase()) {
    toast("اضبط عنوان Worker أولاً من الإعدادات");
    return;
  }
  const targetId = state.current.anime_id;
  const frame = $("trailer-frame");
  const iframe = $("trailer-iframe");
  const empty = $("trailer-empty");
  const link = $("trailer-link");
  panel.classList.remove("hidden");
  frame.classList.add("hidden");
  link.classList.add("hidden");
  empty.textContent = "جارٍ تحميل التريلر…";
  empty.classList.remove("hidden");
  try {
    const data = await api("/api/trailer", { id: targetId, title: state.current.title || "" });
    if (!state.current || state.current.anime_id !== targetId || panel.classList.contains("hidden")) return;
    if (data && data.youtube_id && data.embed_url) {
      iframe.src = data.embed_url;
      frame.classList.remove("hidden");
      empty.classList.add("hidden");
      if (data.watch_url) {
        link.href = data.watch_url;
        link.classList.remove("hidden");
      }
    } else {
      empty.textContent = "لا يتوفر تريلر لهذا الأنمي.";
      empty.classList.remove("hidden");
    }
  } catch (error) {
    if (!state.current || state.current.anime_id !== targetId) return;
    empty.textContent = `تعذر تحميل التريلر: ${error.message}`;
    empty.classList.remove("hidden");
  }
}

/* ---------------------------------------------------- related seasons */

async function loadRelated() {
  if (!state.current) return;
  if (!workerBase()) {
    toast("اضبط عنوان Worker أولاً من الإعدادات");
    return;
  }
  const panel = $("related-panel");
  const grid = $("related-grid");
  panel.classList.remove("hidden");
  grid.innerHTML = `<p class="empty">جارٍ البحث عن الأجزاء…</p>`;
  try {
    const data = await api("/api/related", {
      id: state.current.anime_id,
      title: state.current.title || "",
      relation_id: state.current.relation_id || "",
    });
    grid.innerHTML = "";
    const related = data.related || [];
    if (!related.length) {
      grid.innerHTML = `<p class="empty">لا توجد أجزاء مرتبطة.</p>`;
      return;
    }
    related.forEach((item) => grid.appendChild(animeCard(item)));
  } catch (error) {
    grid.innerHTML = `<p class="empty">تعذر تحميل الأجزاء: ${escapeHtml(error.message)}</p>`;
  }
}

/* --------------------------------------------------------------- settings */

function openSettings(open) {
  state.settingsOpen = open;
  const panel = $("settings-panel");
  if (!panel) return;
  panel.classList.toggle("open", open);
  panel.setAttribute("aria-hidden", open ? "false" : "true");
  document.body.classList.toggle("queue-open", open);
}

async function testWorker(value) {
  const clean = normaliseWorkerUrl(value);
  const status = $("worker-status");
  if (!clean) {
    if (status) status.textContent = "أدخل عنوان Worker أولاً.";
    return false;
  }
  if (status) status.textContent = "جارٍ الاختبار…";
  try {
    const res = await fetch(clean + "/healthz");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (status) status.textContent = data && data.ok ? "الاتصال ناجح ✓" : "رد غير متوقع من Worker";
    return Boolean(data && data.ok);
  } catch (error) {
    if (status) status.textContent = `فشل الاتصال: ${error.message}`;
    return false;
  }
}

/* ------------------------------------------------------------------- wire */

function goHome() {
  if (state.player) closePlayer();
  closeTrailer();
  $("modal")?.classList.add("hidden");
  state.current = null;
  openSettings(false);
  const searchSection = $("search-section");
  if (searchSection && !searchSection.classList.contains("hidden")) {
    searchSection.classList.add("hidden");
    if ($("search-input")) $("search-input").value = "";
    if ($("filter-genre")) $("filter-genre").value = "";
    if ($("filter-year")) $("filter-year").value = "";
    if ($("search-hint")) $("search-hint").classList.add("hidden");
    if ($("search-grid")) $("search-grid").innerHTML = "";
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function wire() {
  const brand = document.querySelector(".brand");
  if (brand) {
    brand.setAttribute("role", "button");
    brand.setAttribute("tabindex", "0");
    brand.setAttribute("title", "العودة للرئيسية");
    brand.addEventListener("click", goHome);
    brand.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        goHome();
      }
    });
  }
  $("search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (state.searchTimer) clearTimeout(state.searchTimer);
    runSearch(undefined, undefined, undefined, { saveHistory: true });
  });
  $("search-input").addEventListener("input", () => {
    if (state.searchTimer) clearTimeout(state.searchTimer);
    const val = $("search-input").value.trim();
    if (!val && !$("filter-genre")?.value && !$("filter-year")?.value) {
      runSearch("");
      return;
    }
    if (val.length < 2 && !$("filter-genre")?.value && !$("filter-year")?.value) return;
    state.searchTimer = setTimeout(() => {
      runSearch(undefined, undefined, undefined, { saveHistory: false });
    }, 320);
  });
  ["filter-genre", "filter-year"].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener("change", () => runSearch());
  });
  document.querySelectorAll("[data-close]").forEach((button) =>
    button.addEventListener("click", () => {
      $(button.dataset.close).classList.add("hidden");
      $("search-input").value = "";
      if ($("filter-genre")) $("filter-genre").value = "";
      if ($("filter-year")) $("filter-year").value = "";
      $("search-grid").innerHTML = "";
    })
  );
  $("settings-toggle")?.addEventListener("click", () => openSettings(!state.settingsOpen));
  $("settings-close")?.addEventListener("click", () => openSettings(false));
  $("worker-save")?.addEventListener("click", async () => {
    const value = $("worker-url").value;
    setWorkerUrl(value);
    const ok = await testWorker(state.workerUrl);
    if (ok) {
      toast("تم حفظ عنوان Worker");
      loadHome();
    }
  });
  $("worker-reset")?.addEventListener("click", () => {
    setWorkerUrl("");
    $("worker-status").textContent = "";
    toast("أُعيد العنوان الافتراضي");
  });
  $("worker-test")?.addEventListener("click", () => testWorker($("worker-url").value));
  $("modal-close").addEventListener("click", () => {
    closeTrailer();
    $("modal").classList.add("hidden");
    state.current = null;
  });
  $("modal").addEventListener("click", (event) => {
    if (event.target === $("modal")) {
      closeTrailer();
      $("modal").classList.add("hidden");
      state.current = null;
    }
  });
  $("modal-trailer").addEventListener("click", loadTrailer);
  $("trailer-close").addEventListener("click", closeTrailer);
  $("modal-related").addEventListener("click", loadRelated);
  $("related-close").addEventListener("click", () => $("related-panel").classList.add("hidden"));
  document.querySelectorAll("#quality-select button").forEach((button) =>
    button.addEventListener("click", () => setQuality(button.dataset.quality))
  );
  $("modal-fav").addEventListener("click", () => {
    if (state.current) toggleFavorite(state.current);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (state.player) {
        closePlayer();
        return;
      }
      closeTrailer();
      $("modal").classList.add("hidden");
      openSettings(false);
    }
  });
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // Only under http(s); file:// previews have no worker scope.
  if (!/^https?:$/.test(window.location.protocol)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => undefined);
  });
}

fillFilters();
loadQuality();
loadWatch();
loadFavorites();
loadRecentSearches();
loadWorkerUrl();
wire();
wirePlayer();
wireDownloadPicker();
renderFavorites();
renderRecentSearches();
renderContinueWatching();
setQuality(state.quality, true);
loadHome();
loadRecommendations();
registerServiceWorker();
