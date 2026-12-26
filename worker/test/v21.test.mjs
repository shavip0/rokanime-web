import test from "node:test";
import assert from "node:assert/strict";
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

function fsDoc(fields) {
  return json({ fields });
}

test("GET /api/episodes paginates with from and sorts newest eId first", async () => {
  const restore = installFetch(async (url, init) => {
    if (url.includes("load_latest_episodes")) {
      const body = String(init.body || "");
      const fromMatch = body.match(/From=(\d+)/);
      const from = fromMatch ? Number(fromMatch[1]) : 0;
      if (from === 25) {
        return json([
          { Anime: { AnimeId: "xA", EN_Title: "A", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "100", Episode: "1", Released: "NEW" } },
          { Anime: { AnimeId: "xB", EN_Title: "B", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "105", Episode: "2", Released: "NEW" } },
        ]);
      }
      return json(
        Array.from({ length: 25 }, (_, i) => ({
          Anime: { AnimeId: `x${i}`, EN_Title: `Show ${i}`, Type: "SERIES" },
          Episode: { eId: String(200 + i), Episode: "1", Released: "NEW" },
        }))
      );
    }
    return json({});
  });
  try {
    const r0 = await worker.fetch(new Request(BASE + "/api/episodes?from=0"), {}, {});
    const b0 = await r0.json();
    assert.equal(r0.status, 200);
    assert.equal(b0.count, 25);
    assert.equal(b0.has_more, true);
    assert.equal(b0.next_from, 25);
    assert.equal(b0.episodes[0].episode.id, "224");

    const r1 = await worker.fetch(new Request(BASE + "/api/episodes?from=25"), {}, {});
    const b1 = await r1.json();
    assert.equal(b1.count, 2);
    assert.equal(b1.has_more, false);
    assert.equal(b1.next_from, 27);
    assert.deepEqual(b1.episodes.map((e) => e.episode.id), ["105", "100"]);
  } finally {
    restore();
  }
});

test("Pixeldrain 403 redirects browser directly (302) for movie ep=movie", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "0", Type: "MOVIE", FRLink: "blocked" }]);
    }
    if (url.includes("mediafire.com")) {
      return new Response("forbidden", { status: 403 });
    }
    if (url.includes("Settings/search_service")) {
      return fsDoc({ app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } });
    }
    if (url.includes("algolia.net")) {
      return json({ hits: [{ objectID: "Chainsaw Man Movie: Reze-hen", name: "Chainsaw Man Movie: Reze-hen" }] });
    }
    if (url.includes("episodes_summery/summery")) {
      return fsDoc({ episodes: { arrayValue: { values: [{ mapValue: { fields: { doc_id: { stringValue: "001" } } } }] } } });
    }
    if (url.includes("servers2/all_servers")) {
      return fsDoc({
        servers: {
          arrayValue: {
            values: [{
              mapValue: {
                fields: {
                  name: { stringValue: "PD" },
                  quality: { stringValue: "720p" },
                  link: { stringValue: "https://pixeldrain.com/u/7sb4YQ5p" },
                  visible: { booleanValue: true },
                },
              },
            }],
          },
        },
      });
    }
    if (url.includes("pixeldrain.com/api/file/7sb4YQ5p")) {
      return new Response("forbidden from edge", { status: 403 });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=xChainsawManMovieRezehen&episode=movie&quality=hd&title=Chainsaw%20Man%20Movie%3A%20Reze-hen"),
      {}, {}
    );
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://pixeldrain.com/api/file/7sb4YQ5p");
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  } finally {
    restore();
  }
});

test("Mega 509 falls back automatically to Anime Witcher movie ep=1", async () => {
  const rawKey = Buffer.alloc(32, 7).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const restore = installFetch(async (url) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "0", Type: "MOVIE", MALink: `h1!${rawKey}` }]);
    }
    if (url.includes("g.api.mega.co.nz")) {
      return json([{ g: "https://mega.example/file.mp4", s: 1000 }]);
    }
    if (url.includes("mega.example/file.mp4")) {
      return new Response("bandwidth exceeded", { status: 509 });
    }
    if (url.includes("Settings/search_service")) {
      return fsDoc({ app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } });
    }
    if (url.includes("algolia.net")) {
      return json({ hits: [{ objectID: "Test Movie", name: "Test Movie" }] });
    }
    if (url.includes("episodes_summery/summery")) {
      return fsDoc({ episodes: { arrayValue: { values: [{ mapValue: { fields: { doc_id: { stringValue: "001" } } } }] } } });
    }
    if (url.includes("servers2/all_servers")) {
      return fsDoc({
        servers: {
          arrayValue: {
            values: [{
              mapValue: {
                fields: {
                  name: { stringValue: "PD" },
                  quality: { stringValue: "720p" },
                  link: { stringValue: "https://pixeldrain.com/u/mov123" },
                  visible: { booleanValue: true },
                },
              },
            }],
          },
        },
      });
    }
    if (url.includes("pixeldrain.com/api/file/mov123")) {
      return new Response("blocked", { status: 403 });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=xTestMovie&episode=movie&quality=hd&title=Test%20Movie"),
      {}, {}
    );
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://pixeldrain.com/api/file/mov123");
  } finally {
    restore();
  }
});

test("GET /api/anime fetches Arabic story from Anime Witcher when Animeify lacks synopsis", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "1", GDLink: "g1" }]);
    }
    if (url.includes("load_anime_list_v2")) {
      return json([{ AnimeId: "xNaruto", EN_Title: "Naruto", Type: "SERIES", Episodes: "220", Thumbnail: "Naruto.jpg" }]);
    }
    if (url.includes("Settings/search_service")) {
      return fsDoc({ app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } });
    }
    if (url.includes("algolia.net")) {
      return json({ hits: [{ objectID: "Naruto", name: "Naruto" }] });
    }
    if (url.includes("anime_list/Naruto")) {
      return fsDoc({ name: { stringValue: "Naruto" }, story: { stringValue: "قبل لحظات من ولادة ناروتو أوزوماكي" } });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/anime?id=xNaruto"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.synopsis || "", /ناروتو/);
  } finally {
    restore();
  }
});
