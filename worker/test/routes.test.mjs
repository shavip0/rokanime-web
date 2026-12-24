import test from "node:test";
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

import worker from "../worker.js";

const BASE = "https://rokanime-worker.example";

function installFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, init: init || {} });
    return handler(url, init || {});
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

function animeifyFormResponse(endpoint) {
  if (endpoint.includes("load_latest_episodes")) {
    return json([
      {
        Anime: { AnimeId: "xSolo", EN_Title: "Solo Leveling", Thumbnail: "solo.jpg", Type: "TV" },
        Episode: { Episode: "5", eId: "e5", GDFhdQ: "fhdId", GDLink: "hdId" },
      },
    ]);
  }
  if (endpoint.includes("load_latest_anime")) {
    return json([{ AnimeId: "xSolo", EN_Title: "Solo Leveling", Thumbnail: "solo.jpg", Genres: "Action, Fantasy", Premiered: "2024" }]);
  }
  if (endpoint.includes("load_anime_list_v2")) {
    return json([{ AnimeId: "xSolo", EN_Title: "Solo Leveling", Thumbnail: "solo.jpg", Genres: "Action, Fantasy", Premiered: "2024" }]);
  }
  return json([]);
}

// --- router ---------------------------------------------------------------

test("GET /healthz returns JSON with CORS", async () => {
  const res = await worker.fetch(new Request(BASE + "/healthz"), {}, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  const body = await res.json();
  assert.equal(body.ok, true);
});

test("unknown path returns 404 JSON, POST returns 405", async () => {
  const notFound = await worker.fetch(new Request(BASE + "/api/nope"), {}, {});
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("Access-Control-Allow-Origin"), "*");
  const post = await worker.fetch(new Request(BASE + "/api/home", { method: "POST" }), {}, {});
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("Access-Control-Allow-Origin"), "*");
});

test("GET /api/home shapes new episodes and anime", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("animeify.net")) return animeifyFormResponse(url);
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/home"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.new_anime.length, 1);
    assert.equal(body.new_anime[0].title, "Solo Leveling");
    assert.equal(body.new_anime[0].thumbnail, "https://animeify.net/animeify/files/thumbnails/solo.jpg");
    assert.equal(body.new_episodes.length, 1);
    assert.equal(body.new_episodes[0].episode.episode, "5");
    assert.equal(body.new_episodes[0].episode.hosts.fhd, true);
    assert.deepEqual(body.errors, {});
  } finally {
    mock.restore();
  }
});

test("GET /api/search merges sources, filters genre/year and dedupes", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("animeify.net")) return animeifyFormResponse(url);
    if (url.includes("firestore.googleapis.com")) {
      return json({
        fields: {
          app_id: { stringValue: "ALG" },
          browseApiKey: { stringValue: "KEY" },
        },
      });
    }
    if (url.includes("algolia.net")) {
      return json({
        hits: [
          { objectID: "Frieren", name: "Sousou no Frieren", tags: ["مغامرات", "خيال"], details: { year: "2023", eps_num: "28" }, rating: { rate: 9.1 } },
          { objectID: "Solo Leveling", name: "Solo Leveling", tags: ["اكشن"], details: { year: "2024" } },
        ],
      });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/search?q=Solo%20Leveling&genre=Action"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    // Animeify returns Solo (Action, 2024); AW hit Solo is deduped by title; Frieren filtered out by genre.
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0].anime_id, "xSolo");
    assert.equal(body.results[0].source, "animeify");
    assert.equal(body.count, 1);
  } finally {
    mock.restore();
  }
});

test("GET /api/search with only a year returns an error-free empty list when nothing matches", async () => {
  const mock = installFetch(async () => json({ hits: [] }));
  try {
    const res = await worker.fetch(new Request(BASE + "/api/search?year=1999"), {}, {});
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.count, 0);
    assert.equal(body.year, "1999");
  } finally {
    mock.restore();
  }
});
