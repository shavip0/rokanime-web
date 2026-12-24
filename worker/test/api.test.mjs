import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import worker from "../worker.js";

const BASE = "https://rokanime-worker.example";

function installFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    return handler(url, init || {});
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

function fsDoc(fields) {
  return json({ fields });
}

const ANA = { stringValue: "xSolo" };

test("GET /api/anime returns sorted episodes with host flags", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("load_episodes")) {
      return json([
        { Episode: "10", GDLink: "g", FRLowQ: "low" },
        { Episode: "2", GDFhdQ: "g2" },
        { Episode: "7.5", GDLink: "g75" },
      ]);
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/anime?id=xSolo&title=Solo%20Leveling"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.anime_id, "xSolo");
    assert.deepEqual(body.episodes.map((e) => e.episode), ["2", "7.5", "10"]);
    assert.equal(body.episodes[0].hosts.fhd, true);
    assert.equal(body.episodes[2].hosts.mega, false);
    assert.equal(body.source, "animeify");
  } finally {
    mock.restore();
  }
});

test("GET /api/anime for aw: uses Firestore summary and show-level host flags", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("anime_list/86%20Part%202/episodes_summery/summery")) {
      return fsDoc({
        episodes: {
          arrayValue: {
            values: [
              { mapValue: { fields: { doc_id: { stringValue: "001" }, name: { stringValue: "Ep 1" } } } },
              { mapValue: { fields: { doc_id: { stringValue: "003" }, name: { stringValue: "Ep 3" } } } },
            ],
          },
        },
      });
    }
    if (url.includes("anime_list/86%20Part%202") && !url.includes("/episodes")) {
      return fsDoc({
        name: { stringValue: "86 Part 2" },
        servers: { mapValue: { fields: { PD: { booleanValue: true }, MG: { booleanValue: true } } } },
      });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/anime?id=aw:86%20Part%202"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.source, "animewitcher");
    assert.equal(body.title, "86 Part 2");
    assert.deepEqual(body.episodes.map((e) => e.episode), ["1", "3"]);
    assert.equal(body.episodes[0].hosts.pixeldrain, true);
    assert.equal(body.episodes[0].hosts.mega, true);
  } finally {
    mock.restore();
  }
});

test("GET /api/anime without id is a 400", async () => {
  const res = await worker.fetch(new Request(BASE + "/api/anime"), {}, {});
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
});

test("GET /api/trailer resolves from Anime Witcher Firestore and returns embed/watch URLs", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("anime_list/86%20Part%202")) {
      return fsDoc({
        name: { stringValue: "86 Part 2" },
        mal_id: { stringValue: "48569" },
        youtube_video_id: { stringValue: "https://www.youtube.com/watch?v=Oo8ICn48l6E" },
      });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/trailer?id=aw:86%20Part%202"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.youtube_id, "Oo8ICn48l6E");
    assert.equal(body.embed_url, "https://www.youtube-nocookie.com/embed/Oo8ICn48l6E?rel=0");
    assert.equal(body.watch_url, "https://www.youtube.com/watch?v=Oo8ICn48l6E");
    assert.equal(body.source, "animewitcher");
  } finally {
    mock.restore();
  }
});

test("GET /api/trailer falls back to Jikan when no id is stored", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("animeify.net")) return json([]);
    if (url.includes("firestore.googleapis.com")) return json({ hits: [] });
    if (url.includes("jikan.moe/v4/anime?q=")) {
      return json({ data: [{ trailer: { youtube_id: "abc123XYZ89" } }] });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/trailer?id=xUnknown&title=Haikyuu"), {}, {});
    const body = await res.json();
    assert.equal(body.youtube_id, "abc123XYZ89");
    assert.equal(body.source, "jikan");
  } finally {
    mock.restore();
  }
});

test("GET /api/related returns relation siblings and excludes self", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("load_related_anime")) {
      return json([
        { AnimeId: "xSolo", EN_Title: "Solo Leveling" },
        { AnimeId: "xSolo2", EN_Title: "Solo Leveling Season 2" },
      ]);
    }
    if (url.includes("animeify.net")) return json([{ AnimeId: "xSolo", EN_Title: "Solo Leveling", RelationId: "SoloRel" }]);
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/related?id=xSolo&relation_id=SoloRel"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.relation_id, "SoloRel");
    assert.deepEqual(body.related.map((r) => r.anime_id), ["xSolo2"]);
  } finally {
    mock.restore();
  }
});

test("GET /api/related for aw: finds seasons by title prefix", async () => {
  const mock = installFetch(async (url) => {
    if (url.includes("Settings/search_service")) return fsDoc({ app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } });
    if (url.includes("algolia.net")) {
      return json({
        hits: [
          { objectID: "86 Part 1", name: "86" },
          { objectID: "86 Part 2", name: "86 Part 2" },
          { objectID: "86 Part 3", name: "86 Part 3" },
        ],
      });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/related?id=aw:86%20Part%202&title=86%20Part%202"), {}, {});
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(body.related.some((r) => r.anime_id === "aw:86 Part 1"));
    assert.ok(!body.related.some((r) => r.anime_id === "aw:86 Part 2"));
  } finally {
    mock.restore();
  }
});
