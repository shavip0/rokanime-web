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
  searchResults: [],
  searchShown: 24,
  searchSort: "relevance",
  workerUrl: "",
  settingsOpen: false,
  applyingUrl: false,
  view: "home",
  typeFilter: "all",
  searchTypeFilter: "all",
  homeEpisodes: [],
  homeAnime: [],
  catalogPool: [],
  dismissedRecs: new Set(),
  favQuery: "",
  favSort: "added",
  synopsisCache: {},
  heroSlides: [],
  heroIndex: 0,
  heroTimer: null,
  heroPaused: false,
  heroResumeTimer: null,
  storyExpanded: false,
  translateCache: {},
  fsControlsTimer: null,
  homeLoaded: false,
  episodesFeed: {
    items: [],
    seenIds: new Set(),
    nextFrom: 0,
    hasMore: true,
    loading: false,
    loadedOnce: false,
    error: "",
    scrollY: 0,
    restoreScrollPending: false,
    restoreTargetCount: 0,
  },
  episodesObserver: null,
  videoNativeFs: false,
};

const QUALITY_KEY = "rokanime.quality";
const WATCH_KEY = "rokanime.watch.v1";
const FAVORITES_KEY = "rokanime.favorites.v1";
const RECENT_SEARCHES_KEY = "rokanime.recentSearches.v1";
const DISMISSED_RECS_KEY = "rokanime.dismissedRecs.v1";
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

const API_TIMEOUT_MS = 15000;
const PLAYER_TIMEOUT_MS = 30000;
const EPISODES_BATCH_SIZE = 25;
const EPISODES_STATE_KEY = "rokanime.episodesFeed.v1";
const SEARCH_PAGE_SIZE = 24;

const TYPE_AR = {
  series: "مسلسل", tv: "مسلسل", "tv series": "مسلسل", "مسلسل": "مسلسل",
  movie: "فيلم", film: "فيلم", "فيلم": "فيلم", "فلم": "فيلم",
  ova: "أوفا", "اوفا": "أوفا", "أوفا": "أوفا",
  ona: "أونا", "اونا": "أونا", "أونا": "أونا",
  special: "خاصة", specials: "خاصة", "خاصة": "خاصة", "خاص": "خاصة",
  music: "موسيقي",
};

function formatTypeAr(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return TYPE_AR[raw.toLowerCase()] || raw;
}

function isMovieAnime(anime) {
  return Boolean(anime && (anime.is_movie === true || formatTypeAr(anime.type) === "فيلم"));
}

function isMovieEpisodeToken(ep, anime) {
  const s = String(ep ?? "").trim().toLowerCase();
  if (s === "0" || s === "00" || s === "movie" || s === "full") return true;
  if (isMovieAnime(anime) && s === "1") return true;
  return false;
}

function episodeParamForUrl(ep, anime) {
  return isMovieEpisodeToken(ep, anime) ? "movie" : String(ep ?? "").trim();
}

function epLabelText(ep, anime) {
  if (isMovieEpisodeToken(ep, anime)) return "الفيلم كامل";
  const s = String(ep ?? "").trim();
  return `\u200Fالحلقة \u200E${s}`;
}

function epLabelHtml(ep, anime) {
  if (isMovieEpisodeToken(ep, anime)) return `<bdi dir="rtl">الفيلم كامل</bdi>`;
  const s = String(ep ?? "").trim();
  return `<bdi dir="rtl">الحلقة <span dir="ltr">${escapeHtml(s)}</span></bdi>`;
}

function pctHtml(pct) {
  return `<span dir="ltr">${escapeHtml(String(pct))}%</span>`;
}

const GENRE_AR = {
  action: "أكشن", "اكشن": "أكشن",
  adventure: "مغامرات", "مغامرة": "مغامرات", "مغامرات": "مغامرات",
  comedy: "كوميدي", drama: "دراما",
  fantasy: "خيال", "sci-fi": "خيال علمي", scifi: "خيال علمي", romance: "رومانسي",
  ecchi: "إيتشي", "ايتشي": "إيتشي",
  harem: "حريم",
  isekai: "إيسيكاي", "ايسيكاي": "إيسيكاي", "عالم مختلف": "إيسيكاي",
  school: "مدرسي", mystery: "غموض", horror: "رعب", sports: "رياضي",
  "slice of life": "شريحة من الحياة", supernatural: "خارق للطبيعة", historical: "تاريخي",
  "super power": "قوة خارقة", military: "عسكري", mecha: "ميكا",
  shounen: "شونين", shoujo: "شوجو", seinen: "سينين", josei: "جوسي",
  psychological: "نفسي", thriller: "تشويق", music: "موسيقي", gore: "دموي",
  "martial arts": "فنون قتالية", space: "فضاء", detective: "تحقيق",
  mythology: "أساطير", "اساطير": "أساطير",
  parody: "محاكاة ساخرة",
  reincarnation: "إعادة بعث", "اعادة بعث": "إعادة بعث",
  samurai: "ساموراي", vampire: "مصاصي دماء", "time travel": "سفر عبر الزمن",
  game: "ألعاب", "العاب": "ألعاب",
  gourmet: "طعام", racing: "سباق",
  kids: "أطفال", "اطفال": "أطفال",
  demons: "شياطين", magic: "سحر",
  suspense: "إثارة", "اثارة": "إثارة",
  "adult cast": "طاقم بالغين",
  "award winning": "حائز على جوائز", "boys love": "شونين آي",
  "girls love": "شوجو آي", workplace: "عمل", survival: "بقاء",
};

const SEASON_AR = {
  winter: "شتاء", spring: "ربيع", summer: "صيف", fall: "خريف", autumn: "خريف",
  january: "يناير", february: "فبراير", march: "مارس", april: "أبريل",
  may: "مايو", june: "يونيو", july: "يوليو", august: "أغسطس",
  september: "سبتمبر", october: "أكتوبر", november: "نوفمبر", december: "ديسمبر",
  jan: "يناير", feb: "فبراير", mar: "مارس", apr: "أبريل",
  jun: "يونيو", jul: "يوليو", aug: "أغسطس", sep: "سبتمبر", sept: "سبتمبر",
  oct: "أكتوبر", nov: "نوفمبر", dec: "ديسمبر",
};

function cleanAiredText(value) {
  return String(value || "")
    .trim()
    .replace(/\bNovemner\b/gi, "November")
    .replace(/\bOctomber\b/gi, "October")
    .replace(/\bFebuary\b/gi, "February")
    .replace(/\bDecemebr\b/gi, "December")
    .replace(/\bSeptmber\b/gi, "September");
}

function formatAiredAr(value) {
  const clean = cleanAiredText(value);
  if (!clean) return "";
  return clean.replace(/\b([A-Za-z]+)\b/g, (word) => SEASON_AR[word.toLowerCase()] || word);
}

function extractYear(value) {
  const m = String(value || "").match(/\b(19|20)\d{2}\b/);
  return m ? Number(m[0]) : 0;
}

function formatScore(value) {
  if (value === undefined || value === null || value === "") return "";
  const raw = String(value).trim();
  if (!raw || /^(n\/a|none|null|unknown|-|—|\?)$/i.test(raw)) return "";
  const num = parseFloat(raw);
  if (Number.isNaN(num) || num <= 0) return "";
  return String(Number(num.toFixed(1)));
}

function genreLabelAr(value) {
  const key = String(value || "").trim().toLowerCase();
  return GENRE_AR[key] || String(value || "").trim();
}

function formatGenresAr(text, limit = 3) {
  if (!text) return "";
  const parts = String(text)
    .split(/[,·/|]+/)
    .map((p) => genreLabelAr(p))
    .filter(Boolean);
  const unique = [...new Set(parts)];
  return (limit > 0 ? unique.slice(0, limit) : unique).join(" · ");
}

async function api(path, params, timeoutMs = API_TIMEOUT_MS) {
  const url = workerUrl(path, params);
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response;
  try {
    response = await fetch(url, controller ? { signal: controller.signal } : undefined);
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("انتهت مهلة الاتصال بالخادم، حاول مجدداً");
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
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
    const active = button.dataset.quality === quality;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  const playerSel = $("player-quality");
  if (playerSel && playerSel.value !== quality) playerSel.value = quality;
  const note = $("quality-note");
  const autoSuffix = quality === "auto" ? ` (الحالي: ${QUALITY_LABELS[resolveAutoQuality()]})` : "";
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
  return formatGenresAr(text, 3);
}

function syncAllFavButtons(animeId) {
  const isFav = state.favorites.has(animeId);
  document.querySelectorAll(".card").forEach((card) => {
    if (card.dataset.animeId !== String(animeId)) return;
    const btn = card.querySelector(".fav-btn");
    if (!btn) return;
    btn.classList.toggle("on", isFav);
    btn.textContent = isFav ? "★" : "☆";
    btn.setAttribute("aria-pressed", isFav ? "true" : "false");
  });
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
      {
        anime_id: item.anime_id,
        title: item.title || item.anime_id,
        thumbnail: item.thumbnail || "",
        score: formatScore(item.score),
        aired: cleanAiredText(item.aired || ""),
        type: item.type || "",
        genres: item.genres || "",
        studio: item.studio || "",
        source: item.source || "",
      },
      ...state.favoriteItems.filter((fav) => fav.anime_id !== item.anime_id),
    ];
    toast("أُضيف إلى المفضلة");
  }
  saveFavorites();
  renderFavorites();
  renderSmartRecommendations();
  syncAllFavButtons(item.anime_id);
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
  const empty = $("favorites-empty");
  const toolbar = $("favorites-toolbar");
  const count = $("favorites-count");
  if (!grid) return;
  const q = String(state.favQuery || "").trim().toLowerCase();
  let items = state.favoriteItems.slice();
  if (q) {
    items = items.filter((fav) =>
      String(fav.title || "").toLowerCase().includes(q) ||
      String(fav.genres || "").toLowerCase().includes(q)
    );
  }
  if (state.favSort === "score") {
    items.sort((a, b) => (parseFloat(formatScore(b.score)) || 0) - (parseFloat(formatScore(a.score)) || 0));
  } else if (state.favSort === "newest") {
    items.sort((a, b) => extractYear(b.aired) - extractYear(a.aired));
  } else if (state.favSort === "title") {
    items.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "en", { sensitivity: "base" }));
  }
  grid.innerHTML = "";
  items.forEach((fav) => {
    grid.appendChild(
      animeCard({
        anime_id: fav.anime_id,
        title: fav.title,
        thumbnail: fav.thumbnail,
        score: fav.score || "",
        aired: fav.aired || "",
        type: fav.type || "",
        genres: fav.genres || "",
        source: fav.source || "",
        episodes: "",
      })
    );
  });
  if (empty) {
    empty.classList.toggle("hidden", items.length > 0);
    const p = empty.querySelector("p");
    if (p) {
      p.textContent = state.favoriteItems.length === 0
        ? "قائمة المفضلة فارغة حالياً."
        : "لا توجد نتائج مطابقة داخل المفضلة.";
    }
  }
  if (toolbar) toolbar.classList.toggle("hidden", state.favoriteItems.length === 0);
  if (count) count.textContent = state.favoriteItems.length ? `${items.length} من ${state.favoriteItems.length} عنصر` : "";
}

/* ------------------------------------------------------------------ cards */

function animeCard(item, opts = {}) {
  const card = document.createElement("article");
  card.className = `card${opts.dismissable ? " is-rec" : ""}`;
  card.dataset.animeId = String(item.anime_id || "");
  const isFav = state.favorites.has(item.anime_id);
  const genresText = shortGenres(item.genres);
  const scoreText = formatScore(item.score);
  const airedText = formatAiredAr(item.aired);
  const typeLabel = formatTypeAr(item.type) || "";
  const isMovie = isMovieAnime(item);
  const epLabel = !isMovie && item.episodes ? `${escapeHtml(String(item.episodes))} حلقة` : "";
  card.innerHTML = `
    <button class="fav-btn ${isFav ? "on" : ""}" type="button" title="المفضلة" aria-label="${isFav ? "إزالة من المفضلة" : "إضافة للمفضلة"}" aria-pressed="${isFav ? "true" : "false"}">${isFav ? "★" : "☆"}</button>
    ${opts.dismissable ? `<button class="rec-dismiss-btn" type="button" title="إخفاء هذا الاقتراح" aria-label="إخفاء اقتراح ${escapeHtml(item.title || "")}">×</button>` : ""}
    <div class="poster" ${poster(item.thumbnail)}>
      ${(typeLabel || epLabel) ? `<div class="poster-badges">${typeLabel ? `<span class="poster-badge">${escapeHtml(typeLabel)}</span>` : ""}${epLabel ? `<span class="poster-badge ep">${epLabel}</span>` : ""}</div>` : ""}
      ${item.source === "animewitcher" ? `<span class="source-pill">Anime Witcher</span>` : ""}
    </div>
    <div class="body">
      <h3 class="title" dir="auto" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h3>
      <div class="meta">
        ${scoreText ? `<span class="score-inline">★ ${escapeHtml(scoreText)}</span>` : ""}
        ${airedText ? `<span>${escapeHtml(airedText)}</span>` : ""}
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
  if (opts.dismissable && typeof opts.onDismiss === "function") {
    card.querySelector(".rec-dismiss-btn")?.addEventListener("click", (event) => {
      event.stopPropagation();
      opts.onDismiss(item);
    });
  }
  return card;
}

async function triggerEpisodeDownload(anime, episodeNumber, quality) {
  let href;
  const effQ = effectiveQuality(quality);
  const isMov = isMovieEpisodeToken(episodeNumber, anime);
  const epApi = isMov ? "movie" : episodeNumber;
  const epName = isMov ? "الفيلم كامل" : `الحلقة ${episodeNumber}`;
  try {
    href = watchUrl(anime.anime_id, epApi, anime.title, true, quality);
  } catch (error) {
    toast(`فشل التحميل: ${error.message}`);
    return;
  }
  toast(`جارٍ تجهيز تحميل ${epName} (${QUALITY_LABELS[effQ]})…`);
  const a = document.createElement("a");
  a.href = href;
  a.download = isMov
    ? `${(anime.title || "Rokanime").trim()} - Full Movie (${QUALITY_LABELS[effQ]}).mp4`
    : `${(anime.title || "Rokanime").trim()} - E${episodeNumber} (${QUALITY_LABELS[effQ]}).mp4`;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  try {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    const res = await fetch(href, {
      method: "GET",
      headers: { Range: "bytes=0-1" },
      signal: controller ? controller.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) {
      toast(`تعذر التحميل (HTTP ${res.status}): قد يكون السيرفر غير متاح حالياً`);
      return;
    }
    toast(`بدأ تنزيل ${epName} بجودة ${QUALITY_LABELS[effQ]} ✓`);
  } catch (error) {
    if (error && error.name !== "AbortError") {
      toast(`تحذير: تعذر التحقق من رابط التحميل (${error.message})`);
    }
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
  if (sub) sub.textContent = `${anime.title || ""} — ${epLabelText(episode.episode, anime)}`;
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

const SEASON_RANK_MAP = {
  winter: 1, "شتاء": 1,
  spring: 2, "ربيع": 2,
  summer: 3, "صيف": 3,
  fall: 4, autumn: 4, "خريف": 4,
};

const SEASON_LABEL_BY_RANK = {
  1: "شتاء",
  2: "ربيع",
  3: "صيف",
  4: "خريف",
};

const MONTH_SEASON_MAP = {
  jan: 1, january: 1, feb: 1, february: 1, mar: 1, march: 1,
  apr: 2, april: 2, may: 2, jun: 2, june: 2,
  jul: 3, july: 3, aug: 3, august: 3, sep: 3, sept: 3, september: 3,
  oct: 4, october: 4, nov: 4, november: 4, dec: 4, december: 4,
};

function monthToSeasonRank(monthZeroBased) {
  if (monthZeroBased >= 0 && monthZeroBased <= 2) return 1;
  if (monthZeroBased >= 3 && monthZeroBased <= 5) return 2;
  if (monthZeroBased >= 6 && monthZeroBased <= 8) return 3;
  if (monthZeroBased >= 9 && monthZeroBased <= 11) return 4;
  return 0;
}

function parseExactEpisodeDateTs(raw) {
  const s = cleanAiredText(raw || "");
  if (!s || /^new$/i.test(s)) return 0;
  let m;
  if ((m = s.match(/\b((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})\b/))) {
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const months = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
    apr: 3, april: 3, may: 4, jun: 5, june: 5,
    jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
    oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
  };
  if ((m = s.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/))) {
    const mon = months[m[1].toLowerCase()];
    if (mon !== undefined) return Date.UTC(Number(m[3]), mon, Number(m[2]));
  }
  if ((m = s.match(/\b(\d{1,2})\s+([A-Za-z]{3,9}),?\s+((?:19|20)\d{2})\b/))) {
    const mon = months[m[2].toLowerCase()];
    if (mon !== undefined) return Date.UTC(Number(m[3]), mon, Number(m[1]));
  }
  if ((m = s.match(/\b(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})\b/))) {
    return Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  }
  return 0;
}

function parseEpisodeSeasonMeta(entry) {
  const ep = (entry && entry.episode) || {};
  const an = (entry && entry.anime) || {};
  const relTs = parseExactEpisodeDateTs(ep.exact_date || ep.released || ep.date || ep.created_at || "");
  const airedRaw = cleanAiredText(an.aired || "");
  const airedTs = parseExactEpisodeDateTs(airedRaw);
  const exactTs = relTs || airedTs || 0;

  let year = 0;
  let season = 0;
  if (relTs) {
    const d = new Date(relTs);
    year = d.getUTCFullYear();
    season = monthToSeasonRank(d.getUTCMonth());
  } else {
    const ym = airedRaw.match(/\b(19|20)\d{2}\b/);
    if (ym) year = Number(ym[0]);
    const sm = airedRaw.match(/\b(winter|spring|summer|fall|autumn|شتاء|ربيع|صيف|خريف)\b/i);
    if (sm) {
      season = SEASON_RANK_MAP[sm[1].toLowerCase()] || 0;
    } else if (airedTs) {
      season = monthToSeasonRank(new Date(airedTs).getUTCMonth());
    } else {
      const mm = airedRaw.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
      if (mm) season = MONTH_SEASON_MAP[mm[1].toLowerCase()] || 0;
    }
  }

  const eid = parseFloat(String(ep.id || ""));
  const epNum = parseFloat(String(ep.episode || ""));
  return {
    year,
    season,
    exactTs,
    eid: Number.isFinite(eid) ? eid : 0,
    epNum: Number.isFinite(epNum) ? epNum : 0,
    animeId: String(an.anime_id || ""),
  };
}

function compareLatestEpisodes(a, b) {
  const ma = parseEpisodeSeasonMeta(a);
  const mb = parseEpisodeSeasonMeta(b);
  if (mb.year !== ma.year) return mb.year - ma.year;
  if (mb.season !== ma.season) return mb.season - ma.season;
  if (ma.exactTs > 0 && mb.exactTs > 0 && mb.exactTs !== ma.exactTs) {
    return mb.exactTs - ma.exactTs;
  }
  if (mb.eid !== ma.eid) return mb.eid - ma.eid;
  if (mb.epNum !== ma.epNum) return mb.epNum - ma.epNum;
  return ma.animeId.localeCompare(mb.animeId, "en");
}

function episodeSeasonKey(entry) {
  const meta = parseEpisodeSeasonMeta(entry);
  if (!meta.year) return "unknown";
  return `${meta.year}-${meta.season}`;
}

function episodeSeasonLabel(entry) {
  const meta = parseEpisodeSeasonMeta(entry);
  if (meta.year && meta.season) return `${SEASON_LABEL_BY_RANK[meta.season]} ${meta.year}`;
  if (meta.year) return `سنة ${meta.year}`;
  return "غير محدد";
}

function formatExactDateAr(ts) {
  if (!ts) return "";
  try {
    return new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(ts));
  } catch (error) {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function episodeReleaseTimestamp(entry) {
  return parseEpisodeSeasonMeta(entry).exactTs || parseEpisodeSeasonMeta(entry).eid || 0;
}

function episodeRow(entry, showDate = false) {
  const { anime, episode } = entry;
  const row = document.createElement("article");
  row.className = "ep-row";
  const epLbl = epLabelText(episode.episode, anime);
  const label = `${anime.title || "أنمي"} ${epLbl}`;
  const isMov = isMovieEpisodeToken(episode.episode, anime);
  const meta = parseEpisodeSeasonMeta(entry);
  const seasonLabel = showDate ? episodeSeasonLabel(entry) : "";
  const exactDateLabel = showDate && meta.exactTs ? formatExactDateAr(meta.exactTs) : "";
  const isNew = /^new$/i.test(String((episode && episode.released) || "").trim());
  row.innerHTML = `
    <div class="thumb" ${poster(anime.thumbnail)}></div>
    <div class="info">
      <p class="name" dir="auto">${escapeHtml(anime.title)}</p>
      <div class="ep-row-meta">
        <span class="tag">${epLabelHtml(episode.episode, anime)}</span>
        ${seasonLabel ? `<span class="ep-season-pill">${escapeHtml(seasonLabel)}</span>` : ""}
        ${exactDateLabel ? `<span class="ep-release-date">${escapeHtml(exactDateLabel)}</span>` : ""}
        ${showDate && isNew ? `<span class="ep-new-pill">جديد</span>` : ""}
      </div>
    </div>
    <div class="ep-actions">
      <button class="dl" type="button" aria-label="مشاهدة ${escapeHtml(label)}">${isMov ? "مشاهدة الفيلم" : "مشاهدة"}</button>
      <button class="ep-dl-btn" type="button" title="تحميل" aria-label="تحميل ${escapeHtml(label)}">تحميل</button>
    </div>`;
  row.querySelector(".dl").addEventListener("click", (event) => {
    event.stopPropagation();
    if (state.view === "episodes") saveEpisodesFeedSnapshot();
    openPlayer(anime, episode.episode);
  });
  row.querySelector(".ep-dl-btn").addEventListener("click", (event) => {
    event.stopPropagation();
    openDownloadPicker(anime, episode);
  });
  row.addEventListener("click", () => {
    if (state.view === "episodes") saveEpisodesFeedSnapshot();
    openAnime(anime);
  });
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

function lookupAnimeMeta(animeId) {
  const id = String(animeId || "");
  if (!id) return null;
  if (state.player && state.player.anime && String(state.player.anime.anime_id) === id) return state.player.anime;
  if (state.current && String(state.current.anime_id) === id) return state.current;
  const fav = state.favoriteItems.find((x) => String(x.anime_id) === id);
  if (fav) return fav;
  const homeHit = state.homeAnime.find((x) => String(x.anime_id) === id);
  if (homeHit) return homeHit;
  const catHit = (state.catalogPool || []).find((x) => String(x.anime_id) === id);
  if (catHit) return catHit;
  const srHit = (state.searchResults || []).find((x) => String(x.anime_id) === id);
  if (srHit) return srHit;
  const epHit = state.homeEpisodes.find((x) => x.anime && String(x.anime.anime_id) === id);
  if (epHit) return epHit.anime;
  const feedHit = (state.episodesFeed.items || []).find((x) => x.anime && String(x.anime.anime_id) === id);
  if (feedHit) return feedHit.anime;
  return null;
}

function updateWatch(animeId, episode, position, duration, ended) {
  const key = watchKey(animeId, episode);
  const existing = state.watch[key] || {};
  const rawPos = Math.max(0, Number(position) || 0);
  const dur = Math.max(0, Number(duration) || 0) || existing.duration || 0;
  const keepPos = rawPos <= 0 && ended !== true && existing.watched !== true && (Number(existing.position) || 0) > 0;
  const pos = keepPos ? Number(existing.position) : rawPos;
  const percent = dur > 0 ? (pos / dur) * 100 : 0;
  const reachedEnd = ended === true || (dur > 0 && percent >= WATCH_DONE_PERCENT);
  const watched = reachedEnd || existing.watched === true;
  const meta = lookupAnimeMeta(animeId) || {};
  const entry = Object.assign({}, existing, {
    animeId, episode,
    position: reachedEnd ? 0 : pos,
    duration: dur,
    watched,
    updatedAt: Date.now(),
    title: existing.title || meta.title || String(animeId || ""),
    thumbnail: existing.thumbnail || meta.thumbnail || "",
    genres: existing.genres || meta.genres || "",
    studio: existing.studio || meta.studio || "",
    aired: existing.aired || meta.aired || "",
    type: existing.type || meta.type || "",
    score: existing.score || formatScore(meta.score) || "",
  });
  state.watch[key] = entry;
  saveWatchStore();
  if (typeof renderSmartRecommendations === "function") renderSmartRecommendations();
  return entry;
}

function toggleWatched(animeId, episode, title, thumbnail) {
  const key = watchKey(animeId, episode);
  const existing = state.watch[key] || { animeId, episode, position: 0, duration: 0 };
  const nowWatched = existing.watched !== true;
  const meta = lookupAnimeMeta(animeId) || {};
  state.watch[key] = Object.assign({}, existing, {
    animeId, episode,
    title: title || existing.title || meta.title || "",
    thumbnail: thumbnail || existing.thumbnail || meta.thumbnail || "",
    genres: existing.genres || meta.genres || "",
    studio: existing.studio || meta.studio || "",
    aired: existing.aired || meta.aired || "",
    type: existing.type || meta.type || "",
    score: existing.score || formatScore(meta.score) || "",
    watched: nowWatched,
    position: nowWatched ? 0 : existing.position || 0,
    updatedAt: Date.now(),
  });
  saveWatchStore();
  if (typeof renderSmartRecommendations === "function") renderSmartRecommendations();
  return state.watch[key];
}

function removeWatch(animeId, episode) {
  delete state.watch[watchKey(animeId, episode)];
  saveWatchStore();
  if (typeof renderSmartRecommendations === "function") renderSmartRecommendations();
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

function clearAllWatch() {
  state.watch = {};
  saveWatchStore();
  renderContinueWatching();
  if (typeof renderSmartRecommendations === "function") renderSmartRecommendations();
  toast("تم مسح سجل المشاهدة بالكامل");
}

function renderContinueWatching() {
  const grid = $("continue-grid");
  const count = $("continue-count");
  const empty = $("continue-empty");
  const clearBtn = $("continue-clear-all");
  if (!grid) return;
  const entries = Object.values(state.watch)
    .filter((entry) => entry && entry.animeId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  grid.innerHTML = "";
  entries.forEach((entry) => {
    const meta = lookupAnimeMeta(entry.animeId) || {};
    const title = entry.title || meta.title || entry.animeId;
    const thumbnail = entry.thumbnail || meta.thumbnail || "";
    const card = document.createElement("article");
    card.className = "continue-card";
    const isWatched = entry.watched === true;
    const percent = isWatched ? 100 : Math.round(watchPercent(entry));
    const statusText = isWatched
      ? `تمت المشاهدة`
      : `استكمال من <span dir="ltr">${formatClock(entry.position)}</span> · ${pctHtml(percent)}`;
    card.innerHTML = `
      <div class="thumb" ${poster(thumbnail)}></div>
      <div class="info">
        <p class="name" dir="auto">${escapeHtml(title)}</p>
        <span class="ep">${epLabelHtml(entry.episode)}</span>
        <span class="pct">${statusText}</span>
        <div class="wp-bar"><i style="width:${percent}%"></i></div>
      </div>
      <button class="remove" type="button" title="إزالة من متابعة المشاهدة" aria-label="إزالة">✕</button>`;
    card.addEventListener("click", (event) => {
      if (event.target.closest(".remove")) return;
      openPlayer({ anime_id: entry.animeId, title, thumbnail }, entry.episode, {
        resumeAt: isWatched ? 0 : (Number(entry.position) || 0),
      });
    });
    card.querySelector(".remove").addEventListener("click", (event) => {
      event.stopPropagation();
      removeWatch(entry.animeId, entry.episode);
      renderContinueWatching();
      toast("تم حذف العنصر من السجل");
    });
    grid.appendChild(card);
  });
  if (empty) empty.classList.toggle("hidden", entries.length > 0);
  if (clearBtn) clearBtn.classList.toggle("hidden", entries.length === 0);
  if (count) count.textContent = entries.length ? `${entries.length} عنصر` : "";
}

/* ----------------------------------------------------------- inline player */

function watchUrl(animeId, episode, title, download = false, qualityOverride = null, alt = false) {
  const params = { animeId, episode, quality: effectiveQuality(qualityOverride), title: title || "" };
  if (download) params.download = "1";
  if (alt) params.alt = "1";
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
    const isActive = episodeParamForUrl(ep.episode, state.player.anime) === episodeParamForUrl(state.player.episode, state.player.anime);
    const entry = getWatch(state.player.anime.anime_id, ep.episode);
    const isWatched = Boolean(entry && entry.watched === true);
    btn.className = `player-ep-btn${isActive ? " active" : ""}${isWatched ? " watched" : ""}`;
    btn.innerHTML = `${isWatched && !isActive ? "✓ " : ""}${epLabelHtml(ep.episode, state.player.anime)}`;
    btn.addEventListener("click", () => {
      if (!state.player || isActive) return;
      const anime = state.player.anime;
      persistPlayer(false);
      openPlayer(anime, ep.episode);
    });
    list.appendChild(btn);
  });
  if (count) {
    count.textContent = sorted.length === 1 && isMovieEpisodeToken(sorted[0].episode, state.player.anime)
      ? "الفيلم كامل"
      : `${sorted.length} حلقة`;
  }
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

let playerTimeoutTimer = null;
let playerCountdownTimer = null;

function clearPlayerTimeout() {
  if (playerTimeoutTimer) {
    clearTimeout(playerTimeoutTimer);
    playerTimeoutTimer = null;
  }
  if (playerCountdownTimer) {
    clearInterval(playerCountdownTimer);
    playerCountdownTimer = null;
  }
}

function showPlayerOverlay(mode, message, posterUrl) {
  const overlay = $("player-overlay");
  const spinner = $("player-spinner");
  const msg = $("player-overlay-msg");
  const retry = $("player-retry");
  const altBtn = $("player-alt-source");
  const fallbackQ = $("player-fallback-q");
  if (!overlay) return;
  if (mode === "hide") {
    overlay.classList.add("hidden");
    return;
  }
  if (posterUrl) {
    overlay.style.backgroundImage = `linear-gradient(rgba(3,6,10,.78), rgba(3,6,10,.88)), url('${String(posterUrl).replace(/'/g, "%27")}')`;
  } else {
    overlay.style.backgroundImage = "";
  }
  if (spinner) spinner.classList.toggle("hidden", mode !== "loading");
  if (msg) msg.textContent = message || (mode === "loading" ? "جارٍ تحميل الفيديو…" : "تعذر تشغيل الفيديو");
  if (retry) retry.classList.toggle("hidden", mode !== "error");
  if (altBtn) {
    const isAltNow = Boolean(state.player && state.player.alt);
    altBtn.textContent = isAltNow ? "العودة للسيرفر الأساسي" : "سيرفر بديل";
    altBtn.classList.toggle("hidden", mode !== "error");
  }
  if (fallbackQ) {
    const curQ = effectiveQuality();
    fallbackQ.classList.toggle("hidden", mode !== "error" || curQ === "sd");
  }
  overlay.classList.remove("hidden");
}

function startPlayerTimeout(sourceKey, baseLabel) {
  clearPlayerTimeout();
  const totalSec = Math.round(PLAYER_TIMEOUT_MS / 1000);
  const startedAt = Date.now();
  const label = baseLabel || (state.player && state.player.alt ? "جارٍ تحميل السيرفر البديل…" : "جارٍ تحميل الفيديو…");
  const updateMsg = () => {
    if (!state.player || state.player.sourceKey !== sourceKey) return;
    const elapsed = Math.min(totalSec, Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const msgEl = $("player-overlay-msg");
    if (msgEl) msgEl.textContent = `${label} (${elapsed} / ${totalSec} ثانية)`;
  };
  updateMsg();
  playerCountdownTimer = setInterval(updateMsg, 1000);
  playerTimeoutTimer = setTimeout(() => {
    clearPlayerTimeout();
    if (!state.player || state.player.sourceKey !== sourceKey) return;
    const video = $("player-video");
    if (video && !video.paused && video.currentTime > 0 && video.readyState >= 3) return;
    $("player-status").textContent = "";
    showPlayerOverlay(
      "error",
      `لم يبدأ تشغيل الفيديو خلال ${totalSec} ثانية. قد يكون السيرفر بطيئاً أو محجوباً. جرّب إعادة المحاولة أو سيرفراً بديلاً أو جودة أقل.`,
      state.player.anime.thumbnail
    );
  }, PLAYER_TIMEOUT_MS);
}

function buildShareUrl(paramsObj) {
  const url = new URL(window.location.href);
  ["view", "type", "anime", "ep", "title", "source", "q", "genre", "year", "sort", "shown"].forEach((k) => url.searchParams.delete(k));
  Object.entries(paramsObj || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v) !== "") url.searchParams.set(k, String(v));
  });
  return url.toString();
}

function pushUrlState(paramsObj) {
  if (state.applyingUrl || typeof history === "undefined" || !history.pushState) return;
  const next = buildShareUrl(paramsObj);
  if (next === window.location.href) return;
  history.pushState(paramsObj || {}, "", next);
}

function openPlayer(anime, episode, opts = {}) {
  const video = $("player-video");
  if (!video) return;
  const useAlt = Boolean(opts.alt);
  const epParam = episodeParamForUrl(episode, anime);
  let src;
  try {
    src = watchUrl(anime.anime_id, epParam, anime.title, false, opts.quality || null, useAlt);
  } catch (error) {
    toast(error.message);
    return;
  }
  const existing = getWatch(anime.anime_id, episode);
  const resumeAt = opts.resumeAt !== undefined
    ? Number(opts.resumeAt) || 0
    : (isResumable(existing) ? Number(existing.position) || 0 : 0);
  const sourceKey = `${anime.anime_id}|${epParam}|${useAlt ? "alt" : "pri"}|${Date.now()}`;
  state.player = {
    anime: {
      anime_id: anime.anime_id,
      title: anime.title || "",
      thumbnail: anime.thumbnail || "",
      source: anime.source || "",
      aired: anime.aired || "",
      type: anime.type || "",
      genres: anime.genres || "",
      studio: anime.studio || "",
      is_movie: Boolean(anime.is_movie),
    },
    episode,
    epParam,
    alt: useAlt,
    resumeAt,
    lastSaved: Date.now(),
    sourceKey,
  };
  if (!opts.skipHistory) {
    pushUrlState({
      anime: anime.anime_id,
      ep: epParam,
      title: anime.title || "",
      source: anime.source || "",
    });
  }
  $("player-title").textContent = `${anime.title || anime.anime_id} — ${epLabelText(episode, anime)}`;
  $("player-meta").textContent = [formatAiredAr(anime.aired), formatTypeAr(anime.type)].filter(Boolean).join(" · ");
  updatePlayerNextButton();
  ensurePlayerEpisodes(state.player.anime);
  const baseLoadMsg = useAlt
    ? "جارٍ تحميل السيرفر البديل…"
    : (resumeAt > 0 ? `جارٍ التحميل (استكمال من ${formatClock(resumeAt)})…` : "جارٍ تحميل الفيديو…");
  $("player-status").textContent = "";
  showPlayerOverlay("loading", `${baseLoadMsg} (0 / 30 ثانية)`, anime.thumbnail);
  startPlayerTimeout(sourceKey, baseLoadMsg);
  $("player").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  syncFullscreenButtons();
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
    if (!playerTimeoutTimer) startPlayerTimeout(sourceKey, baseLoadMsg);
  };
  video.onwaiting = () => {
    if (!state.player || video.dataset.sourceKey !== state.player.sourceKey) return;
    $("player-status").textContent = "";
    showPlayerOverlay("loading", "جارٍ التخزين المؤقت…", anime.thumbnail);
    startPlayerTimeout(sourceKey, "جارٍ التخزين المؤقت…");
  };
  video.onstalled = () => {
    if (!state.player || video.dataset.sourceKey !== state.player.sourceKey) return;
    if (!playerTimeoutTimer) startPlayerTimeout(sourceKey, "جارٍ تحميل الفيديو…");
  };
  video.ontimeupdate = () => {
    if (!state.player || video.dataset.sourceKey !== state.player.sourceKey) return;
    if (video.currentTime > 0 && !video.paused) {
      clearPlayerTimeout();
      showPlayerOverlay("hide");
      $("player-status").textContent = "";
    }
  };
  video.onplaying = () => {
    if (!state.player || video.dataset.sourceKey !== state.player.sourceKey) return;
    clearPlayerTimeout();
    showPlayerOverlay("hide");
    $("player-status").textContent = "";
  };
  video.onerror = () => {
    if (!state.player || video.dataset.sourceKey !== state.player.sourceKey) return;
    clearPlayerTimeout();
    $("player-status").textContent = "";
    showPlayerOverlay("error", "تعذر تشغيل الفيديو (قد يكون المصدر غير متاح أو محجوباً). جرّب إعادة المحاولة أو السيرفر البديل.", anime.thumbnail);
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

function closePlayer(opts = {}) {
  clearPlayerTimeout();
  showPlayerOverlay("hide");
  releaseWakeLock();
  exitPlayerFullscreenSafe();
  if (state.player) persistPlayer(false);
  const video = $("player-video");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  const prevAnime = state.player ? state.player.anime : null;
  state.player = null;
  $("player").classList.add("hidden");
  document.body.style.overflow = "";
  if (!opts.skipHistory) {
    if (state.current && !$("modal").classList.contains("hidden")) {
      pushUrlState({ anime: state.current.anime_id, title: state.current.title || "", source: state.current.source || "" });
    } else if (state.view === "favorites" || state.view === "continue" || state.view === "episodes") {
      pushUrlState({ view: state.view });
      if (state.view === "episodes") restoreEpisodesFeedScroll();
    } else if (prevAnime && $("search-section") && !$("search-section").classList.contains("hidden")) {
      pushUrlState({
        q: $("search-input")?.value.trim() || "",
        genre: $("filter-genre")?.value || "",
        year: $("filter-year")?.value || "",
        type: state.searchTypeFilter && state.searchTypeFilter !== "all" ? state.searchTypeFilter : "",
        sort: state.searchSort !== "relevance" ? state.searchSort : "",
      });
    } else {
      pushUrlState({});
    }
  }
}

function isPlayerFullscreenActive() {
  const container = $("player");
  return Boolean(
    state.videoNativeFs ||
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    (container && container.classList.contains("is-expanded"))
  );
}

function syncFullscreenButtons() {
  const active = isPlayerFullscreenActive();
  const container = $("player");
  if (container) container.classList.toggle("is-fs-active", active);
  const label = active ? "الخروج من ملء الشاشة" : "ملء الشاشة";
  const pageBtn = $("player-fullscreen");
  if (pageBtn) {
    pageBtn.textContent = active ? "✕" : "⛶";
    pageBtn.title = label;
    pageBtn.setAttribute("aria-label", label);
  }
  const floatBtn = $("player-fs-float");
  if (floatBtn) {
    floatBtn.title = label;
    floatBtn.setAttribute("aria-label", label);
    floatBtn.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function lockLandscapeOrientation() {
  try {
    if (screen.orientation && typeof screen.orientation.lock === "function") {
      screen.orientation.lock("landscape").catch(() => undefined);
    }
  } catch (error) {
    /* not supported on all browsers */
  }
}

function unlockOrientation() {
  try {
    if (screen.orientation && typeof screen.orientation.unlock === "function") {
      screen.orientation.unlock();
    }
  } catch (error) {
    /* ignore */
  }
}

function clearFsControlsTimer() {
  if (state.fsControlsTimer) {
    clearTimeout(state.fsControlsTimer);
    state.fsControlsTimer = null;
  }
}

function revealPlayerControls(autoHide = true) {
  const container = $("player");
  if (!container) return;
  container.classList.remove("controls-hidden");
  clearFsControlsTimer();
  const video = $("player-video");
  if (!autoHide || !isPlayerFullscreenActive()) return;
  if (video && video.paused) return;
  state.fsControlsTimer = setTimeout(() => {
    if (!isPlayerFullscreenActive()) return;
    if (video && video.paused) return;
    container.classList.add("controls-hidden");
  }, 3000);
}

function exitPlayerFullscreenSafe() {
  clearFsControlsTimer();
  const container = $("player");
  const video = $("player-video");
  const savedTime = video ? Number(video.currentTime) || 0 : 0;
  if (container) {
    container.classList.remove("is-expanded");
    container.classList.remove("controls-hidden");
  }
  unlockOrientation();
  if (state.videoNativeFs && video && typeof video.webkitExitFullscreen === "function") {
    try { video.webkitExitFullscreen(); } catch (error) { /* ignore */ }
  }
  state.videoNativeFs = false;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (fsEl) {
    const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
    if (exitFn) {
      Promise.resolve(exitFn.call(document)).catch(() => undefined);
    }
  }
  if (video && savedTime > 0 && Math.abs((Number(video.currentTime) || 0) - savedTime) > 1) {
    try { video.currentTime = savedTime; } catch (error) { /* ignore */ }
  }
  syncFullscreenButtons();
}

async function togglePlayerFullscreen() {
  const video = $("player-video");
  const container = $("player");
  if (!video || !container) return;
  const savedTime = Number(video.currentTime) || 0;

  if (isPlayerFullscreenActive()) {
    exitPlayerFullscreenSafe();
    return;
  }

  const reqFn = container.requestFullscreen || container.webkitRequestFullscreen || container.msRequestFullscreen;
  if (reqFn) {
    try {
      await Promise.resolve(reqFn.call(container));
      lockLandscapeOrientation();
      syncFullscreenButtons();
      revealPlayerControls(true);
      return;
    } catch (error) {
      /* fall through to expanded mode or iOS video fullscreen */
    }
  }

  // iOS Safari fallback: native <video> fullscreen
  if (typeof video.webkitEnterFullscreen === "function") {
    try {
      video.webkitEnterFullscreen();
      syncFullscreenButtons();
      return;
    } catch (error) {
      /* fall through to viewport-expanded fallback */
    }
  }

  // Guaranteed viewport-expanded fallback when real fullscreen is refused/unsupported
  container.classList.add("is-expanded");
  lockLandscapeOrientation();
  if (savedTime > 0 && Math.abs((Number(video.currentTime) || 0) - savedTime) > 1) {
    try { video.currentTime = savedTime; } catch (error) { /* ignore */ }
  }
  syncFullscreenButtons();
  revealPlayerControls(true);
  toast("تم تفعيل وضع المشغّل الموسّع (المتصفح منع ملء الشاشة الأصلي)");
}

function wirePlayer() {
  const video = $("player-video");
  const container = $("player");
  if (!video) return;
  setInterval(() => {
    if (!state.player || video.paused || video.ended) return;
    if (Date.now() - state.player.lastSaved < WATCH_SAVE_EVERY_MS) return;
    persistPlayer(false);
  }, 2000);
  video.addEventListener("play", () => {
    if (state.player) acquireWakeLock();
    revealPlayerControls(true);
  });
  video.addEventListener("pause", () => {
    releaseWakeLock();
    revealPlayerControls(false);
    if (state.player) persistPlayer(false);
  });
  video.addEventListener("ended", () => {
    releaseWakeLock();
    revealPlayerControls(false);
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
  $("player-close").addEventListener("click", () => closePlayer());
  $("player-fullscreen").addEventListener("click", togglePlayerFullscreen);
  $("player-fs-float")?.addEventListener("click", (event) => {
    event.stopPropagation();
    togglePlayerFullscreen();
  });
  if (container) {
    ["pointerdown", "touchstart", "mousemove", "click"].forEach((evt) => {
      container.addEventListener(evt, () => {
        if (isPlayerFullscreenActive()) revealPlayerControls(true);
      }, { passive: true });
    });
  }
  video.addEventListener("webkitbeginfullscreen", () => {
    state.videoNativeFs = true;
    lockLandscapeOrientation();
    syncFullscreenButtons();
    revealPlayerControls(true);
  });
  video.addEventListener("webkitendfullscreen", () => {
    state.videoNativeFs = false;
    clearFsControlsTimer();
    container?.classList.remove("controls-hidden");
    unlockOrientation();
    syncFullscreenButtons();
  });
  const onFsChange = () => {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl === video) state.videoNativeFs = true;
    else if (!fsEl) state.videoNativeFs = false;
    if (!isPlayerFullscreenActive()) {
      clearFsControlsTimer();
      container?.classList.remove("controls-hidden");
      unlockOrientation();
    } else {
      lockLandscapeOrientation();
      revealPlayerControls(true);
    }
    syncFullscreenButtons();
  };
  document.addEventListener("fullscreenchange", onFsChange);
  document.addEventListener("webkitfullscreenchange", onFsChange);
  let lastTapAt = 0;
  video.addEventListener("dblclick", (event) => {
    event.preventDefault();
    togglePlayerFullscreen();
  });
  video.addEventListener("touchend", (event) => {
    if (event.target && event.target.closest && event.target.closest("button")) return;
    const now = Date.now();
    if (now - lastTapAt < 300 && event.touches.length === 0) {
      event.preventDefault();
      togglePlayerFullscreen();
    }
    lastTapAt = now;
  }, { passive: false });
  $("player-retry")?.addEventListener("click", () => {
    if (!state.player) return;
    const { anime, episode, alt } = state.player;
    const resumeAt = Math.max(0, Number(video.currentTime) || state.player.resumeAt || 0);
    openPlayer(anime, episode, { resumeAt, alt: Boolean(alt), skipHistory: true });
  });
  $("player-alt-source")?.addEventListener("click", () => {
    if (!state.player) return;
    const { anime, episode, alt } = state.player;
    const nextAlt = !alt;
    const resumeAt = Math.max(0, Number(video.currentTime) || state.player.resumeAt || 0);
    toast(nextAlt ? "جارٍ التبديل إلى السيرفر البديل…" : "جارٍ العودة إلى السيرفر الأساسي…");
    openPlayer(anime, episode, { resumeAt, alt: nextAlt, skipHistory: true });
  });
  $("player-fallback-q")?.addEventListener("click", () => {
    if (!state.player) return;
    const cur = effectiveQuality();
    const nextQ = cur === "fhd" ? "hd" : "sd";
    setQuality(nextQ, false);
    const { anime, episode } = state.player;
    const resumeAt = Math.max(0, Number(video.currentTime) || state.player.resumeAt || 0);
    openPlayer(anime, episode, { resumeAt, quality: nextQ, skipHistory: true });
  });
  $("player-quality")?.addEventListener("change", (event) => {
    const chosen = event.target.value;
    setQuality(chosen, false);
    if (!state.player) return;
    const resumeAt = Math.max(0, Number(video.currentTime) || 0);
    const wasPaused = video.paused;
    const { anime, episode, alt } = state.player;
    const epParam = episodeParamForUrl(episode, anime);
    let newSrc;
    try {
      newSrc = watchUrl(anime.anime_id, epParam, anime.title, false, chosen, Boolean(alt));
    } catch (error) {
      toast(error.message);
      return;
    }
    state.player.resumeAt = resumeAt;
    const sourceKey = `${anime.anime_id}|${epParam}|${chosen}|${alt ? "alt" : "pri"}|${Date.now()}`;
    state.player.sourceKey = sourceKey;
    video.dataset.sourceKey = sourceKey;
    const label = `جارٍ التبديل إلى ${QUALITY_LABELS[effectiveQuality(chosen)]}…`;
    $("player-status").textContent = "";
    showPlayerOverlay("loading", `${label} (0 / 30 ثانية)`, anime.thumbnail);
    startPlayerTimeout(sourceKey, label);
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
    const isMov = isMovieEpisodeToken(episode, state.current);
    watchBtn.textContent = resumable ? `استكمال ${formatClock(entry.position)}` : (isMov ? "مشاهدة الفيلم كامل" : "مشاهدة");
    watchBtn.classList.toggle("resuming", resumable);
  }
  if (toggleBtn) {
    toggleBtn.textContent = watched ? "✓ تمت" : "☐ شوهدت";
    toggleBtn.classList.toggle("watched", watched);
    toggleBtn.title = watched ? "إلغاء تحديد المشاهدة" : "تحديد كمشاهد";
  }
}

/* ------------------------------------------------------------------ modal */

const AR_STORY_CACHE_KEY = "rokanime.arStory.v1";

function isMostlyArabic(text) {
  const s = String(text || "");
  const ar = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const lat = (s.match(/[A-Za-z]/g) || []).length;
  return ar > 0 && ar >= lat * 0.6;
}

function loadArStoryCache() {
  try {
    const raw = localStorage.getItem(AR_STORY_CACHE_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    if (obj && typeof obj === "object") state.translateCache = obj;
  } catch (error) {
    state.translateCache = {};
  }
}

function saveArStoryCache() {
  try {
    const keys = Object.keys(state.translateCache);
    if (keys.length > 80) {
      const keep = {};
      keys.slice(-60).forEach((k) => { keep[k] = state.translateCache[k]; });
      state.translateCache = keep;
    }
    localStorage.setItem(AR_STORY_CACHE_KEY, JSON.stringify(state.translateCache));
  } catch (error) {
    /* ignore quota */
  }
}

async function translateToArabic(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  if (isMostlyArabic(raw)) return raw;
  const cacheKey = raw.slice(0, 120).toLowerCase();
  if (state.translateCache[cacheKey]) return state.translateCache[cacheKey];
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 7000) : null;
  try {
    const trimmed = raw.slice(0, 1600);
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ar&dt=t&q=${encodeURIComponent(trimmed)}`;
    const res = await fetch(url, { signal: controller ? controller.signal : undefined });
    if (!res.ok) return "";
    const data = await res.json();
    const out = Array.isArray(data && data[0])
      ? data[0].map((part) => (part && part[0] ? String(part[0]) : "")).join("").trim()
      : "";
    if (!out || !isMostlyArabic(out)) return "";
    state.translateCache[cacheKey] = out;
    saveArStoryCache();
    return out;
  } catch (error) {
    return "";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function renderStoryBlock(arText, mode = "ready") {
  const wrap = $("modal-story-wrap");
  const storyEl = $("modal-story");
  const toggleBtn = $("modal-story-toggle");
  if (!wrap || !storyEl) return;
  wrap.classList.remove("hidden");
  storyEl.classList.remove("is-collapsed", "is-muted");
  if (toggleBtn) toggleBtn.classList.add("hidden");

  if (mode === "loading") {
    storyEl.classList.add("is-muted");
    storyEl.innerHTML = `<p>جارٍ تجهيز الوصف العربي…</p>`;
    return;
  }
  const clean = String(arText || "").trim();
  if (!clean || !isMostlyArabic(clean)) {
    storyEl.classList.add("is-muted");
    storyEl.innerHTML = `<p>لا يتوفر وصف عربي لهذا الأنمي حالياً.</p>`;
    return;
  }
  const paragraphs = clean
    .split(/\n{2,}|(?<=[.؟!])\s{1,}(?=[^\s])/)
    .reduce((acc, part) => {
      const p = part.trim();
      if (!p) return acc;
      if (acc.length && acc[acc.length - 1].length < 180) {
        acc[acc.length - 1] += " " + p;
      } else {
        acc.push(p);
      }
      return acc;
    }, []);
  storyEl.innerHTML = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
  const isLong = clean.length > 230 || paragraphs.length > 2;
  if (isLong && toggleBtn) {
    storyEl.classList.toggle("is-collapsed", !state.storyExpanded);
    toggleBtn.textContent = state.storyExpanded ? "عرض أقل" : "عرض المزيد";
    toggleBtn.classList.remove("hidden");
    toggleBtn.onclick = () => {
      state.storyExpanded = !state.storyExpanded;
      storyEl.classList.toggle("is-collapsed", !state.storyExpanded);
      toggleBtn.textContent = state.storyExpanded ? "عرض أقل" : "عرض المزيد";
    };
  }
}

function paintModalHeader(item) {
  const posterEl = $("modal-poster");
  if (posterEl) {
    if (item.thumbnail) {
      posterEl.style.backgroundImage = `url('${String(item.thumbnail).replace(/'/g, "%27")}')`;
      posterEl.classList.remove("hidden");
    } else {
      posterEl.style.backgroundImage = "";
      posterEl.classList.add("hidden");
    }
  }
  const titleEl = $("modal-title");
  if (titleEl) titleEl.textContent = item.title || item.anime_id;
  const badgesEl = $("modal-badges");
  if (badgesEl) {
    const scoreText = formatScore(item.score);
    const airedText = formatAiredAr(item.aired);
    const parts = [];
    if (scoreText) parts.push(`<span class="meta-badge score">★ ${escapeHtml(scoreText)}</span>`);
    if (airedText) parts.push(`<span class="meta-badge">${escapeHtml(airedText)}</span>`);
    if (item.type) parts.push(`<span class="meta-badge">${escapeHtml(formatTypeAr(item.type))}</span>`);
    if (!isMovieAnime(item) && (item.episodes || item.episodes_total)) {
      parts.push(`<span class="meta-badge">${escapeHtml(String(item.episodes || item.episodes_total))} حلقة</span>`);
    }
    badgesEl.innerHTML = parts.join("");
  }
  const metaEl = $("modal-meta");
  if (metaEl) metaEl.textContent = formatGenresAr(item.genres, 6);
  const rawStory = String(item.synopsis_ar || item.synopsis || item.story || "").trim();
  if (rawStory && isMostlyArabic(rawStory)) {
    renderStoryBlock(rawStory, "ready");
  } else {
    renderStoryBlock("", "loading");
  }
}

function stripHtmlText(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchAnilistByQuery(searchStr, timeoutMs = 5000) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const query = `query ($search: String) { Media(search: $search, type: ANIME) { description(asHtml: false) } }`;
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { search: searchStr } }),
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) return "";
    const json = await res.json();
    return stripHtmlText(json && json.data && json.data.Media && json.data.Media.description);
  } catch (error) {
    return "";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchAnilistSynopsisClient(title) {
  const clean = String(title || "").trim();
  if (!clean) return "";
  const key = clean.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(state.synopsisCache, key)) {
    return state.synopsisCache[key];
  }
  const candidates = [clean];
  const noMovie = clean.replace(/\b(the\s+)?movie\b|\bfilm\b/gi, "").replace(/\s*:\s*/g, ": ").replace(/\s{2,}/g, " ").trim();
  if (noMovie && noMovie.toLowerCase() !== key) candidates.push(noMovie);
  const rezeFix = noMovie.replace(/\bReze-hen\b/i, "Reze Arc");
  if (rezeFix && !candidates.some((c) => c.toLowerCase() === rezeFix.toLowerCase())) candidates.push(rezeFix);
  const baseColon = clean.split(":")[0].replace(/\b(the\s+)?movie\b|\bfilm\b/gi, "").trim();
  if (baseColon && baseColon.length >= 3 && !candidates.some((c) => c.toLowerCase() === baseColon.toLowerCase())) {
    candidates.push(baseColon);
  }
  for (const cand of candidates) {
    const desc = await fetchAnilistByQuery(cand);
    if (desc) {
      state.synopsisCache[key] = desc;
      return desc;
    }
  }
  state.synopsisCache[key] = "";
  return "";
}

async function ensureArabicStoryForCurrent(targetId) {
  if (!state.current || state.current.anime_id !== targetId) return;
  const existingAr = String(state.current.synopsis_ar || "").trim();
  if (existingAr && isMostlyArabic(existingAr)) {
    renderStoryBlock(existingAr, "ready");
    return;
  }
  let sourceText = String(state.current.synopsis || state.current.story || "").trim();
  if (sourceText && isMostlyArabic(sourceText)) {
    state.current.synopsis_ar = sourceText;
    renderStoryBlock(sourceText, "ready");
    return;
  }
  renderStoryBlock("", "loading");
  if (!sourceText && state.current.title) {
    sourceText = await fetchAnilistSynopsisClient(state.current.title);
    if (!state.current || state.current.anime_id !== targetId) return;
  }
  if (!sourceText) {
    renderStoryBlock("", "empty");
    return;
  }
  const translated = await translateToArabic(sourceText);
  if (!state.current || state.current.anime_id !== targetId) return;
  if (translated) {
    state.current.synopsis_ar = translated;
    renderStoryBlock(translated, "ready");
  } else {
    renderStoryBlock("", "empty");
  }
}

async function openAnime(item, opts = {}) {
  state.storyExpanded = false;
  state.current = Object.assign({}, item);
  paintModalHeader(state.current);
  $("modal").classList.remove("hidden");
  closeTrailer();
  $("related-panel").classList.add("hidden");
  $("related-grid").innerHTML = "";
  syncModalFavorite();
  setQuality(state.quality, true);
  if (!opts.skipHistory) {
    pushUrlState({
      anime: item.anime_id,
      title: item.title || "",
      source: item.source || (String(item.anime_id).startsWith("aw:") ? "animewitcher" : "animeify"),
    });
  }
  const grid = $("episode-grid");
  grid.innerHTML = `<div class="state-box"><div class="spinner small"></div><span>جارٍ تحميل الحلقات…</span></div>`;
  try {
    const data = await api("/api/anime", {
      id: item.anime_id,
      source: item.source || (String(item.anime_id).startsWith("aw:") ? "animewitcher" : "animeify"),
      title: item.title || "",
    });
    if (!state.current || state.current.anime_id !== item.anime_id) return;
    if (data.title && (!state.current.title || state.current.title === state.current.anime_id)) {
      state.current.title = data.title;
    }
    if (data.thumbnail && !state.current.thumbnail) state.current.thumbnail = data.thumbnail;
    if (data.score && !state.current.score) state.current.score = data.score;
    if (data.aired && !state.current.aired) state.current.aired = data.aired;
    if (data.type && !state.current.type) state.current.type = data.type;
    if (data.is_movie) state.current.is_movie = true;
    if (data.genres && !state.current.genres) state.current.genres = data.genres;
    if (data.studio && !state.current.studio) state.current.studio = data.studio;
    if (data.episodes_total && !state.current.episodes) state.current.episodes = data.episodes_total;
    if (data.synopsis && !state.current.synopsis) state.current.synopsis = data.synopsis;
    paintModalHeader(state.current);
    syncModalFavorite();
    state.episodesCache[item.anime_id] = data.episodes || [];
    renderEpisodes(data.episodes || []);
    ensureArabicStoryForCurrent(item.anime_id);
  } catch (error) {
    if (!state.current || state.current.anime_id !== item.anime_id) return;
    grid.innerHTML = `<div class="state-box error"><p>تعذر تحميل الحلقات: ${escapeHtml(error.message)}</p><button type="button" class="ghost small" id="episodes-retry">إعادة المحاولة</button></div>`;
    $("episodes-retry")?.addEventListener("click", () => openAnime(state.current, { skipHistory: true }));
    ensureArabicStoryForCurrent(item.anime_id);
  }
}

function closeModal(opts = {}) {
  closeTrailer();
  $("modal")?.classList.add("hidden");
  state.current = null;
  if (!opts.skipHistory) {
    if (state.view === "favorites" || state.view === "continue" || state.view === "episodes") {
      pushUrlState({ view: state.view });
      if (state.view === "episodes") restoreEpisodesFeedScroll();
    } else if ($("search-section") && !$("search-section").classList.contains("hidden")) {
      pushUrlState({
        q: $("search-input")?.value.trim() || "",
        genre: $("filter-genre")?.value || "",
        year: $("filter-year")?.value || "",
        type: state.searchTypeFilter && state.searchTypeFilter !== "all" ? state.searchTypeFilter : "",
        sort: state.searchSort !== "relevance" ? state.searchSort : "",
      });
    } else {
      pushUrlState({});
    }
  }
}

function renderEpisodes(episodes) {
  const grid = $("episode-grid");
  grid.innerHTML = "";
  if (!episodes.length) {
    grid.innerHTML = `<div class="state-box"><p>لا توجد حلقات متاحة لهذا الأنمي.</p><button type="button" class="ghost small" id="episodes-empty-retry">إعادة المحاولة</button></div>`;
    $("episodes-empty-retry")?.addEventListener("click", () => {
      if (state.current) openAnime(state.current, { skipHistory: true });
    });
    return;
  }
  episodes.forEach((episode) => grid.appendChild(episodeCard(episode)));
}

function episodeCard(episode) {
  const card = document.createElement("div");
  card.className = "ep-card";
  card.dataset.episode = episode.episode;
  const tiers = ["fhd", "hd", "sd"].filter((tier) => episode.hosts && episode.hosts[tier]).map((tier) => QUALITY_LABELS[tier]);
  const isMov = isMovieEpisodeToken(episode.episode, state.current);
  const epText = epLabelText(episode.episode, state.current);
  const animeLabel = `${(state.current && state.current.title) || "أنمي"} ${epText}`;
  card.innerHTML = `
    <div class="num">${epLabelHtml(episode.episode, state.current)}</div>
    <span class="watched-badge hidden">✓ تمت المشاهدة</span>
    <div class="hosts">${hostBadges(episode.hosts) || "لا سيرفرات"}</div>
    <div class="quality-tag">${tiers.length ? tiers.join(" · ") : "—"}</div>
    <div class="watch-progress"><i></i></div>
    <div class="watch-row">
      <button class="watch-btn" type="button" aria-label="مشاهدة ${escapeHtml(animeLabel)}">${isMov ? "مشاهدة الفيلم كامل" : "مشاهدة"}</button>
      <button class="ep-download" type="button" title="${isMov ? "تنزيل الفيلم كامل" : "تنزيل الحلقة"}" aria-label="تحميل ${escapeHtml(animeLabel)}">تنزيل</button>
      <button class="watched-toggle" type="button" title="تحديد كمشاهد" aria-label="تحديد ${escapeHtml(animeLabel)} كمشاهد">☐ شوهدت</button>
    </div>`;
  card.querySelector(".watch-btn").addEventListener("click", (event) => {
    event.stopPropagation();
    openPlayer(state.current, episode.episode);
  });
  card.querySelector(".ep-download").addEventListener("click", (event) => {
    event.stopPropagation();
    triggerEpisodeDownload(state.current, episode.episode, state.quality);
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

/* -------------------------------------------------- local smart recommendations */

function normRecTitle(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function loadDismissedRecs() {
  try {
    const raw = localStorage.getItem(DISMISSED_RECS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    state.dismissedRecs = new Set(Array.isArray(list) ? list.map((x) => String(x)) : []);
  } catch (error) {
    state.dismissedRecs = new Set();
  }
}

function saveDismissedRecs() {
  try {
    localStorage.setItem(DISMISSED_RECS_KEY, JSON.stringify(Array.from(state.dismissedRecs)));
  } catch (error) {
    /* ignore storage quota */
  }
}

function isDismissedRec(item) {
  if (!item) return false;
  if (item.anime_id && state.dismissedRecs.has(`id:${String(item.anime_id)}`)) return true;
  const nt = normRecTitle(item.title);
  if (nt && state.dismissedRecs.has(`t:${nt}`)) return true;
  return false;
}

function dismissRecommendation(item) {
  if (!item) return;
  if (item.anime_id) state.dismissedRecs.add(`id:${String(item.anime_id)}`);
  const nt = normRecTitle(item.title);
  if (nt) state.dismissedRecs.add(`t:${nt}`);
  saveDismissedRecs();
  renderSmartRecommendations();
  toast("تم إخفاء الاقتراح ولن يظهر مجدداً");
}

function splitGenresList(text) {
  return [...new Set(
    String(text || "")
      .split(/[,·/|]+/)
      .map((g) => genreLabelAr(g))
      .filter(Boolean)
  )];
}

function splitStudiosList(text) {
  return [...new Set(
    String(text || "")
      .split(/[,·/|]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  )];
}

function collectLocalCatalogPool() {
  const byKey = new Map();
  const add = (item) => {
    if (!item || !item.anime_id) return;
    const nt = normRecTitle(item.title) || String(item.anime_id);
    const existing = byKey.get(nt);
    if (!existing) {
      byKey.set(nt, Object.assign({}, item));
      return;
    }
    if (!existing.genres && item.genres) existing.genres = item.genres;
    if (!existing.studio && item.studio) existing.studio = item.studio;
    if (!existing.aired && item.aired) existing.aired = item.aired;
    if (!existing.score && item.score) existing.score = item.score;
    if (!existing.thumbnail && item.thumbnail) existing.thumbnail = item.thumbnail;
    if (!existing.type && item.type) existing.type = item.type;
  };
  (state.catalogPool || []).forEach(add);
  (state.homeAnime || []).forEach(add);
  (state.homeEpisodes || []).forEach((entry) => entry && entry.anime && add(entry.anime));
  (state.episodesFeed.items || []).forEach((entry) => entry && entry.anime && add(entry.anime));
  return Array.from(byKey.values());
}

function buildLocalUserPreferenceProfile() {
  const excludedIds = new Set();
  const excludedTitles = new Set();
  const genreWeights = new Map();
  const genreSources = new Map();
  const studioWeights = new Map();
  const studioSources = new Map();
  const yearWeights = new Map();
  const yearSources = new Map();
  const typeWeights = new Map();
  const sourceProfiles = [];

  const registerSignal = (meta, weight, kind) => {
    if (!meta) return;
    const aid = String(meta.anime_id || meta.animeId || "").trim();
    const title = String(meta.title || "").trim();
    const nt = normRecTitle(title);
    if (aid) excludedIds.add(aid);
    if (nt) excludedTitles.add(nt);

    // Enrich missing metadata from already-loaded local catalog (still 100% local).
    const enriched = aid ? (lookupAnimeMeta(aid) || {}) : {};
    const genres = splitGenresList(meta.genres || enriched.genres || "");
    const studios = splitStudiosList(meta.studio || enriched.studio || "");
    const year = extractYear(meta.aired || enriched.aired || "");
    const type = formatTypeAr(meta.type || enriched.type || "");
    const displayTitle = title || enriched.title || aid;

    if (!genres.length && !studios.length && !year) return;
    sourceProfiles.push({ title: displayTitle, kind, weight, genres, studios, year, type });

    genres.forEach((g) => {
      genreWeights.set(g, (genreWeights.get(g) || 0) + weight);
      if (!genreSources.has(g) || kind === "fav") genreSources.set(g, { title: displayTitle, kind });
    });
    studios.forEach((s) => {
      const k = s.toLowerCase();
      studioWeights.set(k, (studioWeights.get(k) || 0) + weight);
      if (!studioSources.has(k) || kind === "fav") studioSources.set(k, { label: s, title: displayTitle, kind });
    });
    if (year > 0) {
      yearWeights.set(year, (yearWeights.get(year) || 0) + weight);
      if (!yearSources.has(year) || kind === "fav") yearSources.set(year, { title: displayTitle, kind });
    }
    if (type) typeWeights.set(type, (typeWeights.get(type) || 0) + weight);
  };

  (state.favoriteItems || []).forEach((fav) => registerSignal(fav, 1.5, "fav"));

  const seenWatchAnime = new Set();
  Object.values(state.watch || {})
    .filter((w) => w && w.animeId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .forEach((w) => {
      const aid = String(w.animeId);
      if (seenWatchAnime.has(aid)) return;
      seenWatchAnime.add(aid);
      registerSignal(w, w.watched ? 1.2 : 1.0, "watch");
    });

  return {
    excludedIds,
    excludedTitles,
    genreWeights,
    genreSources,
    studioWeights,
    studioSources,
    yearWeights,
    yearSources,
    typeWeights,
    sourceProfiles,
    hasSignals: sourceProfiles.length > 0,
  };
}

function scoreLocalRecommendation(candidate, profile) {
  const cGenres = splitGenresList(candidate.genres);
  const cStudios = splitStudiosList(candidate.studio);
  const cYear = extractYear(candidate.aired);
  const cType = formatTypeAr(candidate.type);
  const cScore = parseFloat(formatScore(candidate.score)) || 0;

  let similarity = 0;
  let bestGenre = "";
  let bestGenreW = 0;
  cGenres.forEach((g) => {
    const w = profile.genreWeights.get(g) || 0;
    if (w > 0) {
      similarity += Math.min(w, 3) * 4;
      if (w > bestGenreW) {
        bestGenreW = w;
        bestGenre = g;
      }
    }
  });

  let bestStudioKey = "";
  let bestStudioW = 0;
  cStudios.forEach((s) => {
    const k = s.toLowerCase();
    const w = profile.studioWeights.get(k) || 0;
    if (w > 0) {
      similarity += Math.min(w, 3) * 5;
      if (w > bestStudioW) {
        bestStudioW = w;
        bestStudioKey = k;
      }
    }
  });

  let bestYearMatch = 0;
  if (cYear > 0) {
    if (profile.yearWeights.has(cYear)) {
      similarity += 2.5;
      bestYearMatch = cYear;
    } else {
      for (const [py] of profile.yearWeights.entries()) {
        if (Math.abs(py - cYear) <= 2) {
          similarity += 1.2;
          bestYearMatch = py;
          break;
        }
      }
    }
  }

  if (cType && profile.typeWeights.has(cType)) similarity += 0.8;

  // Find closest individual anime from favorites/watch for a crisp "لأنك شاهدت/فضّلت X" reason.
  let bestSource = null;
  let bestSourceOverlap = 0;
  profile.sourceProfiles.forEach((src) => {
    let overlap = 0;
    cGenres.forEach((g) => { if (src.genres.includes(g)) overlap += 2; });
    cStudios.forEach((s) => { if (src.studios.some((x) => x.toLowerCase() === s.toLowerCase())) overlap += 3; });
    if (cYear > 0 && src.year > 0 && Math.abs(cYear - src.year) <= 1) overlap += 1;
    if (overlap > bestSourceOverlap) {
      bestSourceOverlap = overlap;
      bestSource = src;
    }
  });

  let reason = "";
  if (bestSource && bestSourceOverlap >= 4 && bestSource.title) {
    reason = bestSource.kind === "fav"
      ? `لأنك فضّلت ${bestSource.title}`
      : `لأنك شاهدت ${bestSource.title}`;
  } else if (bestStudioKey) {
    const src = profile.studioSources.get(bestStudioKey);
    reason = `نفس الاستوديو: ${(src && src.label) || cStudios[0]}`;
  } else if (bestGenre) {
    const src = profile.genreSources.get(bestGenre);
    reason = src && src.kind === "fav"
      ? `مشابه لمفضلتك في ${bestGenre}`
      : `مشابه لاهتمامك في ${bestGenre}`;
  } else if (bestYearMatch) {
    reason = `من نفس فترة ${bestYearMatch}`;
  }

  const totalScore = similarity + (cScore / 10) * 1.5;
  return { similarity, totalScore, reason };
}

function renderSmartRecommendations() {
  const section = $("smart-recs-section");
  const grid = $("smart-recs-grid");
  const noteEl = $("smart-recs-note");
  const badgeEl = $("smart-recs-badge");
  const countEl = $("smart-recs-count");
  if (!section || !grid) return;

  if (!state.homeLoaded) {
    section.classList.remove("hidden");
    grid.innerHTML = skeletonCardsHtml(6);
    if (noteEl) noteEl.classList.add("hidden");
    if (badgeEl) badgeEl.classList.add("hidden");
    if (countEl) countEl.textContent = "";
    return;
  }

  const pool = collectLocalCatalogPool();
  const profile = buildLocalUserPreferenceProfile();
  const eligible = pool.filter((item) => {
    if (!item || !item.anime_id) return false;
    if (profile.excludedIds.has(String(item.anime_id))) return false;
    const nt = normRecTitle(item.title);
    if (nt && profile.excludedTitles.has(nt)) return false;
    if (isDismissedRec(item)) return false;
    return true;
  });

  let picks = [];
  let personalized = false;

  if (profile.hasSignals) {
    const scored = eligible
      .map((item) => ({ item, meta: scoreLocalRecommendation(item, profile) }))
      .filter((entry) => entry.meta.similarity > 0)
      .sort((a, b) => (b.meta.totalScore - a.meta.totalScore) || (b.meta.similarity - a.meta.similarity));
    if (scored.length > 0) {
      personalized = true;
      picks = scored.slice(0, 12).map((entry) => Object.assign({}, entry.item, { reason: entry.meta.reason }));
    }
  }

  if (!personalized) {
    picks = eligible
      .slice()
      .sort((a, b) => (parseFloat(formatScore(b.score)) || 0) - (parseFloat(formatScore(a.score)) || 0))
      .slice(0, 8)
      .map((item) => Object.assign({}, item, { reason: "من الأعلى تقييماً" }));
  }

  grid.innerHTML = "";
  if (!picks.length) {
    if (noteEl) {
      noteEl.textContent = "لا توجد مقترحات متاحة حالياً بعد استبعاد الأعمال المشاهدة أو المخفية.";
      noteEl.classList.remove("hidden");
    }
    if (badgeEl) badgeEl.classList.add("hidden");
    if (countEl) countEl.textContent = "";
    return;
  }

  picks.forEach((item) => {
    grid.appendChild(animeCard(item, { dismissable: true, onDismiss: dismissRecommendation }));
  });

  if (badgeEl) badgeEl.classList.toggle("hidden", !personalized);
  if (noteEl) {
    if (!personalized) {
      noteEl.textContent = profile.hasSignals
        ? "لا توجد تطابقات كافية بعد، هذه اقتراحات عامة من الأعلى تقييماً."
        : "أضف أنمي للمفضلة أو شاهد حلقة لتظهر لك مقترحات مخصصة لذوقك (تُحسب محلياً بالكامل داخل متصفحك).";
      noteEl.classList.remove("hidden");
    } else {
      noteEl.classList.add("hidden");
    }
  }
  if (countEl) countEl.textContent = `${picks.length} اقتراح`;
  section.classList.remove("hidden");
}

function loadRecommendations() {
  renderSmartRecommendations();
}

function classifyItemType(item) {
  const t = formatTypeAr(item && item.type).toLowerCase();
  if (t === "فيلم" || t === "movie" || t === "film") return "movie";
  return "series";
}

function matchesTypeFilter(item, filter) {
  if (!filter || filter === "all") return true;
  return classifyItemType(item) === filter;
}

function countByType(items) {
  const res = { all: 0, series: 0, movie: 0 };
  (items || []).forEach((item) => {
    if (!item) return;
    res.all += 1;
    if (classifyItemType(item) === "movie") res.movie += 1;
    else res.series += 1;
  });
  return res;
}

function updateSearchTypeTabsUI() {
  const active = state.searchTypeFilter || "all";
  const searchCounts = countByType(state.searchResults);
  const q = $("search-input")?.value.trim() || "";
  const g = $("filter-genre")?.value || "";
  const y = $("filter-year")?.value || "";
  document.querySelectorAll("#search-type-tabs .type-tab").forEach((el) => {
    const t = el.dataset.searchType || "all";
    const isActive = t === active;
    el.classList.toggle("active", isActive);
    el.setAttribute("aria-selected", isActive ? "true" : "false");
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (g) params.set("genre", g);
    if (y) params.set("year", y);
    if (t !== "all") params.set("type", t);
    if (state.searchSort && state.searchSort !== "relevance") params.set("sort", state.searchSort);
    el.href = params.toString() ? `./?${params.toString()}` : "./";
  });
  ["all", "series", "movie"].forEach((t) => {
    const span = document.querySelector(`[data-search-count="${t}"]`);
    if (span) span.textContent = searchCounts.all ? `(${searchCounts[t]})` : "";
  });
}

function setSearchTypeFilter(type) {
  const next = type === "series" || type === "movie" ? type : "all";
  state.searchTypeFilter = next;
  state.searchShown = SEARCH_PAGE_SIZE;
  const q = $("search-input")?.value.trim() || "";
  const g = $("filter-genre")?.value || "";
  const y = $("filter-year")?.value || "";
  if (q || g || y) {
    pushUrlState({
      q,
      genre: g,
      year: y,
      type: next !== "all" ? next : "",
      sort: state.searchSort && state.searchSort !== "relevance" ? state.searchSort : "",
    });
  }
  renderFilterChips(q, g, y);
  renderSearchResults();
}

function skeletonCardsHtml(n = 8) {
  return Array.from({ length: n }, () => `<div class="skeleton-card" aria-hidden="true"></div>`).join("");
}

function skeletonRowsHtml(n = 4) {
  return Array.from({ length: n }, () => `<div class="skeleton-row" aria-hidden="true"></div>`).join("");
}

function sortedHomeEpisodes() {
  const list = [...state.homeEpisodes];
  list.sort(compareLatestEpisodes);
  return list;
}

function episodeUniqueKey(entry) {
  const ep = (entry && entry.episode) || {};
  const an = (entry && entry.anime) || {};
  if (ep.id !== undefined && ep.id !== null && String(ep.id) !== "") return `eid:${String(ep.id)}`;
  return `ae:${String(an.anime_id || "")}|${String(ep.episode || "")}`;
}

function saveEpisodesFeedSnapshot() {
  const feed = state.episodesFeed;
  const scrollY = Math.max(0, Math.round(window.scrollY || 0));
  feed.scrollY = scrollY;
  try {
    sessionStorage.setItem(EPISODES_STATE_KEY, JSON.stringify({
      count: feed.items.length,
      scrollY,
    }));
  } catch (error) {
    /* ignore quota/private mode */
  }
}

function loadEpisodesFeedSnapshot() {
  try {
    const raw = sessionStorage.getItem(EPISODES_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    return null;
  }
}

function restoreEpisodesFeedScroll() {
  const y = state.episodesFeed.scrollY || 0;
  if (y <= 0) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: "auto" });
    });
  });
}

function setupEpisodesObserver() {
  if (state.episodesObserver) {
    state.episodesObserver.disconnect();
    state.episodesObserver = null;
  }
  const sentinel = $("episodes-sentinel");
  if (!sentinel || typeof IntersectionObserver === "undefined") return;
  state.episodesObserver = new IntersectionObserver(
    (entries) => {
      if (state.view !== "episodes") return;
      if (entries.some((e) => e.isIntersecting)) {
        loadMoreEpisodesBatch();
      }
    },
    { root: null, rootMargin: "320px 0px", threshold: 0 }
  );
  state.episodesObserver.observe(sentinel);
}

async function loadMoreEpisodesBatch(opts = {}) {
  const feed = state.episodesFeed;
  if (feed.loading || !feed.hasMore) return;
  if (!workerBase()) return;
  feed.loading = true;
  feed.error = "";
  renderEpisodesPage();
  const from = feed.nextFrom;
  try {
    const data = await api("/api/episodes", { mode: "season", from, limit: EPISODES_BATCH_SIZE });
    const incoming = Array.isArray(data.episodes) ? data.episodes : [];
    const windowIdx = Number.isFinite(Number(data.window_index)) ? Number(data.window_index) : 0;
    const batchItems = [];
    let added = 0;
    incoming.forEach((entry) => {
      const key = episodeUniqueKey(entry);
      if (feed.seenIds.has(key)) return;
      feed.seenIds.add(key);
      batchItems.push(Object.assign({}, entry, { _window: windowIdx }));
      added += 1;
    });
    // Sort strictly within each fetched window so earlier visible items never jump
    // when scrolling into a subsequent 600-episode window.
    if (batchItems.length) {
      batchItems.sort(compareLatestEpisodes);
      feed.items.push(...batchItems);
    }
    feed.nextFrom = Number.isFinite(Number(data.next_from)) ? Number(data.next_from) : from + incoming.length;
    feed.hasMore = Boolean(data.has_more) && incoming.length > 0 && added > 0;
    feed.loadedOnce = true;
    saveEpisodesFeedSnapshot();
    renderSmartRecommendations();
  } catch (error) {
    feed.error = error.message || "تعذر تحميل الحلقات";
    feed.loadedOnce = true;
  } finally {
    feed.loading = false;
    renderEpisodesPage();
    if (feed.restoreScrollPending) {
      if (feed.items.length < feed.restoreTargetCount && feed.hasMore && !feed.error) {
        setTimeout(() => loadMoreEpisodesBatch(), 50);
      } else {
        feed.restoreScrollPending = false;
        restoreEpisodesFeedScroll();
      }
    } else if (state.view === "episodes" && feed.hasMore && !feed.error && !opts.noAutoChain) {
      const sentinel = $("episodes-sentinel");
      if (sentinel) {
        const rect = sentinel.getBoundingClientRect();
        if (rect.top < window.innerHeight + 240) {
          setTimeout(() => loadMoreEpisodesBatch({ noAutoChain: true }), 80);
        }
      }
    }
  }
}

function initEpisodesFeed(opts = {}) {
  const feed = state.episodesFeed;
  setupEpisodesObserver();
  if (feed.loadedOnce && feed.items.length > 0 && !opts.reset) {
    renderEpisodesPage();
    if (feed.scrollY > 0) restoreEpisodesFeedScroll();
    return;
  }
  const snap = !opts.reset ? loadEpisodesFeedSnapshot() : null;
  feed.items = [];
  feed.seenIds = new Set();
  feed.nextFrom = 0;
  feed.hasMore = true;
  feed.loading = false;
  feed.loadedOnce = false;
  feed.error = "";
  if (snap && Number(snap.scrollY) > 0) {
    feed.scrollY = Number(snap.scrollY) || 0;
    feed.restoreTargetCount = Math.min(250, Math.max(EPISODES_BATCH_SIZE, Number(snap.count) || EPISODES_BATCH_SIZE));
    feed.restoreScrollPending = true;
  } else {
    feed.scrollY = 0;
    feed.restoreTargetCount = 0;
    feed.restoreScrollPending = false;
  }
  renderEpisodesPage();
  loadMoreEpisodesBatch();
}

function renderEpisodesPage() {
  const listEl = $("episodes-page-list");
  const countEl = $("episodes-page-count");
  const loadingEl = $("episodes-loading");
  const endEl = $("episodes-end");
  const errBox = $("episodes-batch-error");
  const errMsg = $("episodes-batch-error-msg");
  if (!listEl) return;

  const feed = state.episodesFeed;
  if (!feed.loadedOnce && feed.items.length === 0) {
    listEl.innerHTML = skeletonRowsHtml(8);
    if (countEl) countEl.textContent = "";
    if (loadingEl) loadingEl.classList.add("hidden");
    if (endEl) endEl.classList.add("hidden");
    if (errBox) errBox.classList.add("hidden");
    return;
  }

  listEl.innerHTML = "";
  let prevSeasonKey = null;
  let prevWindow = null;
  feed.items.forEach((entry) => {
    const sKey = episodeSeasonKey(entry);
    const wIdx = Number.isFinite(entry._window) ? entry._window : 0;
    if (sKey !== prevSeasonKey || wIdx !== prevWindow) {
      const hdr = document.createElement("div");
      hdr.className = "ep-season-header";
      const sLabel = episodeSeasonLabel(entry);
      const countInGroup = feed.items.filter((x) => episodeSeasonKey(x) === sKey && (Number.isFinite(x._window) ? x._window : 0) === wIdx).length;
      hdr.innerHTML = `<span>${escapeHtml(sLabel)}</span><span class="ep-season-sub">${countInGroup} حلقة</span>`;
      listEl.appendChild(hdr);
      prevSeasonKey = sKey;
      prevWindow = wIdx;
    }
    listEl.appendChild(episodeRow(entry, true));
  });

  if (!feed.items.length && !feed.loading) {
    if (feed.error) {
      listEl.innerHTML = `<div class="state-box error"><p>تعذر تحميل الحلقات: ${escapeHtml(feed.error)}</p><button type="button" class="ghost small" id="episodes-init-retry">إعادة المحاولة</button></div>`;
      $("episodes-init-retry")?.addEventListener("click", () => initEpisodesFeed({ reset: true }));
    } else {
      listEl.innerHTML = `<div class="state-box"><p>لا توجد حلقات جديدة حالياً.</p></div>`;
    }
  }
  if (countEl) countEl.textContent = feed.items.length ? `${feed.items.length} حلقة` : "";
  if (loadingEl) loadingEl.classList.toggle("hidden", !(feed.loading && feed.items.length > 0));
  if (errBox) {
    const showBatchErr = Boolean(feed.error && feed.items.length > 0);
    errBox.classList.toggle("hidden", !showBatchErr);
    if (showBatchErr && errMsg) errMsg.textContent = `تعذر تحميل الدفعة التالية: ${feed.error}`;
  }
  if (endEl) endEl.classList.toggle("hidden", feed.hasMore || feed.loading || feed.items.length === 0 || Boolean(feed.error));
}

function renderHomeLists() {
  const episodesSec = $("episodes-section");
  const episodesList = $("episodes-list");
  const episodesAllBtn = $("episodes-all-btn");
  const animeGrid = $("anime-grid");
  const animeTitle = $("anime-section-title");
  const anCount = $("anime-count");

  if (!state.homeLoaded) {
    if (episodesSec) episodesSec.classList.remove("hidden");
    if (episodesList) episodesList.innerHTML = skeletonRowsHtml(4);
    if (animeGrid) animeGrid.innerHTML = skeletonCardsHtml(8);
    if (episodesAllBtn) episodesAllBtn.classList.add("hidden");
    if (animeTitle) animeTitle.textContent = "الأنميات الجديدة";
    if (state.view === "episodes") renderEpisodesPage();
    return;
  }

  const eps = sortedHomeEpisodes();
  if (episodesSec) episodesSec.classList.toggle("hidden", eps.length === 0);
  if (episodesAllBtn) {
    if (eps.length > 0) {
      episodesAllBtn.textContent = `${eps.length} حلقة ←`;
      episodesAllBtn.classList.remove("hidden");
    } else {
      episodesAllBtn.classList.add("hidden");
    }
  }
  if (episodesList && eps.length > 0) {
    episodesList.innerHTML = "";
    eps.slice(0, 10).forEach((entry) => episodesList.appendChild(episodeRow(entry, true)));
  }

  if (animeTitle) animeTitle.textContent = "الأنميات الجديدة";
  if (animeGrid) {
    animeGrid.innerHTML = "";
    state.homeAnime.forEach((item) => animeGrid.appendChild(animeCard(item)));
    if (!state.homeAnime.length) {
      animeGrid.innerHTML = `<div class="state-box error"><p>تعذر تحميل الأنميات الجديدة.</p><button type="button" class="ghost small home-retry">إعادة المحاولة</button></div>`;
    }
    if (anCount) anCount.textContent = state.homeAnime.length ? `${state.homeAnime.length} عنصر` : "";
  }

  renderHeroSlider(state.homeAnime);
  renderSmartRecommendations();
  if (state.view === "episodes") renderEpisodesPage();
  document.querySelectorAll(".home-retry").forEach((btn) => btn.addEventListener("click", loadHome));
}

async function loadHome() {
  if (!workerBase()) {
    showWorkerNeeded();
    return;
  }
  state.homeLoaded = false;
  const episodesSec = $("episodes-section");
  const episodesList = $("episodes-list");
  const animeGrid = $("anime-grid");
  const recsGrid = $("smart-recs-grid");
  if (episodesSec) episodesSec.classList.remove("hidden");
  if (episodesList) episodesList.innerHTML = skeletonRowsHtml(4);
  if (animeGrid) animeGrid.innerHTML = skeletonCardsHtml(8);
  if (recsGrid) recsGrid.innerHTML = skeletonCardsHtml(6);
  if (state.view === "episodes") renderEpisodesPage();
  try {
    const data = await api("/api/home");
    state.homeEpisodes = Array.isArray(data.new_episodes) ? data.new_episodes : [];
    state.homeAnime = Array.isArray(data.new_anime) ? data.new_anime : [];
    state.catalogPool = Array.isArray(data.catalog) ? data.catalog : state.homeAnime.slice();
    state.homeLoaded = true;
    renderHomeLists();
    if (data.errors && Object.keys(data.errors).length) console.warn("home errors", data.errors);
  } catch (error) {
    state.homeLoaded = true;
    const errHtml = `<div class="state-box error"><p>تعذر تحميل الصفحة: ${escapeHtml(error.message)}</p><button type="button" class="primary small home-retry">إعادة المحاولة</button></div>`;
    if (episodesList) episodesList.innerHTML = errHtml;
    if (animeGrid) animeGrid.innerHTML = "";
    renderSmartRecommendations();
    if (state.view === "episodes") renderEpisodesPage();
    document.querySelectorAll(".home-retry").forEach((btn) => btn.addEventListener("click", loadHome));
  }
}

function stopHeroAuto() {
  if (state.heroTimer) {
    clearInterval(state.heroTimer);
    state.heroTimer = null;
  }
}

function pauseHeroTemporarily() {
  /* Auto-slide is disabled by user preference; slides move only by manual interaction. */
}

function goHeroSlide(index, animate = true) {
  const total = state.heroSlides.length;
  if (total < 5) return;
  state.heroIndex = ((index % total) + total) % total;
  const track = $("hero-track");
  if (track) {
    track.classList.toggle("is-dragging", !animate);
    // Track is RTL: slide 0 at right, slide 1 to its left -> positive translateX brings slide N into view.
    track.style.transform = `translate3d(${state.heroIndex * 100}%, 0, 0)`;
  }
  document.querySelectorAll("#hero-dots .hero-dot").forEach((dot, i) => {
    const active = i === state.heroIndex;
    dot.classList.toggle("active", active);
    dot.setAttribute("aria-selected", active ? "true" : "false");
  });
}

function startHeroAuto() {
  stopHeroAuto();
}

function renderHeroSlider(items) {
  const heroSec = $("hero-section");
  const track = $("hero-track");
  const dots = $("hero-dots");
  if (!heroSec || !track || !dots) return;

  const unique = [];
  const seen = new Set();
  (Array.isArray(items) ? items : [])
    .filter((x) => x && x.anime_id && x.thumbnail)
    .sort((a, b) => (parseFloat(formatScore(b.score)) || 0) - (parseFloat(formatScore(a.score)) || 0))
    .forEach((item) => {
      if (seen.has(item.anime_id)) return;
      seen.add(item.anime_id);
      unique.push(item);
    });

  const slides = unique.slice(0, 7);
  state.heroSlides = slides;
  if (slides.length < 5) {
    stopHeroAuto();
    heroSec.classList.add("hidden");
    track.innerHTML = "";
    dots.innerHTML = "";
    return;
  }

  track.innerHTML = "";
  dots.innerHTML = "";
  slides.forEach((item, idx) => {
    const scoreText = formatScore(item.score);
    const airedText = formatAiredAr(item.aired);
    const typeText = formatTypeAr(item.type);
    const badges = [
      scoreText ? `<span class="meta-badge score">★ ${escapeHtml(scoreText)}</span>` : "",
      airedText ? `<span class="meta-badge">${escapeHtml(airedText)}</span>` : "",
      typeText ? `<span class="meta-badge">${escapeHtml(typeText)}</span>` : "",
    ].filter(Boolean).join("");
    const href = `./?anime=${encodeURIComponent(item.anime_id)}&title=${encodeURIComponent(item.title || "")}&source=${encodeURIComponent(item.source || "animeify")}`;
    const slide = document.createElement("div");
    slide.className = "hero-slide";
    slide.innerHTML = `
      <div class="hero-bg" style="background-image:url('${String(item.thumbnail).replace(/'/g, "%27")}')"></div>
      <div class="hero-inner">
        <div class="hero-copy">
          <span class="hero-kicker">اختيار مميز</span>
          <h2 dir="auto">${escapeHtml(item.title || item.anime_id)}</h2>
          <div class="modal-badges">${badges}</div>
          <p class="hero-genres">${escapeHtml(formatGenresAr(item.genres, 4))}</p>
          <div class="hero-actions">
            <a href="${href}" class="hero-watch-link">مشاهدة</a>
          </div>
        </div>
        <div class="hero-art" style="background-image:url('${String(item.thumbnail).replace(/'/g, "%27")}')"></div>
      </div>`;
    slide.querySelector(".hero-watch-link")?.addEventListener("click", (event) => {
      event.preventDefault();
      openAnime(item);
    });
    track.appendChild(slide);

    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = `hero-dot${idx === 0 ? " active" : ""}`;
    dot.setAttribute("role", "tab");
    dot.setAttribute("aria-label", `الشريحة ${idx + 1}: ${item.title || ""}`);
    dot.setAttribute("aria-selected", idx === 0 ? "true" : "false");
    dot.addEventListener("click", () => {
      state.heroPaused = true;
      goHeroSlide(idx);
    });
    dots.appendChild(dot);
  });

  state.heroIndex = 0;
  state.heroPaused = false;
  heroSec.classList.remove("hidden");
  goHeroSlide(0);
  startHeroAuto();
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

function setSearchingMode(active) {
  document.body.classList.toggle("searching", Boolean(active));
}

function renderFilterChips(q, g, y) {
  const wrap = $("search-chips");
  if (!wrap) return;
  wrap.innerHTML = "";
  const chips = [];
  if (q) chips.push({ key: "q", label: `بحث: ${q}` });
  if (g) chips.push({ key: "genre", label: `التصنيف: ${genreLabelAr(g)}` });
  if (y) chips.push({ key: "year", label: `السنة: ${y}` });
  if (state.searchTypeFilter === "series") chips.push({ key: "type", label: "النوع: مسلسلات" });
  if (state.searchTypeFilter === "movie") chips.push({ key: "type", label: "النوع: أفلام" });
  chips.forEach(({ key, label }) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "filter-chip";
    btn.innerHTML = `<bdi dir="auto">${escapeHtml(label)}</bdi><span class="chip-x" aria-hidden="true">×</span>`;
    btn.setAttribute("aria-label", `إزالة فلتر ${label}`);
    btn.addEventListener("click", () => {
      if (key === "type") {
        setSearchTypeFilter("all");
        return;
      }
      if (key === "q" && $("search-input")) $("search-input").value = "";
      if (key === "genre" && $("filter-genre")) $("filter-genre").value = "";
      if (key === "year" && $("filter-year")) $("filter-year").value = "";
      runSearch(undefined, undefined, undefined, { saveHistory: false });
    });
    wrap.appendChild(btn);
  });
}

function sortSearchItems(items, mode) {
  const list = [...(items || [])];
  if (mode === "score") {
    list.sort((a, b) => (parseFloat(formatScore(b.score)) || 0) - (parseFloat(formatScore(a.score)) || 0));
  } else if (mode === "newest") {
    list.sort((a, b) => extractYear(b.aired) - extractYear(a.aired));
  } else if (mode === "title") {
    list.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "en", { sensitivity: "base" }));
  }
  return list;
}

function renderSearchResults() {
  const grid = $("search-grid");
  const countEl = $("search-count");
  const moreWrap = $("search-more-wrap");
  if (!grid) return;
  updateSearchTypeTabsUI();
  const activeType = state.searchTypeFilter || "all";
  const filtered = state.searchResults.filter((item) => matchesTypeFilter(item, activeType));
  const sorted = sortSearchItems(filtered, state.searchSort || "relevance");
  const total = sorted.length;
  const visible = sorted.slice(0, state.searchShown);
  grid.innerHTML = "";
  if (state.searchResults.length > 0 && total === 0) {
    const typeLabel = activeType === "movie" ? "أفلام" : "مسلسلات";
    grid.innerHTML = `<div class="state-box search-type-empty"><p>لا توجد ${typeLabel} مطابقة لنتائج البحث الحالية.</p><button type="button" class="ghost small" id="search-show-all-types">عرض الكل</button></div>`;
    $("search-show-all-types")?.addEventListener("click", () => setSearchTypeFilter("all"));
    if (countEl) countEl.textContent = "0 نتيجة";
    if (moreWrap) moreWrap.classList.add("hidden");
    return;
  }
  visible.forEach((item) => grid.appendChild(animeCard(item)));
  if (countEl) {
    countEl.textContent = total ? `عرض ${visible.length} من ${total} نتيجة` : "0 نتيجة";
  }
  if (moreWrap) {
    moreWrap.classList.toggle("hidden", visible.length >= total);
  }
}

async function runSearch(query, genre, year, options = {}) {
  const q = (query !== undefined ? query : $("search-input").value).trim();
  const g = genre !== undefined ? genre : ($("filter-genre") ? $("filter-genre").value : "");
  const y = year !== undefined ? year : ($("filter-year") ? $("filter-year").value : "");
  if (options.type !== undefined) {
    state.searchTypeFilter = options.type === "series" || options.type === "movie" ? options.type : "all";
  }
  const section = $("search-section");
  const grid = $("search-grid");
  const hint = $("search-hint");
  const countEl = $("search-count");
  const moreWrap = $("search-more-wrap");
  if (!q && !g && !y) {
    state.searchSeq += 1;
    state.searchResults = [];
    state.searchTypeFilter = "all";
    setSearchingMode(false);
    section.classList.add("hidden");
    if (hint) hint.classList.add("hidden");
    if (countEl) countEl.textContent = "";
    if (moreWrap) moreWrap.classList.add("hidden");
    renderFilterChips("", "", "");
    updateSearchTypeTabsUI();
    grid.innerHTML = "";
    if (!options.skipHistory) pushUrlState({});
    return;
  }
  if (!workerBase()) {
    toast("اضبط عنوان Worker أولاً من الإعدادات");
    openSettings(true);
    return;
  }
  if (options.saveHistory && q) saveRecentSearch(q);
  if (!options.skipHistory) {
    pushUrlState({
      q,
      genre: g,
      year: y,
      type: state.searchTypeFilter && state.searchTypeFilter !== "all" ? state.searchTypeFilter : "",
      sort: state.searchSort && state.searchSort !== "relevance" ? state.searchSort : "",
      shown: state.searchShown > SEARCH_PAGE_SIZE ? state.searchShown : "",
    });
  }
  const seq = ++state.searchSeq;
  setView("home", { skipHistory: true });
  setSearchingMode(true);
  section.classList.remove("hidden");
  renderFilterChips(q, g, y);
  updateSearchTypeTabsUI();
  if (hint) hint.classList.add("hidden");
  if (countEl) countEl.textContent = "";
  if (moreWrap) moreWrap.classList.add("hidden");
  grid.innerHTML = `<div class="state-box"><div class="spinner small"></div><span>جارٍ البحث…</span></div>`;
  try {
    const data = await api("/api/search", { q, genre: g, year: y });
    if (seq !== state.searchSeq) return;
    if (hint) {
      if (data.effective_query && data.effective_query !== q && data.results.length) {
        hint.innerHTML = `نتائج ذكية لـ «<bdi dir="auto">${escapeHtml(data.effective_query)}</bdi>»`;
        hint.classList.remove("hidden");
      } else {
        hint.classList.add("hidden");
      }
    }
    state.searchResults = Array.isArray(data.results) ? data.results : [];
    state.searchShown = options.initialShown && options.initialShown > SEARCH_PAGE_SIZE
      ? options.initialShown
      : SEARCH_PAGE_SIZE;
    if (!state.searchResults.length) {
      updateSearchTypeTabsUI();
      const label = [q, g ? genreLabelAr(g) : "", y].filter(Boolean).join(" · ");
      if (countEl) countEl.textContent = "0 نتيجة";
      grid.innerHTML = `<div class="state-box"><p>لا نتائج لـ «<bdi dir="auto">${escapeHtml(label)}</bdi>».</p></div>`;
      return;
    }
    renderSearchResults();
  } catch (error) {
    if (seq !== state.searchSeq) return;
    state.searchResults = [];
    updateSearchTypeTabsUI();
    if (countEl) countEl.textContent = "";
    grid.innerHTML = `<div class="state-box error"><p>فشل البحث: ${escapeHtml(error.message)}</p><button type="button" class="primary small" id="search-retry">إعادة المحاولة</button></div>`;
    $("search-retry")?.addEventListener("click", () => runSearch(q, g, y, { skipHistory: true }));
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
  const retry = $("trailer-retry");
  if (retry) retry.classList.add("hidden");
}

async function loadTrailer(forceOpen = false) {
  if (!state.current) return;
  const panel = $("trailer-panel");
  if (!forceOpen && !panel.classList.contains("hidden")) {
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
  const retry = $("trailer-retry");
  panel.classList.remove("hidden");
  frame.classList.add("hidden");
  link.classList.add("hidden");
  if (retry) retry.classList.add("hidden");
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
    if (retry) retry.classList.remove("hidden");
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

function setView(view, opts = {}) {
  const next = view === "favorites" || view === "continue" || view === "episodes" ? view : "home";
  state.view = next;
  document.body.classList.toggle("view-favorites", next === "favorites");
  document.body.classList.toggle("view-continue", next === "continue");
  document.body.classList.toggle("view-episodes", next === "episodes");
  $("favorites-page")?.classList.toggle("hidden", next !== "favorites");
  $("continue-page")?.classList.toggle("hidden", next !== "continue");
  $("episodes-page")?.classList.toggle("hidden", next !== "episodes");
  document.querySelectorAll("[data-bnav]").forEach((el) => {
    const active = el.dataset.bnav === next;
    el.classList.toggle("active", active);
    if (active) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  if (next === "favorites") renderFavorites();
  if (next === "continue") renderContinueWatching();
  if (next === "episodes") initEpisodesFeed();
  if (!opts.skipHistory) {
    if (next === "favorites" || next === "continue" || next === "episodes") pushUrlState({ view: next });
    else pushUrlState({});
  }
}

function setTypeFilter() {
  state.typeFilter = "all";
}

function goHome() {
  if (state.player) closePlayer({ skipHistory: true });
  closeModal({ skipHistory: true });
  openSettings(false);
  state.searchSeq += 1;
  state.searchResults = [];
  state.typeFilter = "all";
  state.searchTypeFilter = "all";
  setSearchingMode(false);
  setView("home", { skipHistory: true });
  const searchSection = $("search-section");
  if (searchSection) searchSection.classList.add("hidden");
  if ($("search-input")) $("search-input").value = "";
  if ($("filter-genre")) $("filter-genre").value = "";
  if ($("filter-year")) $("filter-year").value = "";
  if ($("search-hint")) $("search-hint").classList.add("hidden");
  if ($("search-count")) $("search-count").textContent = "";
  if ($("search-more-wrap")) $("search-more-wrap").classList.add("hidden");
  if ($("search-grid")) $("search-grid").innerHTML = "";
  renderFilterChips("", "", "");
  renderHomeLists();
  pushUrlState({});
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function applyUrlFromLocation() {
  let params;
  try {
    params = new URLSearchParams(window.location.search);
  } catch (error) {
    return;
  }
  const pathMatch = String(window.location.pathname || "").match(/^\/anime\/([^/?#]+)/i);
  const view = (params.get("view") || "home").trim();
  const animeId = (params.get("anime") || (pathMatch ? decodeURIComponent(pathMatch[1]) : "") || "").trim();
  const ep = (params.get("ep") || "").trim();
  const title = (params.get("title") || "").trim();
  const source = (params.get("source") || "").trim();
  const q = (params.get("q") || "").trim();
  const genre = (params.get("genre") || "").trim();
  const year = (params.get("year") || "").trim();
  const rawType = (params.get("type") || "").trim().toLowerCase();
  const searchType = rawType === "series" || rawType === "movie" ? rawType : "all";
  const sort = (params.get("sort") || "relevance").trim();
  const shown = parseInt(params.get("shown") || "", 10) || SEARCH_PAGE_SIZE;

  state.applyingUrl = true;
  try {
    state.typeFilter = "all";
    if (animeId && ep) {
      closeModal({ skipHistory: true });
      openPlayer({ anime_id: animeId, title: title || animeId, source }, ep, { skipHistory: true });
    } else if (animeId) {
      if (state.player) closePlayer({ skipHistory: true });
      openAnime({ anime_id: animeId, title: title || animeId, source }, { skipHistory: true });
    } else if (view === "favorites" || view === "continue" || view === "episodes") {
      if (state.player) closePlayer({ skipHistory: true });
      if ($("modal") && !$("modal").classList.contains("hidden")) closeModal({ skipHistory: true });
      state.searchTypeFilter = "all";
      setSearchingMode(false);
      $("search-section")?.classList.add("hidden");
      setView(view, { skipHistory: true });
    } else {
      if (state.player) closePlayer({ skipHistory: true });
      if ($("modal") && !$("modal").classList.contains("hidden")) closeModal({ skipHistory: true });
      setView("home", { skipHistory: true });
      if (q || genre || year) {
        state.searchSort = sort;
        state.searchTypeFilter = searchType;
        if ($("search-sort")) $("search-sort").value = sort;
        if ($("search-input")) $("search-input").value = q;
        if ($("filter-genre")) $("filter-genre").value = genre;
        if ($("filter-year")) $("filter-year").value = year;
        runSearch(q, genre, year, { skipHistory: true, initialShown: shown, type: searchType });
      } else {
        state.searchTypeFilter = "all";
        setSearchingMode(false);
        $("search-section")?.classList.add("hidden");
        renderHomeLists();
      }
    }
  } finally {
    state.applyingUrl = false;
  }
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
      if ($("search-input")) $("search-input").value = "";
      if ($("filter-genre")) $("filter-genre").value = "";
      if ($("filter-year")) $("filter-year").value = "";
      runSearch("", "", "");
    })
  );
  $("search-sort")?.addEventListener("change", (event) => {
    state.searchSort = event.target.value || "relevance";
    state.searchShown = SEARCH_PAGE_SIZE;
    pushUrlState({
      q: $("search-input")?.value.trim() || "",
      genre: $("filter-genre")?.value || "",
      year: $("filter-year")?.value || "",
      type: state.searchTypeFilter && state.searchTypeFilter !== "all" ? state.searchTypeFilter : "",
      sort: state.searchSort !== "relevance" ? state.searchSort : "",
    });
    renderSearchResults();
  });
  $("search-more")?.addEventListener("click", () => {
    state.searchShown += SEARCH_PAGE_SIZE;
    pushUrlState({
      q: $("search-input")?.value.trim() || "",
      genre: $("filter-genre")?.value || "",
      year: $("filter-year")?.value || "",
      type: state.searchTypeFilter && state.searchTypeFilter !== "all" ? state.searchTypeFilter : "",
      sort: state.searchSort !== "relevance" ? state.searchSort : "",
      shown: state.searchShown,
    });
    renderSearchResults();
  });
  document.querySelectorAll("#search-type-tabs .type-tab").forEach((tab) => {
    tab.addEventListener("click", (event) => {
      event.preventDefault();
      setSearchTypeFilter(tab.dataset.searchType || "all");
    });
  });
  $("favorites-search")?.addEventListener("input", (event) => {
    state.favQuery = event.target.value || "";
    renderFavorites();
  });
  $("favorites-sort")?.addEventListener("change", (event) => {
    state.favSort = event.target.value || "added";
    renderFavorites();
  });
  $("continue-clear-all")?.addEventListener("click", () => {
    clearAllWatch();
  });
  $("episodes-all-btn")?.addEventListener("click", (event) => {
    event.preventDefault();
    setSearchingMode(false);
    $("search-section")?.classList.add("hidden");
    setView("episodes");
  });
  $("episodes-back-btn")?.addEventListener("click", (event) => {
    event.preventDefault();
    goHome();
  });
  $("episodes-batch-retry")?.addEventListener("click", () => {
    loadMoreEpisodesBatch();
  });
  window.addEventListener("scroll", () => {
    if (state.view !== "episodes" || state.player) return;
    if (window.scrollY > 0) saveEpisodesFeedSnapshot();
    const feed = state.episodesFeed;
    if (!feed.loading && feed.hasMore && !feed.error) {
      const distBottom = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      if (distBottom < 420) loadMoreEpisodesBatch();
    }
  }, { passive: true });
  $("hero-prev")?.addEventListener("click", () => {
    goHeroSlide(state.heroIndex - 1);
  });
  $("hero-next")?.addEventListener("click", () => {
    goHeroSlide(state.heroIndex + 1);
  });
  const heroSec = $("hero-section");
  if (heroSec) {
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let dragging = false;
    let lockedAxis = null;
    heroSec.addEventListener("touchstart", (event) => {
      if (state.heroSlides.length < 5 || !event.touches || !event.touches[0]) return;
      if (event.target && event.target.closest && event.target.closest("button, a")) return;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      lastDx = 0;
      dragging = true;
      lockedAxis = null;
    }, { passive: true });
    heroSec.addEventListener("touchmove", (event) => {
      if (!dragging || !event.touches || !event.touches[0]) return;
      const dx = event.touches[0].clientX - startX;
      const dy = event.touches[0].clientY - startY;
      if (!lockedAxis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        lockedAxis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      }
      if (lockedAxis !== "x") return;
      if (event.cancelable) event.preventDefault();
      lastDx = dx;
      const track = $("hero-track");
      if (track) {
        const w = heroSec.getBoundingClientRect().width || 1;
        track.classList.add("is-dragging");
        // Track is RTL: slide N sits at +N*width; dragging right (+dx) pulls slide N+1 in from the left.
        track.style.transform = `translate3d(${state.heroIndex * w + dx}px, 0, 0)`;
      }
    }, { passive: false });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      const track = $("hero-track");
      if (track) track.classList.remove("is-dragging");
      if (lockedAxis === "x" && Math.abs(lastDx) > 40) {
        goHeroSlide(lastDx > 0 ? state.heroIndex + 1 : state.heroIndex - 1, true);
      } else {
        goHeroSlide(state.heroIndex, true);
      }
      lastDx = 0;
      lockedAxis = null;
    };
    heroSec.addEventListener("touchend", endDrag, { passive: true });
    heroSec.addEventListener("touchcancel", endDrag, { passive: true });
  }
  const INFO_PAGES = {
    about: {
      title: "عن الموقع",
      body: "<p><strong>Rokanime</strong> واجهة عربية خفيفة لتصفح ومشاهدة الأنمي بسهولة من الجوال أو التلفزيون أو الكمبيوتر، مع حفظ تقدم المشاهدة والمفضلة محلياً على جهازك.</p>",
    },
    contact: {
      title: "تواصل معنا",
      body: "<p>للاستفسارات أو الإبلاغ عن مشكلة تقنية، يمكنك التواصل مع مشرف الموقع أو فتح بلاغ في مستودع المشروع على GitHub.</p>",
    },
    privacy: {
      title: "الخصوصية",
      body: "<p>لا يجمع Rokanime بيانات شخصية ولا يطلب إنشاء حساب. تُحفظ المفضلة وسجل البحث وتقدم المشاهدة محلياً داخل متصفحك فقط (<code>localStorage</code>).</p>",
    },
    dmca: {
      title: "حقوق النشر / DMCA",
      body: "<p>لا يستضيف Rokanime أي ملفات فيديو على خوادمه. جميع الروابط والمعلومات تُعرض من مصادر خارجية متاحة على الإنترنت. لطلبات الإزالة يرجى التواصل مع الجهة المستضيفة أو مشرف الموقع.</p>",
    },
  };
  document.querySelectorAll("[data-info]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const page = INFO_PAGES[btn.dataset.info];
      if (!page) return;
      $("info-modal-title").textContent = page.title;
      $("info-modal-body").innerHTML = page.body;
      $("info-modal").classList.remove("hidden");
    })
  );
  $("info-modal-close")?.addEventListener("click", () => $("info-modal")?.classList.add("hidden"));
  $("info-modal")?.addEventListener("click", (event) => {
    if (event.target === $("info-modal")) $("info-modal").classList.add("hidden");
  });
  document.querySelectorAll("[data-bnav]").forEach((btn) =>
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      const action = btn.dataset.bnav;
      if (state.player) closePlayer({ skipHistory: true });
      if ($("modal") && !$("modal").classList.contains("hidden")) closeModal({ skipHistory: true });
      if (action === "home") {
        goHome();
      } else if (action === "favorites" || action === "continue") {
        setSearchingMode(false);
        $("search-section")?.classList.add("hidden");
        setView(action);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    })
  );
  const jumpTop = $("jump-top");
  if (jumpTop) {
    const syncTop = () => jumpTop.classList.toggle("hidden", window.scrollY <= 440);
    window.addEventListener("scroll", syncTop, { passive: true });
    jumpTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    syncTop();
  }
  window.addEventListener("popstate", () => applyUrlFromLocation());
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
  $("modal-close").addEventListener("click", () => closeModal());
  $("modal").addEventListener("click", (event) => {
    if (event.target === $("modal")) closeModal();
  });
  $("modal-trailer").addEventListener("click", () => loadTrailer(false));
  $("trailer-retry")?.addEventListener("click", () => loadTrailer(true));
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
      if ($("modal") && !$("modal").classList.contains("hidden")) {
        closeModal();
        return;
      }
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
loadDismissedRecs();
loadArStoryCache();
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
applyUrlFromLocation();
registerServiceWorker();
