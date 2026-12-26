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

test("GET /api/episodes sorts strictly by year then season desc (Fall > Summer > Spring > Winter > bare year) then eId desc", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("load_latest_episodes")) {
      return json([
        { Anime: { AnimeId: "xOld", EN_Title: "Old 1996", Type: "SERIES", Premiered: "Winter 1996" }, Episode: { eId: "999", Episode: "100", Released: "NEW" } },
        { Anime: { AnimeId: "xBare26", EN_Title: "Bare 2026", Type: "SERIES", Premiered: "2026" }, Episode: { eId: "998", Episode: "5", Released: "NEW" } },
        { Anime: { AnimeId: "xWin26", EN_Title: "Winter 2026", Type: "SERIES", Premiered: "Winter 2026" }, Episode: { eId: "997", Episode: "12", Released: "NEW" } },
        { Anime: { AnimeId: "xSpr26", EN_Title: "Spring 2026", Type: "SERIES", Premiered: "Spring 2026" }, Episode: { eId: "996", Episode: "10", Released: "NEW" } },
        { Anime: { AnimeId: "xSum26", EN_Title: "Summer 2026", Type: "SERIES", Premiered: "Summer 2026" }, Episode: { eId: "995", Episode: "8", Released: "NEW" } },
        { Anime: { AnimeId: "xFall26A", EN_Title: "Fall 2026 A", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "500", Episode: "2", Released: "NEW" } },
        { Anime: { AnimeId: "xFall26B", EN_Title: "Fall 2026 B", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "510", Episode: "3", Released: "NEW" } },
        { Anime: { AnimeId: "xSum24", EN_Title: "Summer 2024", Type: "SERIES", Premiered: "Summer 2024" }, Episode: { eId: "994", Episode: "1", Released: "NEW" } },
      ]);
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/episodes?from=0"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(
      body.episodes.map((e) => e.anime.anime_id),
      ["xFall26B", "xFall26A", "xSum26", "xSpr26", "xWin26", "xBare26", "xSum24", "xOld"]
    );
  } finally {
    restore();
  }
});

test("GET /api/episodes keeps has_more=true when Animeify omits 1 deleted row (24 items)", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("load_latest_episodes")) {
      return json(
        Array.from({ length: 24 }, (_, i) => ({
          Anime: { AnimeId: `x${i}`, EN_Title: `Show ${i}`, Type: "SERIES", Premiered: "Fall 2026" },
          Episode: { eId: String(300 + i), Episode: "1", Released: "NEW" },
        }))
      );
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/episodes?from=200"), {}, {});
    const body = await res.json();
    assert.equal(body.count, 24);
    assert.equal(body.has_more, true);
  } finally {
    restore();
  }
});

test("GET /api/episodes?mode=season deduplicates and keeps global season order across batches", async () => {
  const restore = installFetch(async (url, init) => {
    if (url.includes("load_latest_episodes")) {
      const m = String(init.body || "").match(/From=(\d+)/);
      const from = m ? Number(m[1]) : 0;
      if (from === 0) {
        return json([
          { Anime: { AnimeId: "xSum1", EN_Title: "Sum 1", Type: "SERIES", Premiered: "Summer 2026" }, Episode: { eId: "900", Episode: "1", Released: "NEW" } },
          { Anime: { AnimeId: "xFall1", EN_Title: "Fall 1", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "800", Episode: "1", Released: "NEW" } },
        ]);
      }
      if (from === 25) {
        return json([
          { Anime: { AnimeId: "xFall1", EN_Title: "Fall 1", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "800", Episode: "1", Released: "NEW" } }, // dup
          { Anime: { AnimeId: "xFall2", EN_Title: "Fall 2", Type: "SERIES", Premiered: "Fall 2026" }, Episode: { eId: "700", Episode: "2", Released: "NEW" } },
          { Anime: { AnimeId: "xWin1", EN_Title: "Win 1", Type: "SERIES", Premiered: "Winter 2026" }, Episode: { eId: "600", Episode: "1", Released: "Feb 26, 2026" } },
        ]);
      }
      return json([]);
    }
    return json({});
  });
  try {
    const r = await worker.fetch(new Request(BASE + "/api/episodes?mode=season&from=0&limit=25"), {}, {});
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.equal(body.season_sorted, true);
    assert.deepEqual(
      body.episodes.map((e) => e.anime.anime_id),
      ["xFall1", "xFall2", "xSum1", "xWin1"]
    );
    assert.equal(body.episodes.find((e) => e.anime.anime_id === "xWin1").episode.exact_date, "2026-02-26");
  } finally {
    restore();
  }
});

test("GET /api/home includes public catalog with studio field preserved", async () => {
  const restore = installFetch(async (url, init) => {
    if (url.includes("load_latest_episodes")) return json([]);
    if (url.includes("load_latest_anime")) {
      const m = String(init.body || "").match(/From=(\d+)/);
      const from = m ? Number(m[1]) : 0;
      if (from === 0) {
        return json([
          { AnimeId: "xCat1", EN_Title: "Cat One", Type: "SERIES", Premiered: "Fall 2026", Genres: "Action", Studios: "MAPPA", Score: "8.5" },
        ]);
      }
      return json([]);
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/home"), {}, {});
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(body.catalog));
    assert.equal(body.catalog[0].anime_id, "xCat1");
    assert.equal(body.catalog[0].studio, "MAPPA");
  } finally {
    restore();
  }
});
