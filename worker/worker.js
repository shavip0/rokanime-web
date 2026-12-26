// Rokanime Cloudflare Worker: CORS-enabled API + video proxy for the GitHub Pages PWA.
// Zero dependencies. Stateless. Compatibility date 2024-12-01.
//
// Routes:
//   GET /healthz
//   GET /api/home
//   GET /api/search?q=&genre=&year=
//   GET /api/anime?id=...&source=...&title=...
//   GET /api/trailer?id=...&title=...
//   GET /api/related?id=...&title=...&relation_id=...
//   GET /api/resolve?animeId=...&episode=...&quality=...&title=...   (JSON, no proxy)
//   GET /api/watch?animeId=...&episode=...&quality=...&title=...     (video, Range + Mega AES-CTR)

const ANIMEIFY_BASE = "https://animeify.net/animeify/apis_v4/";
const ANIMEIFY_THUMBS = "https://animeify.net/animeify/files/thumbnails/";
const ANIMEIFY_TOKEN = "8cnY80AZSbUCmR26Vku1VUUY4";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36";
const GOOGLE_DRIVE_KEY = "AIzaSyBzyqZekacyx5t_MGh_A-8-iz2tEeIzqwE";
const TIMEOUT_MS = 25000;

const FIRESTORE_BASE =
  "https://firestore.googleapis.com/v1/projects/animewitcher-1c66d/databases/(default)/documents";
const AW_ALGOLIA_TTL_MS = 3600 * 1000;
const AW_MATCH_TTL_MS = 600 * 1000;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type, Accept, Origin, Referer, User-Agent",
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, Content-Type, Content-Disposition",
  "Access-Control-Max-Age": "86400",
};

function withCors(headers) {
  const out = new Headers(headers || {});
  for (const [key, value] of Object.entries(CORS_HEADERS)) out.set(key, value);
  return out;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: withCors({ "Content-Type": "application/json; charset=utf-8" }),
  });
}

function corsPreflight() {
  return new Response(null, { status: 204, headers: withCors({}) });
}

function errorText(exc) {
  if (!exc) return "unknown error";
  if (typeof exc === "string") return exc;
  return exc.message ? exc.message : String(exc);
}

async function timedFetch(url, options = {}, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const merged = Object.assign({}, options, { signal: controller.signal });
    return await fetch(url, merged);
  } finally {
    clearTimeout(timer);
  }
}

function normaliseQuality(value) {
  const q = String(value || "").trim().toLowerCase();
  return ["fhd", "hd", "sd"].includes(q) ? q : "fhd";
}

function normaliseSearchTitle(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function episodeSortKey(episode) {
  const value = parseFloat(String(episode));
  return Number.isFinite(value) ? value : 0;
}

// ------------------------------------------------------------ Animeify client

async function animeifyApi(endpoint, params) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) body.set(key, String(value));
  body.set("Token", ANIMEIFY_TOKEN);
  const resp = await timedFetch(ANIMEIFY_BASE + endpoint, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: body.toString(),
  });
  if (resp.status !== 200) {
    throw new Error(`${endpoint} returned HTTP ${resp.status}`);
  }
  const text = (await resp.text()).trim();
  if (!text) return [];
  try {
    return JSON.parse(text);
  } catch (exc) {
    throw new Error(`${endpoint} returned non-JSON: ${errorText(exc)}`);
  }
}

function thumbUrl(name) {
  const clean = String(name || "").trim();
  return clean ? ANIMEIFY_THUMBS + clean : "";
}

function cleanAiredText(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  return s
    .replace(/\bNovemner\b/gi, "November")
    .replace(/\bOctomber\b/gi, "October")
    .replace(/\bFebuary\b/gi, "February")
    .replace(/\bDecemebr\b/gi, "December")
    .replace(/\bSeptmber\b/gi, "September");
}

function cleanScore(value) {
  if (value === undefined || value === null || value === "") return "";
  const raw = String(value).trim();
  if (!raw || /^(n\/a|none|null|unknown|-|—|\?)$/i.test(raw)) return "";
  const num = parseFloat(raw);
  if (Number.isNaN(num) || num <= 0) return "";
  return String(Number(num.toFixed(2)));
}

const TYPE_AR = {
  series: "مسلسل", tv: "مسلسل", "tv series": "مسلسل", "مسلسل": "مسلسل",
  movie: "فيلم", film: "فيلم", "فيلم": "فيلم", "فلم": "فيلم",
  ova: "أوفا", "اوفا": "أوفا", "أوفا": "أوفا",
  ona: "أونا", "اونا": "أونا", "أونا": "أونا",
  special: "خاصة", specials: "خاصة", "خاصة": "خاصة", "خاص": "خاصة",
  music: "موسيقي",
};

const GENRE_AR_NORM = {
  "action": "أكشن", "اكشن": "أكشن",
  "adventure": "مغامرات", "مغامرة": "مغامرات", "مغامرات": "مغامرات",
  "comedy": "كوميدي", "drama": "دراما", "fantasy": "خيال",
  "sci-fi": "خيال علمي", "scifi": "خيال علمي",
  "romance": "رومانسي",
  "ecchi": "إيتشي", "ايتشي": "إيتشي",
  "harem": "حريم",
  "isekai": "إيسيكاي", "ايسيكاي": "إيسيكاي", "عالم مختلف": "إيسيكاي",
  "school": "مدرسي", "mystery": "غموض", "horror": "رعب", "sports": "رياضي",
  "slice of life": "شريحة من الحياة", "supernatural": "خارق للطبيعة", "historical": "تاريخي",
  "super power": "قوة خارقة", "military": "عسكري", "mecha": "ميكا",
  "shounen": "شونين", "shoujo": "شوجو", "seinen": "سينين", "josei": "جوسي",
  "psychological": "نفسي", "thriller": "تشويق", "music": "موسيقي", "gore": "دموي",
  "martial arts": "فنون قتالية", "space": "فضاء", "detective": "تحقيق",
  "mythology": "أساطير", "اساطير": "أساطير",
  "parody": "محاكاة ساخرة",
  "reincarnation": "إعادة بعث", "اعادة بعث": "إعادة بعث",
  "samurai": "ساموراي", "vampire": "مصاصي دماء", "time travel": "سفر عبر الزمن",
  "game": "ألعاب", "العاب": "ألعاب",
  "gourmet": "طعام", "racing": "سباق",
  "kids": "أطفال", "اطفال": "أطفال",
  "demons": "شياطين", "magic": "سحر",
  "suspense": "إثارة", "اثارة": "إثارة",
  "adult cast": "طاقم بالغين",
  "workplace": "عمل", "survival": "بقاء",
};

function normaliseTypeAr(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return TYPE_AR[raw.toLowerCase()] || raw;
}

function normaliseGenresAr(value) {
  if (!value) return "";
  const parts = String(value)
    .split(/[,·/|]+/)
    .map((p) => {
      const clean = p.trim();
      if (!clean) return "";
      return GENRE_AR_NORM[clean.toLowerCase()] || clean;
    })
    .filter(Boolean);
  return [...new Set(parts)].join(" · ");
}

function shapeAnime(item) {
  const obj = item || {};
  return {
    anime_id: obj.AnimeId || "",
    title: obj.EN_Title || obj.AnimeId || "",
    ar_title: obj.AR_Title || "",
    thumbnail: thumbUrl(obj.Thumbnail),
    genres: normaliseGenresAr(obj.Genres || ""),
    type: normaliseTypeAr(obj.Type || ""),
    status: obj.Status || "",
    episodes: obj.Episodes || "",
    aired: cleanAiredText(obj.Premiered || obj.Aired || ""),
    score: cleanScore(obj.Score),
    studio: String(obj.Studios || obj.Studio || "").trim(),
    synopsis: String(obj.Description || obj.Story || obj.Synopsis || obj.AR_Description || "").trim(),
    relation_id: obj.RelationId || "",
    source: "animeify",
  };
}

function shapeEpisode(episode) {
  const obj = episode || {};
  return {
    episode: obj.Episode,
    released: obj.Released || "",
    marked: obj.MarkedAs || "",
    hosts: {
      fhd: Boolean(obj.GDFhdQ || obj.FRFhdQ),
      hd: Boolean(obj.GDLink || obj.FRLink || obj.MALink || obj.OKLink),
      sd: Boolean(obj.FRLowQ),
      drive: Boolean(obj.GDLink || obj.GDFhdQ),
      mediafire: Boolean(obj.FRLink || obj.FRFhdQ || obj.FRLowQ),
      mega: Boolean(obj.MALink),
      ok: Boolean(obj.OKLink),
    },
  };
}

const animeify = {
  latestAnime: (start = 0) =>
    animeifyApi("anime/load_latest_anime.php", { UserId: "0", Language: "en", From: String(start) }),
  latestEpisodes: (start = 0) =>
    animeifyApi("episodes/load_latest_episodes.php", { UserId: "0", Language: "en", From: String(start) }),
  search: (query, start = 0) =>
    animeifyApi("anime/load_anime_list_v2.php", {
      UserId: "0",
      Language: "en",
      FilterType: "SEARCH",
      FilterData: query,
      Type: "",
      From: String(start),
    }),
  episodes: (animeId) => animeifyApi("episodes/load_episodes.php", { AnimeID: animeId }),
  relatedAnime: (relationId) =>
    animeifyApi("anime/load_related_anime.php", {
      UserId: "0",
      RelationId: String(relationId).trim(),
      Language: "en",
    }),
};

// -------------------------------------------------------- Anime Witcher client

const AW_PREFIX = "aw:";
const AW_HOST_PRIORITY = ["PD", "GD", "MF", "MF2", "MG", "OK"];
const AW_QUALITY_ORDER = { fhd: ["fhd", "hd", "sd"], hd: ["hd", "sd", "fhd"], sd: ["sd", "hd", "fhd"] };

function asciiDigits(value) {
  return String(value ?? "")
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

function canonicalAwHostName(rawName, link) {
  const upper = String(rawName || "").trim().toUpperCase();
  const lower = String(link || "").trim().toLowerCase();
  if (upper === "PD" || upper === "PD2" || upper === "PIXELDRAIN" || lower.includes("pixeldrain.com/")) return "PD";
  if (upper === "GD" || upper === "GD2" || upper === "GDRIVE" || upper === "GOOGLE DRIVE" || upper === "DRIVE" || lower.includes("drive.google.com/")) return "GD";
  if (upper === "MF" || upper === "MF2" || upper === "MEDIAFIRE" || lower.includes("mediafire.com/")) return upper === "MF2" ? "MF2" : "MF";
  if (upper === "MG" || upper === "MEGA" || lower.includes("mega.nz/") || lower.includes("mega.co.nz/")) return "MG";
  if (upper === "OK" || upper === "OKRU" || upper === "OK.RU" || lower.includes("ok.ru/")) return "OK";
  return upper;
}

function episodeMatches(a, b) {
  const sa = asciiDigits(a).trim();
  const sb = asciiDigits(b).trim();
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  const na = parseFloat(sa);
  const nb = parseFloat(sb);
  return !Number.isNaN(na) && !Number.isNaN(nb) && na === nb;
}

const GENRE_AR_MAP = {
  action: ["اكشن"], adventure: ["مغامرات", "مغامرة"], comedy: ["كوميدي"], drama: ["دراما"],
  fantasy: ["خيال", "فانتازيا"], "sci-fi": ["خيال علمي"], romance: ["رومانسي", "رومنسي"],
  ecchi: ["ايتشي"], harem: ["حريم"], isekai: ["عالم مختلف"], school: ["مدرسي"],
  mystery: ["غموض"], horror: ["رعب"], sports: ["رياضي", "رياضات قتالية"],
  "slice of life": ["شريحة من الحياة"], supernatural: ["خارق للطبيعة"], historical: ["تاريخي"],
  "super power": ["قوة خارقة"], military: ["عسكري"], mecha: ["ميكا"], shounen: ["شونين"],
  shoujo: ["شوجو"], seinen: ["سينين"], josei: ["جوسي"], psychological: ["نفسي"],
  thriller: ["تشويق"], music: ["موسيقي"], gore: ["دموي"], "martial arts": ["فنون قتالية"],
  space: ["فضاء"], detective: ["تحقيق"], mythology: ["اساطير"], parody: ["محاكاة ساخرة"],
  reincarnation: ["اعادة بعث"], samurai: ["ساموراي"], vampire: ["مصاصي دماء"],
  "time travel": ["سفر عبر الزمن"], game: ["لعبة", "لعبة استراتيجية"], gourmet: ["طعام"],
  racing: ["سباق"], kids: ["اطفال"], demons: ["شياطين"], magic: ["سحر"],
};

const AR_TO_EN_GENRE = (() => {
  const map = {};
  for (const [en, list] of Object.entries(GENRE_AR_MAP)) {
    for (const ar of list) map[ar] = en;
  }
  return map;
})();

let awAlgoliaCfg = { appId: "", apiKey: "", fetchedAt: 0 };
const awMatchCache = new Map();

function isAwId(animeId) {
  return typeof animeId === "string" && animeId.startsWith(AW_PREFIX);
}

function stripAwPrefix(animeId) {
  const text = String(animeId || "");
  return text.startsWith(AW_PREFIX) ? text.slice(AW_PREFIX.length) : text;
}

function makeAwId(docId) {
  const clean = stripAwPrefix(docId).trim();
  return clean ? AW_PREFIX + clean : "";
}

function enc(value) {
  return encodeURIComponent(String(value));
}

function normaliseGenre(genre) {
  return String(genre || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normaliseYear(year) {
  const match = String(year || "").trim().match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : "";
}

function genreArTags(genre) {
  const key = normaliseGenre(genre);
  if (!key) return [];
  if (GENRE_AR_MAP[key]) return GENRE_AR_MAP[key];
  if (AR_TO_EN_GENRE[key]) return GENRE_AR_MAP[AR_TO_EN_GENRE[key]] || [];
  return [];
}

function foldArabic(text) {
  let out = "";
  for (const ch of String(text || "")) {
    if ("أإآٱ".includes(ch)) out += "ا";
    else if (ch === "ة") out += "ه";
    else if (ch === "ى") out += "ي";
    else if (ch === "ؤ") out += "و";
    else if (ch === "ئ") out += "ي";
    else out += ch;
  }
  return out;
}

function matchesGenre(genresText, genre) {
  const rawKey = normaliseGenre(genre);
  if (!rawKey) return true;
  const key = foldArabic(rawKey);
  const raw = String(genresText || "").trim();
  if (!raw) return false;
  const tokens = new Set(
    raw.split(/[,·/|]+/).map((part) => foldArabic(part.trim().toLowerCase().replace(/\s+/g, " "))).filter(Boolean)
  );
  const enKey = AR_TO_EN_GENRE[rawKey] || AR_TO_EN_GENRE[key] || key;
  const arTags = (GENRE_AR_MAP[enKey] || []).map(foldArabic);
  if (tokens.has(enKey) || tokens.has(key)) return true;
  if (arTags.some((tag) => tokens.has(tag))) return true;
  if (enKey !== "fantasy" && foldArabic(raw.toLowerCase()).includes(enKey)) return true;
  return false;
}

function matchesYear(airedText, year) {
  const target = normaliseYear(year);
  if (!target) return true;
  return new RegExp("\\b" + target + "\\b").test(String(airedText || ""));
}

function decodeFirestoreValue(value) {
  if (!value || typeof value !== "object") return value;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return parseInt(value.integerValue, 10);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeFirestoreValue);
  if ("mapValue" in value) return decodeFirestoreFields(value.mapValue.fields || {});
  if ("timestampValue" in value) return value.timestampValue;
  return null;
}

function decodeFirestoreFields(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) out[key] = decodeFirestoreValue(value);
  return out;
}

function decodeFirestoreDoc(doc) {
  return decodeFirestoreFields((doc && doc.fields) || {});
}

async function firestoreGet(path, params) {
  const url = new URL(FIRESTORE_BASE + "/" + path);
  if (params) {
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  }
  const resp = await timedFetch(url.toString(), { headers: { "User-Agent": UA } });
  if (resp.status === 404) return null;
  if (resp.status !== 200) throw new Error(`animewitcher firestore ${path} HTTP ${resp.status}`);
  return resp.json();
}

async function fetchAlgoliaConfig() {
  const service = await firestoreGet("Settings/search_service").catch(() => null);
  if (service) {
    const data = decodeFirestoreDoc(service);
    const appId = String(data.app_id || "").trim();
    const apiKey = String(data.browseApiKey || data.api_key || "").trim();
    if (appId && apiKey) return { appId, apiKey };
  }
  const constants = await firestoreGet("Settings/constants").catch(() => null);
  if (constants) {
    const data = decodeFirestoreDoc(constants);
    const ss = data.search_settings || {};
    const appId = String(ss.app_id_v3 || ss.app_id || "").trim();
    const apiKey = String(ss.browse_api_key || ss.api_key || "").trim();
    if (appId && apiKey) return { appId, apiKey };
  }
  if (awAlgoliaCfg.appId && awAlgoliaCfg.apiKey) {
    return { appId: awAlgoliaCfg.appId, apiKey: awAlgoliaCfg.apiKey };
  }
  throw new Error("animewitcher could not load Algolia config");
}

async function getAlgoliaConfig(force = false) {
  const now = Date.now();
  if (!force && awAlgoliaCfg.appId && awAlgoliaCfg.apiKey && now - awAlgoliaCfg.fetchedAt < AW_ALGOLIA_TTL_MS) {
    return { appId: awAlgoliaCfg.appId, apiKey: awAlgoliaCfg.apiKey };
  }
  let cfg;
  try {
    cfg = await fetchAlgoliaConfig();
  } catch (exc) {
    if (awAlgoliaCfg.appId && awAlgoliaCfg.apiKey) {
      return { appId: awAlgoliaCfg.appId, apiKey: awAlgoliaCfg.apiKey };
    }
    throw exc;
  }
  awAlgoliaCfg = { appId: cfg.appId, apiKey: cfg.apiKey, fetchedAt: now };
  return cfg;
}

async function algoliaQuery(index, query = "", hitsPerPage = 20, facetFilters = null) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { appId, apiKey } = await getAlgoliaConfig(attempt > 0);
    const url = `https://${appId}-dsn.algolia.net/1/indexes/${enc(index)}/query`;
    const payload = { query, hitsPerPage, page: 0 };
    if (facetFilters && facetFilters.length) payload.facetFilters = facetFilters;
    const resp = await timedFetch(url, {
      method: "POST",
      headers: {
        "User-Agent": UA,
        "X-Algolia-Application-Id": appId,
        "X-Algolia-API-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if ([401, 403].includes(resp.status) && attempt === 0) continue;
    if (resp.status !== 200) throw new Error(`animewitcher algolia ${index} HTTP ${resp.status}`);
    const data = await resp.json();
    return data.hits || [];
  }
  return [];
}

function pickPoster(hit) {
  for (const key of ["poster", "aniList_poster"]) {
    const obj = hit[key];
    if (obj && typeof obj === "object") {
      const url = obj.large || obj.medium || "";
      if (url) return url;
    }
  }
  return hit.poster_uri || hit.cover_uri || hit.thumb_uri || "";
}

function shapeAwHit(hit) {
  let docId = String(hit.objectID || hit.name || "").trim();
  if (!docId && typeof hit.doc_ref === "string") docId = hit.doc_ref.split("/").pop().trim();
  if (!docId && typeof hit.path === "string") docId = hit.path.split("/").pop().trim();
  const details = hit.details && typeof hit.details === "object" ? hit.details : {};
  const rating = hit.rating && typeof hit.rating === "object" ? hit.rating : {};
  let score = rating.rate || hit.average_rate || "";
  if (typeof score === "number" && !Number.isNaN(score)) score = String(Number(score.toFixed(2)));
  const tags = Array.isArray(hit.tags) ? hit.tags.filter((t) => typeof t === "string") : [];
  const epsRaw = String(details.eps_num || "");
  const epsMatch = epsRaw.match(/\d+/);
  return {
    anime_id: makeAwId(docId),
    title: hit.name || docId,
    ar_title: "",
    thumbnail: pickPoster(hit),
    genres: normaliseGenresAr(tags.join(" · ")),
    type: normaliseTypeAr(hit.type || ""),
    status: details.state || "",
    episodes: epsMatch ? epsMatch[0] : "",
    aired: cleanAiredText(details.year || details.season || hit.season || ""),
    score: cleanScore(score),
    studio: String(details.studio || details.studios || hit.studio || "").trim(),
    relation_id: "",
    source: "animewitcher",
    source_label: "Anime Witcher",
  };
}

async function awSearchRaw(query = "", hitsPerPage = 20, genre = "", year = "") {
  const q = String(query || "").trim();
  const genreKey = normaliseGenre(genre);
  const yearVal = normaliseYear(year);
  if (!q && !genreKey && !yearVal) return [];
  const facetFilters = [];
  if (genreKey) {
    const arTags = genreArTags(genreKey);
    if (arTags.length) facetFilters.push(arTags.map((tag) => `tags:${tag}`));
    else facetFilters.push([`tags:${String(genre).trim()}`]);
  }
  if (yearVal) facetFilters.push([`details.year:${yearVal}`]);
  return algoliaQuery("series", q, hitsPerPage, facetFilters.length ? facetFilters : null);
}

async function awSearch(query = "", hitsPerPage = 20, genre = "", year = "") {
  const hits = await awSearchRaw(query, hitsPerPage, genre, year);
  return hits.map(shapeAwHit);
}

async function awAnimeDetails(animeId) {
  const docId = stripAwPrefix(animeId).trim();
  if (!docId) return {};
  const doc = await firestoreGet(`anime_list/${enc(docId)}`).catch(() => null);
  return doc ? decodeFirestoreDoc(doc) : {};
}

function parseEpisodeToken(docId, name) {
  const raw = String(docId || "").trim();
  if (raw) {
    const match = raw.match(/^(\d+)(?:\.(\d+))?$/);
    if (match) {
      const whole = String(parseInt(match[1], 10));
      const frac = match[2];
      if (frac && parseInt(frac, 10) !== 0) return `${whole}.${frac.replace(/0+$/, "")}`;
      return whole;
    }
    const num = raw.match(/(\d+(?:\.\d+)?)/);
    if (num) return parseEpisodeToken(num[1]);
  }
  if (name) {
    const num = String(name).match(/(\d+(?:\.\d+)?)/);
    if (num) return parseEpisodeToken(num[1]);
  }
  return raw;
}

async function awEpisodes(animeId) {
  const docId = stripAwPrefix(animeId).trim();
  if (!docId) return [];
  const encoded = enc(docId);
  const summary = await firestoreGet(`anime_list/${encoded}/episodes_summery/summery`).catch(() => null);
  let rawEps = [];
  if (summary) {
    rawEps = decodeFirestoreDoc(summary).episodes || [];
  } else {
    const listing = await firestoreGet(`anime_list/${encoded}/episodes`, { pageSize: 300 }).catch(() => null);
    for (const doc of (listing && listing.documents) || []) {
      const decoded = decodeFirestoreDoc(doc);
      decoded.doc_id = String(doc.name || "").split("/").pop();
      rawEps.push(decoded);
    }
  }
  const rows = [];
  for (const entry of rawEps) {
    if (!entry || typeof entry !== "object") continue;
    const epDocId = String(entry.doc_id || "").trim();
    const epNum = parseEpisodeToken(epDocId, entry.name);
    if (!epNum) continue;
    rows.push({
      Episode: epNum,
      doc_id: epDocId,
      Released: "",
      MarkedAs: entry.filler ? "filler" : "",
      Title: entry.title_translated || entry.title_en || "",
      Thumbnail: entry.thumb_uri || "",
    });
  }
  return rows;
}

async function findAwEpisodeDocId(docId, episode) {
  const target = asciiDigits(episode).trim();
  const targetNorm = parseEpisodeToken(target);
  const rows = await awEpisodes(docId).catch(() => []);
  for (const row of rows) {
    if (row.doc_id === target || episodeMatches(row.Episode, target) || episodeMatches(row.Episode, targetNorm)) {
      return row.doc_id;
    }
  }
  const match = target.match(/^(\d+)(?:\.(\d+))?$/);
  if (match) {
    let padded = String(parseInt(match[1], 10)).padStart(3, "0");
    if (match[2] && parseInt(match[2], 10) !== 0) padded += "." + match[2].replace(/0+$/, "");
    return padded;
  }
  return target;
}

async function awEpisodeServers(animeId, episode) {
  const docId = stripAwPrefix(animeId).trim();
  const epDocId = await findAwEpisodeDocId(docId, episode);
  const path = `anime_list/${enc(docId)}/episodes/${enc(epDocId)}/servers2/all_servers`;
  const doc = await firestoreGet(path);
  if (!doc) return [];
  const servers = decodeFirestoreDoc(doc).servers || [];
  return servers.filter((entry) => entry && typeof entry === "object" && String(entry.link || "").trim());
}

function hostFlagsFromMap(serversMap) {
  const s = serversMap && typeof serversMap === "object" ? serversMap : {};
  const pd = Boolean(s.PD);
  const gd = Boolean(s.GD);
  const mf = Boolean(s.MF || s.MF2);
  const mg = Boolean(s.MG);
  const any = pd || gd || mf || mg;
  return { fhd: any, hd: any, sd: any, pixeldrain: pd, drive: gd, mediafire: mf, mega: mg };
}

// ------------------------------------------------------------------ resolvers

const OKRU_RANK = { mobile: 1, lowest: 2, low: 3, sd: 4, hd: 5, full: 6, quad: 7, ultra: 8 };
const OKRU_TIER = { mobile: "sd", lowest: "sd", low: "sd", sd: "sd", hd: "hd", full: "fhd", quad: "fhd", ultra: "fhd" };

function parseContentRangeTotal(header) {
  const match = String(header || "").match(/\/(\d+)\s*$/);
  return match ? parseInt(match[1], 10) : null;
}

async function resolveGoogleDrive(fileId) {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?key=${GOOGLE_DRIVE_KEY}&alt=media`;
  const resp = await timedFetch(url, {
    headers: { "User-Agent": UA, Range: "bytes=0-0" },
  });
  try {
    if (![200, 206].includes(resp.status)) throw new Error(`google drive HTTP ${resp.status}`);
    return { host: "drive", url, size: parseContentRangeTotal(resp.headers.get("Content-Range")) };
  } finally {
    if (resp.body) resp.body.cancel().catch(() => undefined);
  }
}

function decodeHtmlEntities(text) {
  return String(text || "").replace(/&amp;/g, "&").replace(/&#x2F;/g, "/").replace(/&quot;/g, '"');
}

async function resolveMediafire(code) {
  const resp = await timedFetch(`https://www.mediafire.com/file/${encodeURIComponent(code)}`, {
    headers: { "User-Agent": UA },
  });
  if (resp.status !== 200) throw new Error(`mediafire HTTP ${resp.status}`);
  const html = await resp.text();
  const match = html.match(/https:\/\/download[^\s"']+/i);
  if (!match) throw new Error("mediafire page has no direct link");
  return { host: "mediafire", url: decodeHtmlEntities(match[0]) };
}

function unpackMegaKey(keyB64) {
  let clean = String(keyB64 || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  while (clean.length % 4) clean += "=";
  const raw = atob(clean);
  if (raw.length !== 32) throw new Error(`mega key length ${raw.length}`);
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = raw.charCodeAt(i);
  const aesKey = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) aesKey[i] = bytes[i] ^ bytes[i + 16];
  const nonce = bytes.slice(16, 24);
  return { aesKey, nonce };
}

async function resolveMega(link) {
  const text = String(link || "");
  const bang = text.indexOf("!");
  if (bang < 0) throw new Error("mega link has no key part");
  const handle = text.slice(0, bang);
  const { aesKey, nonce } = unpackMegaKey(text.slice(bang + 1));
  const resp = await timedFetch(`https://g.api.mega.co.nz/cs?id=0&n=${encodeURIComponent(handle)}`, {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/json" },
    body: JSON.stringify([{ a: "g", g: 1, p: handle, ssl: 1 }]),
  });
  if (resp.status !== 200) throw new Error(`mega HTTP ${resp.status}`);
  let node = await resp.json();
  if (Array.isArray(node)) node = node[0];
  if (typeof node === "number") throw new Error(`mega error ${node} (-9 removed, -16 quota)`);
  if (!node || !node.g) throw new Error("mega gave no download URL");
  return {
    host: "mega",
    url: node.g,
    size: node.s || null,
    referer: "https://mega.nz/",
    aesKey,
    nonce,
  };
}

async function resolveOkru(videoId) {
  const mid = String(videoId || "").trim();
  if (!mid) throw new Error("ok.ru empty video id");
  const referer = `https://ok.ru/videoembed/${mid}`;
  const resp = await timedFetch(`https://ok.ru/dk?cmd=videoPlayerMetadata&mid=${encodeURIComponent(mid)}`, {
    method: "POST",
    headers: { "User-Agent": UA, Referer: referer, "Content-Type": "application/x-www-form-urlencoded" },
    body: "",
  });
  if (resp.status !== 200) throw new Error(`ok.ru HTTP ${resp.status}`);
  let meta;
  try {
    meta = await resp.json();
  } catch (exc) {
    throw new Error(`ok.ru returned non-JSON: ${errorText(exc)}`);
  }
  if (!meta || typeof meta !== "object") throw new Error("ok.ru returned no streams");
  if (meta.error || meta.failReason) throw new Error(`ok.ru error: ${meta.error || meta.failReason}`);
  const videos = (meta.videos || []).filter((v) => v && typeof v === "object" && v.url);
  if (!videos.length) {
    if (meta.hlsManifestUrl || meta.ondemandHls) throw new Error("ok.ru returned HLS-only stream (no direct MP4)");
    throw new Error("ok.ru returned no streams");
  }
  let best = videos[0];
  let bestRank = -1;
  for (const v of videos) {
    const rank = OKRU_RANK[String(v.name || "").toLowerCase()] || 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = v;
    }
  }
  const name = String(best.name || "").toLowerCase();
  return {
    host: "ok.ru",
    url: best.url,
    size: best.size || null,
    referer,
    tier: OKRU_TIER[name] || "hd",
  };
}

async function resolvePixeldrain(link) {
  const text = String(link || "").trim();
  const match = text.match(/pixeldrain\.com\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
  if (!match) throw new Error(`pixeldrain unsupported link: ${text}`);
  const url = `https://pixeldrain.com/api/file/${match[1]}`;
  const resp = await timedFetch(url, {
    headers: { "User-Agent": UA, Range: "bytes=0-0", Referer: "https://pixeldrain.com/" },
  });
  try {
    if (resp.status === 403) {
      return { host: "pixeldrain", url, size: null, referer: "https://pixeldrain.com/", direct: true };
    }
    if (![200, 206].includes(resp.status)) throw new Error(`pixeldrain HTTP ${resp.status}`);
    const ctype = (resp.headers.get("Content-Type") || "").toLowerCase();
    if (ctype.includes("text/html") || ctype.includes("application/json")) {
      throw new Error(`pixeldrain returned ${ctype} instead of video`);
    }
    let size = parseContentRangeTotal(resp.headers.get("Content-Range"));
    if (size === null) {
      const len = resp.headers.get("Content-Length");
      if (len && /^\d+$/.test(len)) size = parseInt(len, 10);
    }
    return { host: "pixeldrain", url, size, referer: "https://pixeldrain.com/", direct: false };
  } finally {
    if (resp.body) resp.body.cancel().catch(() => undefined);
  }
}

// ------------------------------------------- Web Crypto AES-128-CTR (Mega)
//
// Mega's counter block is nonce (8 bytes) || bigEndian64(block index), and block i
// is encrypted with AES-128 to give 16 keystream bytes. Web Crypto has no raw ECB,
// so each counter block is run through AES-CTR (length 128) once: a single block of
// zeroes encrypts to exactly the CTR keystream for that block.

async function importMegaKey(aesKey) {
  return globalThis.crypto.subtle.importKey("raw", aesKey, { name: "AES-CTR" }, false, ["encrypt"]);
}

function counterBlock(nonce, blockIndex) {
  const iv = new Uint8Array(16);
  iv.set(nonce.slice(0, 8), 0);
  let value = BigInt(blockIndex);
  for (let i = 15; i >= 8; i -= 1) {
    iv[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return iv;
}

/** Encrypt `count` zero bytes with AES-CTR starting at counter block `startBlock`. */
async function ctrKeystream(key, nonce, startBlock, byteLength) {
  const counter = counterBlock(nonce, startBlock);
  const result = await globalThis.crypto.subtle.encrypt(
    { name: "AES-CTR", counter, length: 128 },
    key,
    new Uint8Array(byteLength)
  );
  return new Uint8Array(result);
}

/**
 * AES-128-CTR decrypt `data` at byte offset `byteOffset`.
 * `length: 128` makes Web Crypto increment the whole 16-byte counter as a
 * big-endian integer, so a counter block of nonce||index advances correctly even
 * past 255 blocks. Requests are split into 4 KiB chunks to bound memory.
 */
async function aesCtrDecrypt(aesKey, nonce, data, byteOffset = 0) {
  if (!data || data.length === 0) return new Uint8Array(0);
  const key = await importMegaKey(aesKey);
  const out = new Uint8Array(data.length);
  let produced = 0;
  while (produced < data.length) {
    const absolute = byteOffset + produced;
    const startBlock = Math.floor(absolute / 16);
    const inBlock = absolute % 16;
    const remaining = data.length - produced;
    const span = Math.min(remaining + inBlock, 65536);
    const keystream = await ctrKeystream(key, nonce, startBlock, span);
    const usable = Math.min(span - inBlock, remaining);
    for (let i = 0; i < usable; i += 1) {
      out[produced + i] = data[produced + i] ^ keystream[inBlock + i];
    }
    produced += usable;
  }
  return out;
}

// ----------------------------------------------------------- title matching

const ROMAN_SEASON = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
const WORD_SEASON = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
  sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};
const SEASON_RES = [
  /^(.+?)\s+Season\s+(\d{1,2})\s*$/i,
  /^(.+?)\s+(?:(\d{1,2})(?:st|nd|rd|th)|(?:First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth))\s+Season\s*$/i,
  /^(.+?)\s*[-–—:]?\s*S(\d{1,2})\s*$/i,
  /^(.+?)\s+(?:Part|Cour)\s+(\d{1,2})\s*$/i,
  /^(.+?)\s+Season\s+([IVX]{1,4})\s*$/i,
  /^(.+?)\s+(II|III|IV|V|VI|VII|VIII)\s*$/,
];

function normText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseTitleSeason(title) {
  const text = String(title || "").replace(/\s+/g, " ").trim();
  if (!text) return { base: "", season: 1, explicit: false };
  for (const pattern of SEASON_RES) {
    const match = text.match(pattern);
    if (!match) continue;
    const base = match[1].trim().replace(/^[\s\-–—:]+|[\s\-–—:]+$/g, "");
    if (!base) continue;
    let raw = match[2];
    if (!raw) {
      const word = text.match(/(First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth)/i);
      raw = word ? String(WORD_SEASON[word[1].toLowerCase()] || 0) : "0";
    }
    const season = /^\d+$/.test(raw) ? parseInt(raw, 10) : ROMAN_SEASON[raw.toUpperCase()] || 0;
    if (season >= 1) return { base, season, explicit: true };
  }
  if (text.includes(":")) {
    const left = text.split(":")[0].trim();
    const inner = parseTitleSeason(left);
    if (inner.explicit) return inner;
  }
  return { base: text, season: 1, explicit: false };
}

function candidateTitles(hit) {
  const names = [];
  for (const key of ["name", "objectID"]) {
    const val = hit[key];
    if (typeof val === "string" && val.trim()) names.push(val.trim());
  }
  const alt = hit.alternative_titles;
  if (alt && typeof alt === "object" && typeof alt.en === "string" && alt.en.trim()) names.push(alt.en.trim());
  const details = hit.details;
  if (details && typeof details === "object" && typeof details.english_title === "string" && details.english_title.trim()) {
    names.push(details.english_title.trim());
  }
  if (Array.isArray(hit.other_names)) {
    for (const item of hit.other_names) {
      if (typeof item === "string" && item.trim()) names.push(item.trim());
    }
  }
  return names;
}

function scoreCandidate(targetTitle, hit) {
  const targetFull = normText(targetTitle);
  const targetParsed = parseTitleSeason(targetTitle);
  const targetBase = normText(targetParsed.base);
  const targetShort = normText(targetParsed.base.split(":")[0]);
  const targetTokens = new Set(targetBase.split(" ").filter(Boolean));
  let best = 0;
  for (const name of candidateTitles(hit)) {
    const full = normText(name);
    if (!full) continue;
    if (full === targetFull) return 100;
    const parsed = parseTitleSeason(name);
    if (parsed.season !== targetParsed.season) continue;
    const base = normText(parsed.base);
    const short = normText(parsed.base.split(":")[0]);
    let score = 0;
    if (base === targetBase && targetBase) {
      score = targetParsed.explicit || parsed.explicit ? 92 : 88;
    } else if (targetShort && short && short === targetShort) {
      score = 84;
    } else {
      const tokens = new Set(base.split(" ").filter(Boolean));
      if (!targetTokens.size || !tokens.size) continue;
      let overlapCount = 0;
      for (const token of targetTokens) if (tokens.has(token)) overlapCount += 1;
      const overlap = overlapCount / Math.max(targetTokens.size, tokens.size);
      if (overlap < 0.7) continue;
      score = Math.floor(60 + overlap * 25);
    }
    if (score > best) best = score;
  }
  return best;
}

async function findAwMatches(title, limit = 3) {
  const key = normText(title);
  if (!key) return [];
  const parsed = parseTitleSeason(title);
  const queries = [String(title).trim()];
  if (parsed.base && normText(parsed.base) !== key) queries.push(parsed.base);
  const shortBase = parsed.base.split(":")[0].trim();
  if (shortBase && !queries.some((q) => normText(q) === normText(shortBase))) queries.push(shortBase);
  const seen = new Set();
  const candidates = [];
  for (const q of queries) {
    let hits = [];
    try {
      hits = await awSearchRaw(q, 10);
    } catch (exc) {
      hits = [];
    }
    for (const hit of hits) {
      const docId = String(hit.objectID || hit.name || "").trim();
      if (!docId || seen.has(docId)) continue;
      seen.add(docId);
      candidates.push({ docId, score: scoreCandidate(title, hit) });
    }
    if (candidates.some((c) => c.score >= 92)) break;
  }
  const ranked = candidates
    .filter((c) => c.score >= 70)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((c) => c.docId);
  if (ranked.length) awMatchCache.set(key, { docId: ranked[0], at: Date.now() });
  return ranked;
}

async function findAwMatch(title) {
  const key = normText(title);
  if (!key) return null;
  const cached = awMatchCache.get(key);
  if (cached && Date.now() - cached.at < AW_MATCH_TTL_MS) return cached.docId;
  const matches = await findAwMatches(title, 1);
  return matches[0] || null;
}

// ------------------------------------------------------ episode resolution

const ANIMEIFY_QUALITY_ORDER = {
  fhd: ["GDFhdQ", "FRFhdQ", "GDLink", "FRLink", "MALink", "FRLowQ", "OKLink"],
  hd: ["GDLink", "FRLink", "MALink", "FRLowQ", "OKLink", "GDFhdQ", "FRFhdQ"],
  sd: ["FRLowQ", "GDLink", "FRLink", "MALink", "OKLink", "GDFhdQ", "FRFhdQ"],
};
const ANIMEIFY_FIELD_TIER = {
  GDFhdQ: "fhd", FRFhdQ: "fhd", GDLink: "hd", FRLink: "hd", MALink: "hd", FRLowQ: "sd", OKLink: "hd",
};

function normaliseServerTier(rawQuality) {
  const text = String(rawQuality || "").trim().toLowerCase();
  if (text.includes("1080") || text.includes("fhd") || text.includes("full") || text.includes("4k")) return "fhd";
  if (text.includes("720") || text === "hd") return "hd";
  if (text.includes("480") || text.includes("360") || text.includes("sd") || text.includes("low")) return "sd";
  return "hd";
}

async function resolveAnimeifyRow(row, quality) {
  const q = normaliseQuality(quality);
  const order = ANIMEIFY_QUALITY_ORDER[q] || ANIMEIFY_QUALITY_ORDER.fhd;
  const attempts = [];
  for (const field of order) {
    const value = String(row[field] || "").trim();
    if (!value) continue;
    try {
      let info;
      if (field === "GDLink" || field === "GDFhdQ") info = await resolveGoogleDrive(value);
      else if (field === "FRLink" || field === "FRFhdQ" || field === "FRLowQ") info = await resolveMediafire(value);
      else if (field === "OKLink") info = await resolveOkru(value);
      else info = await resolveMega(value);
      info.field = field;
      info.tier = info.tier || ANIMEIFY_FIELD_TIER[field] || q;
      info.requested = q;
      info.source = "animeify";
      attempts.push({ field, ok: true, host: info.host, tier: info.tier });
      return { info, attempts };
    } catch (exc) {
      attempts.push({ field, ok: false, error: errorText(exc) });
    }
  }
  const err = new Error(`every host failed for ${q}: ${JSON.stringify(attempts)}`);
  err.attempts = attempts;
  throw err;
}

function extractDriveId(link) {
  const a = String(link).match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/i);
  if (a) return a[1];
  const b = String(link).match(/[?&]id=([A-Za-z0-9_-]+)/i);
  return b ? b[1] : "";
}

function extractMediafireCode(link) {
  const a = String(link).match(/mediafire\.com\/(?:file|file_premium|download)\/([A-Za-z0-9]+)/i);
  if (a) return a[1];
  const b = String(link).match(/mediafire\.com\/\?([A-Za-z0-9]+)/i);
  return b ? b[1] : "";
}

function extractMegaSpec(link) {
  const a = String(link).match(/mega\.(?:co\.)?nz\/file\/([A-Za-z0-9_-]+)#([A-Za-z0-9_-]+)/i);
  if (a) return `${a[1]}!${a[2]}`;
  const b = String(link).match(/mega\.(?:co\.)?nz\/#!([A-Za-z0-9_-]+)!([A-Za-z0-9_-]+)/i);
  return b ? `${b[1]}!${b[2]}` : "";
}

async function resolveAwServerEntry(entry) {
  const link = String(entry.link || "").trim();
  if (!link) throw new Error("empty server link");
  const name = canonicalAwHostName(entry.name, link);
  if (name === "PD") return resolvePixeldrain(link);
  if (name === "GD") {
    const id = extractDriveId(link);
    if (!id) throw new Error("drive link missing file id");
    return resolveGoogleDrive(id);
  }
  if (name === "MF" || name === "MF2") {
    const code = extractMediafireCode(link);
    if (!code) throw new Error("mediafire link missing code");
    return resolveMediafire(code);
  }
  if (name === "MG") {
    const spec = extractMegaSpec(link);
    if (!spec) throw new Error("mega link missing handle/key");
    return resolveMega(spec);
  }
  if (name === "OK") {
    const mid = link.match(/ok\.ru\/(?:videoembed|video)\/(\d+)/i)?.[1] || link;
    return resolveOkru(mid);
  }
  throw new Error(`unsupported host ${name || "unknown"}`);
}

async function resolveAwEpisode(animeId, episode, quality, excludeHost = "") {
  const docId = stripAwPrefix(animeId).trim();
  const q = normaliseQuality(quality);
  const servers = await awEpisodeServers(animeId, episode);
  if (!servers.length) throw new Error(`animewitcher has no servers for ${docId} ep ${episode}`);
  const supported = [];
  for (const entry of servers) {
    if (entry.visible === false) continue;
    const link = String(entry.link || "").trim();
    const name = canonicalAwHostName(entry.name, link);
    if (!AW_HOST_PRIORITY.includes(name)) continue;
    supported.push({ tier: normaliseServerTier(entry.quality), rank: AW_HOST_PRIORITY.indexOf(name), name, entry });
  }
  if (!supported.length) {
    throw new Error(`animewitcher has no supported hosts (PD/GD/MF/MG/OK) for ${docId} ep ${episode}`);
  }
  const tierOrder = AW_QUALITY_ORDER[q] || AW_QUALITY_ORDER.fhd;
  const ex = String(excludeHost || "").trim().toLowerCase();
  supported.sort((a, b) => {
    if (ex) {
      const ae = a.name.toLowerCase() === ex || (ex === "pixeldrain" && a.name === "PD") ? 1 : 0;
      const be = b.name.toLowerCase() === ex || (ex === "pixeldrain" && b.name === "PD") ? 1 : 0;
      if (ae !== be) return ae - be;
    }
    const ai = tierOrder.indexOf(a.tier);
    const bi = tierOrder.indexOf(b.tier);
    if (ai !== bi) return ai - bi;
    return a.rank - b.rank;
  });
  const attempts = [];
  for (const cand of supported) {
    try {
      const info = await resolveAwServerEntry(cand.entry);
      info.field = `AW:${cand.name}:${cand.entry.quality || cand.tier}`;
      info.tier = cand.tier;
      info.requested = q;
      info.source = "animewitcher";
      info.aw_id = docId;
      attempts.push({ field: info.field, ok: true, host: info.host, tier: cand.tier });
      return { info, attempts };
    } catch (exc) {
      attempts.push({
        field: `AW:${cand.name}:${cand.entry.quality || cand.tier}`,
        ok: false,
        error: errorText(exc),
      });
    }
  }
  throw new Error(`animewitcher every host failed for ${docId} ep ${episode} (${q}): ${JSON.stringify(attempts)}`);
}

async function resolveAwForAnimeify(title, episode, quality) {
  const docIds = await findAwMatches(title, 3);
  if (!docIds.length) throw new Error(`animewitcher no matching title found for ${JSON.stringify(title)}`);
  const epCandidates = [String(episode)];
  if (["0", "00", "movie", "full"].includes(String(episode).trim().toLowerCase()) && !epCandidates.includes("1")) {
    epCandidates.push("1");
  }
  let lastErr = null;
  for (const docId of docIds) {
    for (const epCand of epCandidates) {
      try {
        return await resolveAwEpisode(docId, epCand, quality);
      } catch (exc) {
        lastErr = exc;
      }
    }
  }
  throw lastErr || new Error(`animewitcher failed for ${JSON.stringify(title)}`);
}

// -------------------------------------------------------------- trailers

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_PATTERNS = [
  /(?:youtube\.com|youtube-nocookie\.com)\/embed\/([A-Za-z0-9_-]{11})/i,
  /(?:youtube\.com|youtube-nocookie\.com)\/(?:shorts|v|live)\/([A-Za-z0-9_-]{11})/i,
  /youtube\.com\/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})/i,
  /youtu\.be\/([A-Za-z0-9_-]{11})/i,
];

function extractYoutubeId(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (YT_ID_RE.test(text)) return text;
  for (const pattern of YT_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return "";
}

function trailerPayload(youtubeId, source = "") {
  const yid = extractYoutubeId(youtubeId);
  if (!yid) return { ok: true, youtube_id: "" };
  return {
    ok: true,
    youtube_id: yid,
    embed_url: `https://www.youtube-nocookie.com/embed/${yid}?rel=0`,
    watch_url: `https://www.youtube.com/watch?v=${yid}`,
    source,
  };
}

async function jikanGet(url) {
  try {
    const resp = await timedFetch(url, { headers: { "User-Agent": "rokanime-worker/1.0" } }, 10000);
    if (resp.status !== 200) return null;
    const data = await resp.json();
    return data.data;
  } catch (exc) {
    return null;
  }
}

function jikanTrailerId(item) {
  if (!item || typeof item !== "object") return "";
  const tr = item.trailer;
  if (!tr || typeof tr !== "object") return "";
  return (
    extractYoutubeId(tr.youtube_id) ||
    extractYoutubeId(tr.embed_url) ||
    extractYoutubeId(tr.url) ||
    ""
  );
}

async function jikanTrailer(malId = "", title = "") {
  const mal = String(malId || "").trim();
  if (/^\d+$/.test(mal)) {
    const item = await jikanGet(`https://api.jikan.moe/v4/anime/${mal}`);
    const yid = jikanTrailerId(item);
    if (yid) return yid;
  }
  const text = String(title || "").trim();
  if (text) {
    const queries = [text];
    const parsed = parseTitleSeason(text);
    if (parsed.base && normText(parsed.base) !== normText(text)) queries.push(parsed.base);
    for (const q of queries) {
      const data = await jikanGet(`https://api.jikan.moe/v4/anime?q=${enc(q)}&limit=1`);
      const item = Array.isArray(data) ? data[0] : data;
      const yid = jikanTrailerId(item);
      if (yid) return yid;
    }
  }
  return "";
}

async function findAnimeRaw(animeId, title = "") {
  const query = animeId && (animeId[0] === "x" || animeId[0] === "X") ? animeId.slice(1) : animeId;
  const tokens = [];
  const push = (t) => {
    const clean = String(t || "").trim();
    if (clean && !tokens.includes(clean)) tokens.push(clean);
  };
  if (title) push(title);
  push(query);
  const stemRaw = String(query || "").replace(/_/g, " ").split(" ")[0] || query;
  const parts = stemRaw.match(/[A-Z]+(?=[A-Z][a-z]|$)|[A-Z]?[a-z]+|\d+/g);
  if (parts && parts[0] && parts[0].length >= 2) push(parts[0]);
  for (const len of [8, 6, 5]) {
    if (stemRaw.length > len) push(stemRaw.slice(0, len));
  }
  for (const token of tokens) {
    let rows = [];
    try {
      rows = await animeify.search(token);
    } catch (exc) {
      rows = [];
    }
    const hit = (rows || []).find((r) => r && r.AnimeId === animeId);
    if (hit) return hit;
  }
  for (const start of [0, 20, 40]) {
    try {
      const rows = await animeify.latestAnime(start);
      const hit = (rows || []).find((r) => r && r.AnimeId === animeId);
      if (hit) return hit;
    } catch (exc) {
      return null;
    }
  }
  return null;
}

async function resolveTrailer(animeId, title = "") {
  let malId = "";
  let yid = "";
  let source = "";
  if (isAwId(animeId)) {
    const details = await awAnimeDetails(animeId).catch(() => ({}));
    malId = String(details.mal_id || "").trim();
    title = title || String(details.name || "").trim() || stripAwPrefix(animeId);
    yid = extractYoutubeId(details.youtube_video_id);
    if (yid) source = "animewitcher";
  } else {
    const found = await findAnimeRaw(animeId, title).catch(() => null);
    if (found) {
      yid = extractYoutubeId(found.YTTrailer) || extractYoutubeId(found.Trailer);
      const rawMal = String(found.MalId_org || found.MalId || "").trim();
      if (/^\d+$/.test(rawMal)) malId = rawMal;
      title = title || String(found.EN_Title || "").trim() || animeId;
      if (yid) source = "animeify";
    }
    if (!yid && title) {
      const awId = await findAwMatch(title).catch(() => null);
      if (awId) {
        const awDetails = await awAnimeDetails(awId).catch(() => ({}));
        if (!malId) {
          const rawMal = String(awDetails.mal_id || "").trim();
          if (/^\d+$/.test(rawMal)) malId = rawMal;
        }
        yid = extractYoutubeId(awDetails.youtube_video_id);
        if (yid) source = "animewitcher";
      }
    }
  }
  if (!yid) {
    yid = await jikanTrailer(malId, title);
    if (yid) source = "jikan";
  }
  return trailerPayload(yid, source);
}

// ------------------------------------------------------------- API handlers

async function handleHealthz() {
  return jsonResponse({
    ok: true,
    service: "rokanime-worker",
    time: new Date().toISOString(),
  });
}

function parseAiredYear(aired) {
  const m = String(aired || "").match(/\b(19|20)\d{2}\b/);
  return m ? Number(m[0]) : 0;
}

function filterAndSortNewAnime(items, limit = 20) {
  const minYear = new Date().getUTCFullYear() - 1;
  const seen = new Set();
  const deduped = [];
  items.forEach((item, idx) => {
    if (!item || !item.anime_id || seen.has(item.anime_id)) return;
    seen.add(item.anime_id);
    deduped.push({ item, year: parseAiredYear(item.aired), idx });
  });
  const recent = deduped.filter((entry) => entry.year >= minYear);
  const pool = recent.length >= 6 ? recent : deduped.filter((entry) => entry.year > 0);
  const source = pool.length ? pool : deduped;
  source.sort((a, b) => (b.year - a.year) || (a.idx - b.idx));
  return source.slice(0, limit).map((entry) => entry.item);
}

const SEASON_NAME_RANK = {
  winter: 1,
  "شتاء": 1,
  spring: 2,
  "ربيع": 2,
  summer: 3,
  "صيف": 3,
  fall: 4,
  autumn: 4,
  "خريف": 4,
};

const MONTH_TO_SEASON_RANK = {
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

function parseExactDateTs(raw) {
  const s = cleanAiredText(raw);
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
  const relRaw = String(ep.released || "").trim();
  const relTs = parseExactDateTs(relRaw);
  const airedRaw = cleanAiredText(an.aired || "");
  const airedTs = parseExactDateTs(airedRaw);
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
      season = SEASON_NAME_RANK[sm[1].toLowerCase()] || 0;
    } else if (airedTs) {
      const d = new Date(airedTs);
      season = monthToSeasonRank(d.getUTCMonth());
    } else {
      const mm = airedRaw.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
      if (mm) season = MONTH_TO_SEASON_RANK[mm[1].toLowerCase()] || 0;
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

function shapeLatestEpisodeRows(rows) {
  const shaped = (Array.isArray(rows) ? rows : []).map((entry) => {
    const epRaw = (entry && entry.Episode) || {};
    const episode = shapeEpisode(epRaw);
    episode.id = String(epRaw.eId || "");
    const anime = shapeAnime((entry && entry.Anime) || {});
    const meta = parseEpisodeSeasonMeta({ anime, episode });
    if (meta.exactTs > 0) episode.exact_date = new Date(meta.exactTs).toISOString().slice(0, 10);
    return { anime, episode };
  });
  shaped.sort(compareLatestEpisodes);
  return shaped;
}

const EPISODE_POOL_PAGES = 24;
const EPISODE_POOL_TTL_MS = 5 * 60 * 1000;
const episodePoolCache = new Map();

async function getSeasonSortedEpisodeWindow(windowIndex) {
  const cached = episodePoolCache.get(windowIndex);
  if (cached && Date.now() - cached.ts < EPISODE_POOL_TTL_MS) {
    return cached;
  }
  const baseOffset = windowIndex * EPISODE_POOL_PAGES * 25;
  const offsets = Array.from({ length: EPISODE_POOL_PAGES }, (_, i) => baseOffset + i * 25);
  const settled = await Promise.allSettled(offsets.map((off) => animeify.latestEpisodes(off)));
  const seen = new Set();
  const rows = [];
  let sawEmptyOrShort = false;
  let totalRaw = 0;
  let anySuccess = false;
  for (let i = 0; i < settled.length; i += 1) {
    const res = settled[i];
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    anySuccess = true;
    const chunk = res.value;
    totalRaw += chunk.length;
    if (chunk.length < 20) sawEmptyOrShort = true;
    for (const row of chunk) {
      const epRaw = (row && row.Episode) || {};
      const anRaw = (row && row.Anime) || {};
      const key = epRaw.eId ? `eid:${epRaw.eId}` : `ae:${anRaw.AnimeId || ""}|${epRaw.Episode || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  if (!anySuccess) throw new Error("تعذر جلب قائمة الحلقات الجديدة");
  const episodes = shapeLatestEpisodeRows(rows);
  const entry = {
    ts: Date.now(),
    episodes,
    hasMoreRaw: !sawEmptyOrShort && totalRaw > 0,
  };
  if (episodePoolCache.size >= 4) {
    episodePoolCache.delete(episodePoolCache.keys().next().value);
  }
  episodePoolCache.set(windowIndex, entry);
  return entry;
}

async function handleEpisodes(url) {
  const rawFrom = parseInt(url.searchParams.get("from") || "0", 10);
  const from = Number.isFinite(rawFrom) && rawFrom >= 0 ? rawFrom : 0;
  const rawLimit = parseInt(url.searchParams.get("limit") || "25", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 25;
  const mode = (url.searchParams.get("mode") || "").trim().toLowerCase();

  if (mode === "season") {
    const windowSize = EPISODE_POOL_PAGES * 25;
    const windowIndex = Math.floor(from / windowSize);
    const offsetInWindow = from % windowSize;
    try {
      const pool = await getSeasonSortedEpisodeWindow(windowIndex);
      const slice = pool.episodes.slice(offsetInWindow, offsetInWindow + limit);
      const nextFrom = from + slice.length;
      const moreInWindow = offsetInWindow + slice.length < pool.episodes.length;
      const hasMore = slice.length > 0 && (moreInWindow || pool.hasMoreRaw);
      return jsonResponse({
        episodes: slice,
        from,
        count: slice.length,
        next_from: moreInWindow ? nextFrom : (windowIndex + 1) * windowSize,
        has_more: hasMore,
        season_sorted: true,
        window_index: windowIndex,
      });
    } catch (exc) {
      return jsonResponse({ error: errorText(exc), episodes: [], from, count: 0, has_more: false }, 502);
    }
  }

  try {
    const rows = await animeify.latestEpisodes(from);
    const list = Array.isArray(rows) ? rows : [];
    const episodes = shapeLatestEpisodeRows(list);
    return jsonResponse({
      episodes,
      from,
      count: episodes.length,
      next_from: from + list.length,
      // Animeify occasionally omits 1 deleted row from a 25-row page (returning 24),
      // so treat pages with >= 20 rows as having more pages.
      has_more: list.length >= 20,
    });
  } catch (exc) {
    return jsonResponse({ error: errorText(exc), episodes: [], from, count: 0, has_more: false }, 502);
  }
}

async function handleHome() {
  const errors = {};
  let newEpisodes = [];
  let newAnime = [];
  let catalog = [];
  try {
    const rows = await animeify.latestEpisodes(0);
    newEpisodes = shapeLatestEpisodeRows(rows);
  } catch (exc) {
    errors.new_episodes = errorText(exc);
  }
  try {
    const [page0, page1, page2] = await Promise.allSettled([
      animeify.latestAnime(0),
      animeify.latestAnime(20),
      animeify.latestAnime(40),
    ]);
    const raw = [];
    if (page0.status === "fulfilled" && Array.isArray(page0.value)) raw.push(...page0.value);
    if (page1.status === "fulfilled" && Array.isArray(page1.value)) raw.push(...page1.value);
    if (page2.status === "fulfilled" && Array.isArray(page2.value)) raw.push(...page2.value);
    if (!raw.length && page0.status === "rejected") throw page0.reason;
    const shaped = raw.map(shapeAnime);
    const seenCat = new Set();
    for (const item of shaped) {
      if (!item || !item.anime_id || seenCat.has(item.anime_id)) continue;
      seenCat.add(item.anime_id);
      catalog.push(item);
      if (catalog.length >= 60) break;
    }
    newAnime = filterAndSortNewAnime(shaped, 20);
  } catch (exc) {
    errors.new_anime = errorText(exc);
  }
  return jsonResponse({ new_episodes: newEpisodes, new_anime: newAnime, catalog, errors });
}

const ARABIC_ANIME_ALIASES = {
  "ون بيس": "One Piece",
  "ناروتو": "Naruto",
  "ناروتو شيبودن": "Naruto Shippuden",
  "هجوم العمالقه": "Shingeki no Kyojin",
  "الععمالقه": "Shingeki no Kyojin",
  "جوجوتسو": "Jujutsu Kaisen",
  "جوجوتسو كايسن": "Jujutsu Kaisen",
  "قاتل الشياطين": "Kimetsu no Yaiba",
  "كيميتسو": "Kimetsu no Yaiba",
  "بليتش": "Bleach",
  "دراغون بول": "Dragon Ball",
  "دراجون بول": "Dragon Ball",
  "هنتر": "Hunter x Hunter",
  "القناص": "Hunter x Hunter",
  "مذكره الموت": "Death Note",
  "ديث نوت": "Death Note",
  "سولو ليفلينج": "Solo Leveling",
  "سولو": "Solo Leveling",
  "ون بنش مان": "One Punch Man",
  "اكاديميه بطلي": "Boku no Hero Academia",
  "ماي هيرو": "My Hero Academia",
  "بلاك كلوفر": "Black Clover",
  "فيري تيل": "Fairy Tail",
  "المحقق كونان": "Detective Conan",
  "كونان": "Detective Conan",
  "هايكيو": "Haikyuu",
  "رجل المنشار": "Chainsaw Man",
  "سباي اكس فاميلي": "Spy x Family",
  "بلو لوك": "Blue Lock",
  "فينلاند ساغا": "Vinland Saga",
  "فريرين": "Sousou no Frieren",
  "داندادان": "Dandadan",
  "دان دا دان": "Dandadan",
  "طوكيو غول": "Tokyo Ghoul",
  "طوكيو ريفنجرز": "Tokyo Revengers",
  "كود غياس": "Code Geass",
  "فل ميتال": "Fullmetal Alchemist",
  "ستينز جيت": "Steins Gate",
  "ري زيرو": "Re:Zero",
  "موشوكو تينسي": "Mushoku Tensei",
  "اوفرلورد": "Overlord",
  "سورد ارت": "Sword Art Online",
  "كاجويا": "Kaguya-sama",
  "بوكيمون": "Pokemon",
  "يوغي": "Yu-Gi-Oh",
  "كابتن ماجد": "Captain Tsubasa",
  "سلام دانك": "Slam Dunk",
};

function normArabic(text) {
  return String(text || "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

function hasArabic(text) {
  return /[\u0600-\u06ff]/.test(String(text || ""));
}

function diceSimilarity(a, b) {
  const s1 = normSearchTitle(a).replace(/\s+/g, "");
  const s2 = normSearchTitle(b).replace(/\s+/g, "");
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;
  const bigrams = new Map();
  for (let i = 0; i < s1.length - 1; i += 1) {
    const bg = s1.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < s2.length - 1; i += 1) {
    const bg = s2.slice(i, i + 2);
    const cnt = bigrams.get(bg) || 0;
    if (cnt > 0) {
      bigrams.set(bg, cnt - 1);
      hits += 1;
    }
  }
  return (2 * hits) / (s1.length - 1 + s2.length - 1);
}

function scoreSearchResult(item, queryVariants) {
  const titleNorm = normSearchTitle(item.title);
  let best = 0;
  for (const variant of queryVariants) {
    const qNorm = normSearchTitle(variant);
    if (!qNorm || !titleNorm) continue;
    let s = 0;
    if (titleNorm === qNorm) s = 100;
    else if (titleNorm.startsWith(qNorm)) s = 65;
    else if (titleNorm.includes(qNorm)) s = 45;
    else {
      const qTokens = qNorm.split(" ").filter(Boolean);
      const tTokens = new Set(titleNorm.split(" ").filter(Boolean));
      const matched = qTokens.filter((t) => tTokens.has(t)).length;
      const tokenScore = qTokens.length ? (matched / qTokens.length) * 30 : 0;
      const fuzzyScore = diceSimilarity(titleNorm, qNorm) * 35;
      s = Math.max(tokenScore, fuzzyScore);
    }
    if (s > best) best = s;
  }
  const typeText = String(item.type || "").toUpperCase();
  if (typeText.includes("TV")) best += 8;
  const malScore = parseFloat(item.score);
  if (!Number.isNaN(malScore) && malScore > 0) best += Math.min(malScore, 10) * 0.3;
  return best;
}

async function resolveJikanTitle(query) {
  const data = await jikanGet(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=3`);
  if (!Array.isArray(data) || !data.length) return "";
  const first = data[0] || {};
  return String(first.title_english || first.title || "").trim();
}

async function resolveJikanRecommendations(seedTitle) {
  try {
    const resp1 = await timedFetch(
      `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(seedTitle)}&limit=1`,
      { headers: { "User-Agent": "rokanime-worker/1.0" } },
      3000
    );
    if (resp1.status !== 200) return [];
    const d1 = await resp1.json();
    const malId = d1 && Array.isArray(d1.data) && d1.data[0] && d1.data[0].mal_id;
    if (!malId) return [];
    const resp2 = await timedFetch(
      `https://api.jikan.moe/v4/anime/${malId}/recommendations`,
      { headers: { "User-Agent": "rokanime-worker/1.0" } },
      3000
    );
    if (resp2.status !== 200) return [];
    const d2 = await resp2.json();
    if (!Array.isArray(d2 && d2.data)) return [];
    return d2.data
      .slice(0, 4)
      .map((r) => r && r.entry && r.entry.title)
      .filter(Boolean);
  } catch (exc) {
    return [];
  }
}

async function resolvePlayableMatch(title) {
  const candidates = [];
  try {
    candidates.push(...(await animeify.search(title)).map(shapeAnime));
  } catch (exc) {
    /* ignore */
  }
  if (!candidates.length) {
    try {
      candidates.push(...(await awSearch(title, 5)));
    } catch (exc) {
      /* ignore */
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => scoreSearchResult(b, [title]) - scoreSearchResult(a, [title]));
  const best = candidates[0];
  return scoreSearchResult(best, [title]) >= 20 ? best : null;
}

async function handleRecommend(url) {
  const seeds = (url.searchParams.get("seeds") || "")
    .split("||")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2);
  const excludeIds = new Set(
    (url.searchParams.get("excludeIds") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const excludeTitles = new Set(
    (url.searchParams.get("excludeTitles") || "")
      .split("||")
      .map((s) => normSearchTitle(s))
      .filter(Boolean)
  );
  const genreCounts = new Map();
  for (const g of (url.searchParams.get("genres") || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    genreCounts.set(g, (genreCounts.get(g) || 0) + 2);
  }

  const results = [];
  const tryAdd = (item, reason) => {
    if (!item || results.length >= 12) return false;
    const aid = item.anime_id;
    const key = normSearchTitle(item.title);
    if (aid && excludeIds.has(aid)) return false;
    if (key && excludeTitles.has(key)) return false;
    if (aid) excludeIds.add(aid);
    if (key) excludeTitles.add(key);
    results.push({ ...item, reason });
    return true;
  };

  for (const seed of seeds) {
    if (results.length >= 12) break;
    const seedMatch = await resolvePlayableMatch(seed);
    if (seedMatch && seedMatch.genres) {
      for (const g of String(seedMatch.genres).split(",").map((s) => s.trim()).filter(Boolean)) {
        genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
      }
    }
    const recTitles = await resolveJikanRecommendations(seed);
    for (const recTitle of recTitles) {
      if (results.length >= 12) break;
      const match = await resolvePlayableMatch(recTitle);
      if (match) tryAdd(match, `مشابه لـ ${seed}`);
    }
  }

  const topGenres = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([g]) => g)
    .slice(0, 3);

  if (results.length < 12 && topGenres.length) {
    const pool = [];
    try {
      pool.push(...(await animeify.latestAnime(0)).map(shapeAnime));
    } catch (exc) {
      /* ignore */
    }
    for (const g of topGenres.slice(0, 2)) {
      try {
        pool.push(...(await awSearch("", 25, g, "")));
      } catch (exc) {
        /* ignore */
      }
    }
    for (const g of topGenres) {
      for (const item of pool) {
        if (results.length >= 12) break;
        if (matchesGenre(item.genres, g)) {
          tryAdd(item, `حسب ذوقك: ${g}`);
        }
      }
    }
  }

  return jsonResponse({ results, count: results.length });
}

async function handleSearch(url) {
  const query = (url.searchParams.get("q") || "").trim();
  const genre = (url.searchParams.get("genre") || "").trim();
  const year = normaliseYear(url.searchParams.get("year") || "");
  if (!query && !genre && !year) {
    return jsonResponse({ results: [], query: "", genre, year, count: 0 });
  }
  const results = [];
  const seenIds = new Set();
  const seenTitles = new Set();
  let animeifyError = null;
  let awError = null;
  const keep = (item) => matchesGenre(item.genres, genre) && matchesYear(item.aired, year);
  const addItems = (items, filterIt = true) => {
    for (const item of items || []) {
      if (filterIt && !keep(item)) continue;
      const aid = item.anime_id;
      if (aid && seenIds.has(aid)) continue;
      const key = normSearchTitle(item.title);
      if (key && seenTitles.has(key)) continue;
      if (aid) seenIds.add(aid);
      if (key) seenTitles.add(key);
      results.push(item);
    }
  };
  const runProviders = async (q) => {
    try {
      addItems((await animeify.search(q)).map(shapeAnime), true);
    } catch (exc) {
      animeifyError = errorText(exc);
    }
    try {
      addItems(await awSearch(q, 25, genre, year), true);
    } catch (exc) {
      awError = errorText(exc);
    }
  };

  let effectiveQuery = query;
  const queryVariants = query ? [query] : [];
  if (query) {
    const arKey = normArabic(query);
    const alias = ARABIC_ANIME_ALIASES[arKey];
    if (alias) {
      effectiveQuery = alias;
      queryVariants.push(alias);
    }
    await runProviders(effectiveQuery);
    if (!results.length && !hasArabic(effectiveQuery)) {
      const tokens = normSearchTitle(effectiveQuery).split(" ").filter((t) => t.length >= 4);
      if (tokens.length > 1) {
        const longest = [...tokens].sort((a, b) => b.length - a.length)[0];
        await runProviders(longest);
      }
    }
    if (!results.length) {
      const jikanTitle = await resolveJikanTitle(effectiveQuery);
      if (jikanTitle && normSearchTitle(jikanTitle) !== normSearchTitle(effectiveQuery)) {
        effectiveQuery = jikanTitle;
        queryVariants.push(jikanTitle);
        await runProviders(jikanTitle);
      }
    }
    if (results.length > 1) {
      results.sort((a, b) => scoreSearchResult(b, queryVariants) - scoreSearchResult(a, queryVariants));
    }
  } else {
    try {
      addItems((await animeify.latestAnime(0)).map(shapeAnime), true);
    } catch (exc) {
      animeifyError = errorText(exc);
    }
    try {
      addItems(await awSearch("", 40, genre, year), true);
    } catch (exc) {
      awError = errorText(exc);
    }
  }
  const limited = query ? results : results.slice(0, 40);
  if (animeifyError && awError && !limited.length) {
    return jsonResponse({ results: [], error: animeifyError, query, genre, year }, 502);
  }
  const payload = { results: limited, query, genre, year, count: limited.length };
  if (effectiveQuery && effectiveQuery !== query) payload.effective_query = effectiveQuery;
  if (animeifyError) payload.animeify_error = animeifyError;
  if (awError) payload.animewitcher_error = awError;
  return jsonResponse(payload);
}

function normSearchTitle(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/uu+/g, "u")
    .replace(/ou+/g, "o")
    .replace(/oo+/g, "o")
    .replace(/ii+/g, "i")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlText(value) {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchAnilistSynopsis(title) {
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle || cleanTitle.length < 2) return "";
  try {
    const query = `query ($search: String) { Media(search: $search, type: ANIME) { description(asHtml: false) } }`;
    const res = await timedFetch(
      "https://graphql.anilist.co",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables: { search: cleanTitle } }),
      },
      4000
    );
    if (!res || !res.ok) return "";
    const json = await res.json();
    const desc = json && json.data && json.data.Media ? json.data.Media.description : "";
    const clean = stripHtmlText(desc);
    return clean.length > 600 ? clean.slice(0, 597).trimEnd() + "…" : clean;
  } catch (exc) {
    return "";
  }
}

async function handleAnime(url) {
  const animeId = (url.searchParams.get("id") || "").trim();
  let source = (url.searchParams.get("source") || "").trim().toLowerCase();
  const rawTitleParam = (url.searchParams.get("title") || "").trim();
  const titleParam =
    rawTitleParam &&
    rawTitleParam !== animeId &&
    rawTitleParam !== stripAwPrefix(animeId)
      ? rawTitleParam
      : "";
  if (!animeId) return jsonResponse({ error: "id is required" }, 400);
  const isAw = source === "animewitcher" || isAwId(animeId);
  let rows = [];
  let awName = "";
  let awHosts = null;
  let awDetails = null;
  let animeifyRaw = null;
  try {
    if (isAw) {
      awDetails = await awAnimeDetails(animeId);
      awName = String(awDetails.name || "").trim();
      awHosts = hostFlagsFromMap(awDetails.servers);
      rows = await awEpisodes(animeId);
    } else {
      const [epRows, rawItem] = await Promise.all([
        animeify.episodes(animeId),
        findAnimeRaw(animeId, titleParam).catch(() => null),
      ]);
      rows = epRows;
      animeifyRaw = rawItem;
    }
  } catch (exc) {
    return jsonResponse({ error: errorText(exc) }, 502);
  }
  const shapedInfo = animeifyRaw ? shapeAnime(animeifyRaw) : null;
  let title = titleParam || (shapedInfo && shapedInfo.title) || (isAw ? awName : "") || (isAw ? stripAwPrefix(animeId) : animeId);
  if (isAw && isAwId(title)) title = stripAwPrefix(title);
  const episodes = (rows || []).map((row) => ({
    episode: row.Episode,
    hosts: isAw ? awHosts : shapeEpisode(row).hosts,
    status: null,
    progress: 0,
    on_disk: false,
  }));
  episodes.sort((a, b) => episodeSortKey(a.episode) - episodeSortKey(b.episode));
  const payload = {
    anime_id: animeId,
    title,
    source: isAw ? "animewitcher" : "animeify",
    episodes,
  };
  if (isAw && awDetails) {
    const info = awDetails.details && typeof awDetails.details === "object" ? awDetails.details : {};
    const rating = awDetails.rating && typeof awDetails.rating === "object" ? awDetails.rating : {};
    const story = String(awDetails.story || awDetails.description || awDetails.overview || info.story || info.description || "").trim();
    const score = cleanScore(rating.rate || awDetails.average_rate);
    const aired = cleanAiredText(info.year || info.season || awDetails.season || "");
    const studio = String(info.studio || info.studios || awDetails.studio || awDetails.studios || "").trim();
    const thumb = pickPoster(awDetails);
    const tags = Array.isArray(awDetails.tags) ? awDetails.tags.filter((t) => typeof t === "string") : [];
    if (story) payload.synopsis = story;
    if (score) payload.score = score;
    if (aired) payload.aired = aired;
    if (studio) payload.studio = studio;
    if (thumb) payload.thumbnail = thumb;
    if (awDetails.type) payload.type = normaliseTypeAr(awDetails.type);
    if (tags.length) payload.genres = normaliseGenresAr(tags.join(" · "));
  } else if (shapedInfo) {
    if (shapedInfo.thumbnail) payload.thumbnail = shapedInfo.thumbnail;
    if (shapedInfo.score) payload.score = shapedInfo.score;
    if (shapedInfo.aired) payload.aired = shapedInfo.aired;
    if (shapedInfo.studio) payload.studio = shapedInfo.studio;
    if (shapedInfo.type) payload.type = shapedInfo.type;
    if (shapedInfo.genres) payload.genres = shapedInfo.genres;
    if (shapedInfo.synopsis) payload.synopsis = shapedInfo.synopsis;
    if (shapedInfo.episodes) payload.episodes_total = shapedInfo.episodes;
  }
  if (!payload.synopsis && !isAw && title) {
    try {
      const awId = await findAwMatch(title).catch(() => null);
      if (awId) {
        const awInfo = await awAnimeDetails(awId).catch(() => null);
        if (awInfo) {
          const info = awInfo.details && typeof awInfo.details === "object" ? awInfo.details : {};
          const awStory = String(awInfo.story || awInfo.description || awInfo.overview || info.story || info.description || "").trim();
          if (awStory) payload.synopsis = awStory;
        }
      }
    } catch (exc) {
      /* fall through to AniList */
    }
  }
  if (!payload.synopsis && url.searchParams.get("synopsis") !== "0") {
    const anilistStory = await fetchAnilistSynopsis(title);
    if (anilistStory) payload.synopsis = anilistStory;
  }
  if (payload.type === "فيلم") payload.is_movie = true;
  return jsonResponse(payload);
}

async function handleRelated(url) {
  const animeId = (url.searchParams.get("id") || "").trim();
  const title = (url.searchParams.get("title") || "").trim();
  let relationId = (url.searchParams.get("relation_id") || "").trim();
  if (!animeId) return jsonResponse({ error: "id is required" }, 400);
  if (isAwId(animeId)) {
    const seed = title || stripAwPrefix(animeId);
    const parsed = parseTitleSeason(seed);
    let stem = parsed.base.includes(":") ? parsed.base.split(":")[0].trim() : parsed.base;
    stem = stem.replace(/\s+(?:Movie(?:\s+\d+)?|OVA|Specials?)\s*$/i, "").trim();
    const normStem = normText(stem);
    let related = [];
    try {
      const hits = await awSearch(stem, 20);
      related = hits.filter(
        (item) => item.anime_id !== animeId && normText(item.title).startsWith(normStem) && normStem
      );
    } catch (exc) {
      return jsonResponse({ error: errorText(exc), related: [] }, 502);
    }
    return jsonResponse({ anime_id: animeId, relation_id: "", related, count: related.length });
  }
  if (!relationId) {
    const found = await findAnimeRaw(animeId, title).catch(() => null);
    if (!found) return jsonResponse({ related: [], relation_id: "", anime_id: animeId, note: "not found in the catalogue" });
    relationId = String(found.RelationId || "").trim();
  }
  if (!relationId) return jsonResponse({ related: [], relation_id: "", anime_id: animeId, note: "this title has no RelationId" });
  let rows = [];
  try {
    rows = await animeify.relatedAnime(relationId);
  } catch (exc) {
    return jsonResponse({ error: errorText(exc), related: [], relation_id: relationId }, 502);
  }
  const related = rows.map(shapeAnime).filter((item) => item.anime_id && item.anime_id !== animeId);
  return jsonResponse({ anime_id: animeId, relation_id: relationId, related, count: related.length });
}

function isMovieToken(ep) {
  const s = String(ep ?? "").trim().toLowerCase();
  return s === "movie" || s === "full" || s === "فيلم";
}

async function resolveEpisodeStream(url) {
  const animeId = (url.searchParams.get("animeId") || "").trim();
  const rawEpisode = asciiDigits(url.searchParams.get("episode") || "").trim();
  const quality = normaliseQuality(url.searchParams.get("quality") || "fhd");
  const forceAlt = url.searchParams.get("alt") === "1";
  let title = (url.searchParams.get("title") || "").trim();
  if (!animeId || !rawEpisode) {
    const err = new Error("animeId and episode are required");
    err.status = 400;
    throw err;
  }
  const movieRequested = isMovieToken(rawEpisode);
  const episode = movieRequested ? (isAwId(animeId) ? "1" : "0") : rawEpisode;
  if (isAwId(animeId)) {
    let awErr = null;
    if (!forceAlt) {
      try {
        const { info, attempts } = await resolveAwEpisode(animeId, episode, quality);
        return { info, attempts, title };
      } catch (exc) {
        awErr = exc;
      }
    }
    const queryTitle = (title || stripAwPrefix(animeId)).trim();
    if (queryTitle) {
      try {
        const hits = await animeify.search(queryTitle);
        const normQ = normText(queryTitle);
        const ranked = (hits || [])
          .filter((r) => r && r.AnimeId)
          .sort((a, b) => {
            const ae = normText(a.EN_Title) === normQ ? 1 : 0;
            const be = normText(b.EN_Title) === normQ ? 1 : 0;
            return be - ae;
          })
          .slice(0, 3);
        for (const hit of ranked) {
          const rows = await animeify.episodes(hit.AnimeId).catch(() => []);
          const row = (rows || []).find(
            (r) =>
              episodeMatches(r.Episode, episode) ||
              ((movieRequested || episode === "1") &&
                episodeMatches(r.Episode, "0") &&
                (String(r.Type || "").toUpperCase() === "MOVIE" || rows.length === 1))
          );
          if (!row) continue;
          try {
            const { info, attempts } = await resolveAnimeifyRow(row, quality);
            return { info, attempts, title: hit.EN_Title || queryTitle };
          } catch (exc) {
            /* try next candidate */
          }
        }
      } catch (exc) {
        /* keep original awErr */
      }
    }
    if (forceAlt) {
      try {
        const { info, attempts } = await resolveAwEpisode(animeId, episode, quality, "pixeldrain");
        return { info, attempts, title };
      } catch (exc) {
        awErr = exc;
      }
    }
    const err = awErr instanceof Error ? awErr : new Error(forceAlt ? "لا يوجد سيرفر بديل متاح في Animeify" : errorText(awErr));
    if (!err.status) err.status = 502;
    throw err;
  }
  let lastErr = null;
  if (!forceAlt) {
    try {
      const rows = await animeify.episodes(animeId);
      const row = (rows || []).find(
        (r) =>
          episodeMatches(r.Episode, episode) ||
          (movieRequested && rows.length === 1) ||
          (episode === "0" && episodeMatches(r.Episode, "1") && rows.length === 1)
      );
      if (row) {
        const { info, attempts } = await resolveAnimeifyRow(row, quality);
        return { info, attempts, title };
      }
      lastErr = new Error(`episode ${episode} not found`);
    } catch (exc) {
      lastErr = exc;
    }
  }
  if (!title) {
    try {
      const hit = await findAnimeRaw(animeId, "").catch(() => null);
      if (hit && hit.EN_Title) title = hit.EN_Title;
    } catch (exc) {
      /* title stays empty; AW match may still find it */
    }
  }
  if (!title) title = animeId;
  try {
    const { info, attempts } = await resolveAwForAnimeify(title, episode, quality);
    return { info, attempts, title };
  } catch (exc) {
    const err = new Error(`${errorText(lastErr)} | animewitcher fallback failed: ${errorText(exc)}`);
    err.status = 502;
    throw err;
  }
}

async function handleResolve(url) {
  try {
    const { info, attempts, title } = await resolveEpisodeStream(url);
    return jsonResponse({
      host: info.host,
      tier: info.tier || null,
      source: info.source || null,
      field: info.field || null,
      url: info.host === "mega" ? null : info.url,
      size: info.size || null,
      title,
      attempts,
    });
  } catch (exc) {
    return jsonResponse({ error: errorText(exc) }, exc.status || 502);
  }
}

function upstreamHeaders(info) {
  const headers = { "User-Agent": UA };
  const referer = info.referer || (info.host === "mega" ? "https://mega.nz/" : "https://animeify.net/");
  headers.Referer = referer;
  return headers;
}

function rangeStartFromHeader(rangeHeader) {
  if (!rangeHeader) return null;
  const match = String(rangeHeader).match(/bytes=(\d+)-/);
  return match ? parseInt(match[1], 10) : null;
}

/** Proxy a non-Mega stream straight through with Range support. */
async function proxyDirect(info, request) {
  const headers = upstreamHeaders(info);
  const range = request.headers.get("Range");
  if (range) headers.Range = range;
  const upstream = await timedFetch(info.url, { headers });
  if (info.host === "pixeldrain" && upstream.status === 403) {
    return new Response(null, {
      status: 302,
      headers: withCors({ Location: info.url, "Cache-Control": "no-store" }),
    });
  }
  if (![200, 206].includes(upstream.status)) {
    const body = await upstream.text().catch(() => "");
    return jsonResponse({ error: `${info.host} returned HTTP ${upstream.status}`, detail: body.slice(0, 200) }, 502);
  }
  const outHeaders = withCors({
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
  });
  for (const key of ["Content-Length", "Content-Range"]) {
    const value = upstream.headers.get(key);
    if (value) outHeaders.set(key, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
}

/**
 * Mega: stream-decrypt with Web Crypto AES-128-CTR, honouring HTTP Range.
 *
 * Mega's CTR stream is keyed from byte 0, so to serve bytes [start..end] we ask
 * upstream for the ciphertext from the enclosing 16-byte block boundary, decrypt
 * from that aligned offset (the counter continues from the right block index), then
 * drop the few leading bytes and stop at `end`. Memory stays bounded by the range.
 */
function parseRangeHeader(rangeHeader) {
  if (!rangeHeader) return null;
  const match = String(rangeHeader).match(/bytes=(\d*)-(\d*)/);
  if (!match) return null;
  const start = match[1] === "" ? null : parseInt(match[1], 10);
  const end = match[2] === "" ? null : parseInt(match[2], 10);
  return { start, end };
}

async function proxyMega(info, request) {
  const range = parseRangeHeader(request.headers.get("Range"));
  const knownTotal = info.size ? Number(info.size) : null;
  let reqStart = 0;
  let reqEnd = null;
  if (range) {
    if (range.start === null && range.end !== null && knownTotal) {
      reqStart = Math.max(0, knownTotal - range.end);
    } else {
      reqStart = range.start || 0;
    }
    if (range.end !== null && range.start !== null) reqEnd = range.end;
  }
  const alignedStart = Math.floor(reqStart / 16) * 16;
  const upstreamHeadersIn = upstreamHeaders(info);
  upstreamHeadersIn.Range = `bytes=${alignedStart}-${reqEnd !== null ? reqEnd : ""}`;
  const upstream = await timedFetch(info.url, { headers: upstreamHeadersIn });
  if (![200, 206].includes(upstream.status) || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    const isBandwidth = upstream.status === 509 || upstream.status === 429;
    return jsonResponse(
      {
        error: isBandwidth
          ? `خادم Mega تجاوز حد الباندويث مؤقتاً (HTTP ${upstream.status})`
          : `mega returned HTTP ${upstream.status}`,
        code: isBandwidth ? "BANDWIDTH_LIMIT" : "UPSTREAM_ERROR",
        detail: detail.slice(0, 200),
      },
      502
    );
  }
  const honored = upstream.status === 206;
  const skip = honored ? reqStart - alignedStart : reqStart;
  let total = knownTotal;
  const crTotal = parseContentRangeTotal(upstream.headers.get("Content-Range"));
  if (crTotal !== null) total = crTotal;
  if (total === null) {
    const len = upstream.headers.get("Content-Length");
    // Only when the host ignored Range does Content-Length cover the whole file.
    if (!honored && len && /^\d+$/.test(len)) total = parseInt(len, 10);
  }
  const rangeEnd = reqEnd !== null ? reqEnd : total !== null ? total - 1 : null;
  const wantedLength = rangeEnd !== null ? Math.max(0, rangeEnd - reqStart + 1) : null;

  const reader = upstream.body.getReader();
  let upstreamRead = 0;
  let skipped = 0;
  let emitted = 0;
  let cipherOffsetBase = honored ? alignedStart : 0;

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          if (wantedLength !== null && emitted >= wantedLength) {
            reader.cancel().catch(() => undefined);
            controller.close();
            return;
          }
          const { value, done } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (!value || value.length === 0) continue;
          const plain = await aesCtrDecrypt(info.aesKey, info.nonce, value, cipherOffsetBase + upstreamRead);
          upstreamRead += value.length;
          let chunk = plain;
          if (skipped < skip) {
            const drop = Math.min(skip - skipped, chunk.length);
            skipped += drop;
            chunk = chunk.subarray(drop);
          }
          if (wantedLength !== null) {
            const room = wantedLength - emitted;
            if (chunk.length > room) chunk = chunk.subarray(0, room);
          }
          if (chunk.length > 0) {
            emitted += chunk.length;
            controller.enqueue(chunk);
            return;
          }
        }
      } catch (exc) {
        controller.error(exc);
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });

  const outHeaders = withCors({
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
  });
  if (total !== null && rangeEnd !== null) {
    outHeaders.set("Content-Length", String(Math.max(0, rangeEnd - reqStart + 1)));
    // Content-Range belongs to partial responses only.
    if (range) outHeaders.set("Content-Range", `bytes ${reqStart}-${rangeEnd}/${total}`);
  }
  return new Response(stream, { status: range ? 206 : 200, headers: outHeaders });
}

function redirectToDirect(info, isDownload, request) {
  let target = info.url;
  const pdMatch = info.host === "pixeldrain"
    ? String(info.url || "").match(/pixeldrain\.com\/api\/file\/([A-Za-z0-9_-]+)/i)
    : null;
  const isBrowserNav = Boolean(
    request &&
      request.headers &&
      (request.headers.get("Sec-Fetch-Site") || /\btext\/html\b/i.test(request.headers.get("Accept") || ""))
  );
  if (isDownload && pdMatch && isBrowserNav) {
    // Pixeldrain blocks direct /api/file/* requests carrying Sec-Fetch-Site: cross-site with 403 hotlink_detected.
    // Sending browsers to /u/<id> opens cleanly (200) and downloads same-origin at full speed.
    target = `https://pixeldrain.com/u/${pdMatch[1]}`;
  } else if (isDownload) {
    try {
      const parsed = new URL(info.url);
      if (!parsed.searchParams.has("download")) parsed.searchParams.set("download", "");
      target = parsed.toString().replace(/\?download=(?=&|$)/, "?download");
    } catch (exc) {
      target = !info.url.includes("?") ? `${info.url}?download` : `${info.url}&download`;
    }
  }
  return new Response(null, {
    status: 302,
    headers: withCors({
      Location: target,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    }),
  });
}

async function handleWatch(url, request, ctx) {
  let resolved;
  try {
    resolved = await resolveEpisodeStream(url);
  } catch (exc) {
    return jsonResponse({ error: errorText(exc) }, exc.status || 502);
  }
  const animeId = (url.searchParams.get("animeId") || "").trim();
  const forceAlt = url.searchParams.get("alt") === "1";
  const isDownload = url.searchParams.get("download") === "1";
  let activeInfo = resolved.info;
  // For downloads, prefer a non-Mega host (e.g., Pixeldrain) from Anime Witcher so browsers get
  // exact requested quality, Content-Length, Content-Disposition, and avoid Mega 509/throttling.
  if (isDownload && activeInfo.host === "mega" && !forceAlt && !isAwId(animeId)) {
    const rawEp = asciiDigits(url.searchParams.get("episode") || "").trim();
    const dlQuality = normaliseQuality(url.searchParams.get("quality") || "fhd");
    const fbEp = isMovieToken(rawEp) ? "1" : rawEp;
    const rawParamTitle = (url.searchParams.get("title") || "").trim();
    const candidates = [];
    const pushTitle = (t) => {
      const clean = String(t || "").trim();
      if (clean && !candidates.includes(clean)) candidates.push(clean);
    };
    pushTitle(rawParamTitle);
    pushTitle(resolved.title);
    if (!candidates.length) {
      const hit = await findAnimeRaw(animeId, "").catch(() => null);
      if (hit && hit.EN_Title) pushTitle(hit.EN_Title);
    }
    let matchedNonMega = false;
    for (const dlTitle of candidates) {
      try {
        const fb = await resolveAwForAnimeify(dlTitle, fbEp, dlQuality);
        if (fb && fb.info && fb.info.host !== "mega") {
          activeInfo = fb.info;
          matchedNonMega = true;
          break;
        }
      } catch (exc) {
        /* try canonical title fallback below */
      }
    }
    if (!matchedNonMega && rawParamTitle) {
      const hit = await findAnimeRaw(animeId, "").catch(() => null);
      const canonical = hit && hit.EN_Title ? String(hit.EN_Title).trim() : "";
      if (canonical && !candidates.includes(canonical)) {
        try {
          const fb = await resolveAwForAnimeify(canonical, fbEp, dlQuality);
          if (fb && fb.info && fb.info.host !== "mega") activeInfo = fb.info;
        } catch (exc) {
          /* keep Mega fallback */
        }
      }
    }
  }
  if (activeInfo.host === "pixeldrain" && activeInfo.direct) {
    return redirectToDirect(activeInfo, isDownload, request);
  }
  try {
    let resp = activeInfo.host === "mega" ? await proxyMega(activeInfo, request) : await proxyDirect(activeInfo, request);
    if (activeInfo.host === "mega" && resp.status === 502) {
      let errCode = "";
      try {
        const cloned = await resp.clone().json();
        errCode = cloned && cloned.code ? String(cloned.code) : "";
      } catch (exc) {
        errCode = "";
      }
      if (errCode === "BANDWIDTH_LIMIT") {
        const rawEp = asciiDigits(url.searchParams.get("episode") || "").trim();
        const fbQuality = normaliseQuality(url.searchParams.get("quality") || "fhd");
        if (isAwId(animeId)) {
          const fbEp = isMovieToken(rawEp) ? "1" : rawEp;
          try {
            const fb = await resolveAwEpisode(animeId, fbEp, fbQuality);
            if (fb.info.host === "pixeldrain" && fb.info.direct) {
              return redirectToDirect(fb.info, isDownload, request);
            }
            resp = fb.info.host === "mega" ? await proxyMega(fb.info, request) : await proxyDirect(fb.info, request);
          } catch (exc) {
            /* keep original Mega bandwidth error */
          }
        } else if (!forceAlt) {
          let fbTitle = (url.searchParams.get("title") || resolved.title || "").trim();
          if (!fbTitle) {
            const hit = await findAnimeRaw(animeId, "").catch(() => null);
            if (hit && hit.EN_Title) fbTitle = hit.EN_Title;
          }
          const fbEp = isMovieToken(rawEp) ? "1" : rawEp;
          if (fbTitle) {
            try {
              const fb = await resolveAwForAnimeify(fbTitle, fbEp, fbQuality);
              if (fb.info.host === "pixeldrain" && fb.info.direct) {
                return redirectToDirect(fb.info, isDownload, request);
              }
              resp = fb.info.host === "mega" ? await proxyMega(fb.info, request) : await proxyDirect(fb.info, request);
            } catch (exc) {
              /* keep original Mega bandwidth error */
            }
          }
        }
      }
    }
    if (isDownload && (resp.status === 200 || resp.status === 206)) {
      const rawTitle = (url.searchParams.get("title") || "Rokanime").replace(/[\\/:*?"<>|]+/g, " ").trim() || "Rokanime";
      const rawEp = (url.searchParams.get("episode") || "1").replace(/[\\/:*?"<>|]+/g, "").trim() || "1";
      const asciiEp = rawEp.replace(/[^A-Za-z0-9._-]/g, "") || "1";
      const utf8Name = encodeURIComponent(`${rawTitle} - E${rawEp}.mp4`);
      const headers = new Headers(resp.headers);
      headers.set("Content-Disposition", `attachment; filename="Rokanime-E${asciiEp}.mp4"; filename*=UTF-8''${utf8Name}`);
      return new Response(resp.body, { status: resp.status, headers });
    }
    return resp;
  } catch (exc) {
    return jsonResponse({ error: `${activeInfo.host} proxy failed: ${errorText(exc)}` }, 502);
  }
}

// -------------------------------------------------------------------- router

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") return corsPreflight();

    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "method not allowed" }, 405);
    }

    try {
      if (path === "/healthz") return await handleHealthz();
      if (path === "/api/home") return await handleHome();
      if (path === "/api/episodes") return await handleEpisodes(url);
      if (path === "/api/search") return await handleSearch(url);
      if (path === "/api/recommend") return await handleRecommend(url);
      if (path === "/api/anime") return await handleAnime(url);
      if (path === "/api/related") return await handleRelated(url);
      if (path === "/api/trailer") {
        const animeId = (url.searchParams.get("id") || "").trim();
        const title = (url.searchParams.get("title") || "").trim();
        if (!animeId) return jsonResponse({ error: "id is required" }, 400);
        return jsonResponse(await resolveTrailer(animeId, title));
      }
      if (path === "/api/resolve") return await handleResolve(url);
      if (path === "/api/watch") return await handleWatch(url, request, ctx);
      if (env && env.ASSETS) {
        if (path === "/404.html" || path === "/404") {
          const notFoundReq = new Request(new URL("/404.html", url.origin).toString(), { method: "GET" });
          const nfRes = await env.ASSETS.fetch(notFoundReq);
          if (nfRes.ok) {
            return new Response(nfRes.body, {
              status: 404,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          }
          return jsonResponse({ error: "not found", path }, 404);
        }
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status === 404 && /^\/anime\/[^/]+/i.test(path)) {
          const indexReq = new Request(new URL("/index.html", url.origin).toString(), { method: "GET" });
          const idxRes = await env.ASSETS.fetch(indexReq);
          if (idxRes.ok) {
            const html = (await idxRes.text()).replace("<head>", '<head>\n  <base href="/">');
            return new Response(html, {
              status: 200,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          }
        }
        if (assetRes.status === 404 && !path.startsWith("/api/")) {
          const notFoundReq = new Request(new URL("/404.html", url.origin).toString(), { method: "GET" });
          const nfRes = await env.ASSETS.fetch(notFoundReq);
          if (nfRes.ok) {
            return new Response(nfRes.body, {
              status: 404,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          }
        }
        return assetRes;
      }
      if (path === "/") return await handleHealthz();
      return jsonResponse({ error: "not found", path }, 404);
    } catch (exc) {
      return jsonResponse({ error: errorText(exc) }, 500);
    }
  },
};

// Named exports for the Node test harness (tree-shaken away by Wrangler).
export {
  aesCtrDecrypt,
  counterBlock,
  matchesGenre,
  matchesYear,
  shapeAnime,
  shapeEpisode,
  unpackMegaKey,
  extractYoutubeId,
  trailerPayload,
  normText,
  parseTitleSeason,
  scoreCandidate,
  normaliseYear,
  normaliseQuality,
  parseEpisodeToken,
  withCors,
  jsonResponse,
  corsPreflight,
  resolveGoogleDrive,
  resolveMediafire,
  resolvePixeldrain,
  resolveOkru,
  resolveMega,
  shapeAwHit,
  decodeFirestoreDoc,
  hostFlagsFromMap,
  rangeStartFromHeader,
};
