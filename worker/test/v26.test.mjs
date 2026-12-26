import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import worker from "../worker.js";

const BASE = "https://rokanime-worker.example";

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => handler(typeof input === "string" ? input : input.url, init || {});
  return () => { globalThis.fetch = original; };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

test("handleAnime ignores title param equal to animeId and returns real title, poster, and Arabic synopsis", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "1", MALink: "h!k" }]);
    }
    if (url.includes("search") || url.includes("load_anime")) {
      return json([
        {
          AnimeId: "xNaruto",
          EN_Title: "Naruto",
          Thumbnail: "naruto.jpg",
          Story: "ناروتو أوزوماكي نينجا شاب يحلم بأن يصبح الهوكاجي في قرية كونوها.",
          Score: "8.0",
          Aired: "Fall 2002",
          Type: "TV",
          Genres: "Action",
        },
      ]);
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/anime?id=xNaruto&source=animeify&title=xNaruto"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.title, "Naruto");
    assert.match(body.thumbnail || "", /naruto\.jpg/);
    assert.match(body.synopsis || "", /ناروتو/);
  } finally {
    restore();
  }
});

test("/404.html and /404 return HTTP 404 directly instead of 200", async () => {
  const env = {
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/404.html") {
          return new Response("<h1>404</h1>", { status: 200, headers: { "Content-Type": "text/html" } });
        }
        return new Response("missing", { status: 404 });
      },
    },
  };
  const r1 = await worker.fetch(new Request(BASE + "/404.html"), env, {});
  assert.equal(r1.status, 404);
  const r2 = await worker.fetch(new Request(BASE + "/404"), env, {});
  assert.equal(r2.status, 404);
});

test("download=1 falls back to canonical EN_Title when short title misses on Anime Witcher", async () => {
  const FAKE_MEGA_KEY = Buffer.alloc(32, 7).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const restore2 = installFetch(async (url, init) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "0", Type: "MOVIE", MALink: `HANDLE123!${FAKE_MEGA_KEY}` }]);
    }
    if (url.includes("g.api.mega.co.nz")) {
      return json([{ g: "https://mega-dl.example/file", s: 1322515240 }]);
    }
    if (url.includes("animeify.net")) {
      return json([{ AnimeId: "xLotRMovie", EN_Title: "The War of the Rohirrim" }]);
    }
    if (url.includes("Settings/search_service")) {
      return json({ fields: { app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } } });
    }
    if (url.includes("algolia.net")) {
      const payload = String(init.body || "");
      if (payload.includes("Rohirrim")) {
        return json({ hits: [{ objectID: "The War of the Rohirrim", name: "The War of the Rohirrim" }] });
      }
      return json({ hits: [] });
    }
    if (url.includes("episodes_summery/summery")) {
      return json({
        fields: {
          episodes: { arrayValue: { values: [{ mapValue: { fields: { doc_id: { stringValue: "001" } } } }] } },
        },
      });
    }
    if (url.includes("servers2/all_servers")) {
      return json({
        fields: {
          servers: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      name: { stringValue: "PD" },
                      quality: { stringValue: "1080p" },
                      link: { stringValue: "https://pixeldrain.com/u/x9EUj5v7" },
                      visible: { booleanValue: true },
                    },
                  },
                },
              ],
            },
          },
        },
      });
    }
    if (url.includes("pixeldrain.com/api/file/x9EUj5v7")) {
      return new Response("forbidden", { status: 403 });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=xLotRMovie&episode=movie&quality=fhd&title=LotR&download=1"),
      {},
      {}
    );
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://pixeldrain.com/api/file/x9EUj5v7?download");
  } finally {
    restore2();
  }
});

test("app.js, index.html, style.css, and sw.js carry v26 fixes", () => {
  const app = fs.readFileSync(path.resolve("docs/app.js"), "utf8");
  assert.doesNotMatch(app, /openAnime\(\{ anime_id: animeId, title: title \|\| animeId, source \}/);
  assert.doesNotMatch(app, /openPlayer\(\{ anime_id: animeId, title: title \|\| animeId, source \}/);
  assert.match(app, /if \(isPlayerFullscreenActive\(\)\) \{\s*exitPlayerFullscreenSafe\(\);\s*return;\s*\}/);
  assert.match(app, /state\.view === "recs" \|\| state\.view === "continue"/);

  const html = fs.readFileSync(path.resolve("docs/index.html"), "utf8");
  assert.doesNotMatch(html, /web-share/);

  const css = fs.readFileSync(path.resolve("docs/style.css"), "utf8");
  assert.match(css, /@media \(max-width: 390px\)/);
  assert.match(css, /@media \(max-width: 340px\)/);

  const sw = fs.readFileSync(path.resolve("docs/sw.js"), "utf8");
  assert.match(sw, /rokanime-shell-v2[6-9]|rokanime-shell-v[3-9]\d/);
});
