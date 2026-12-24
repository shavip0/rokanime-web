import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import worker from "../worker.js";

const BASE = "https://rokanime-worker.example";
const MP4 = Buffer.alloc(1000, 0x42);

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

test("aw: episode resolves through Pixeldrain (PD) and proxies with Range", async () => {
  const restore = installFetch((url, init) => {
    if (url.includes("episodes_summery/summery")) {
      return fsDoc({
        episodes: {
          arrayValue: {
            values: [{ mapValue: { fields: { doc_id: { stringValue: "003" } } } }],
          },
        },
      });
    }
    if (url.includes("servers2/all_servers")) {
      return fsDoc({
        servers: {
          arrayValue: {
            values: [
              { mapValue: { fields: {
                name: { stringValue: "PD" },
                quality: { stringValue: "1080p" },
                link: { stringValue: "https://pixeldrain.com/u/abc123" },
                visible: { booleanValue: true },
              } } },
            ],
          },
        },
      });
    }
    if (url.includes("pixeldrain.com/api/file/abc123")) {
      const range = init.headers && init.headers.Range;
      if (range === "bytes=0-0") {
        return new Response(null, { status: 206, headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-0/1000" } });
      }
      if (range) {
        const m = /bytes=(\d+)-(\d*)/.exec(range);
        const s = parseInt(m[1], 10), e = m[2] ? parseInt(m[2], 10) : MP4.length - 1;
        return new Response(MP4.subarray(s, e + 1), { status: 206, headers: { "Content-Type": "video/mp4", "Content-Range": `bytes ${s}-${e}/1000`, "Content-Length": String(e - s + 1) } });
      }
      return new Response(MP4, { status: 200, headers: { "Content-Type": "video/mp4", "Content-Length": "1000" } });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=aw:86%20Part%202&episode=3&quality=fhd", { headers: { Range: "bytes=10-19" } }),
      {}, {}
    );
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("Content-Range"), "bytes 10-19/1000");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, 10);
    assert.equal(buf.toString("hex"), MP4.subarray(10, 20).toString("hex"));
  } finally {
    restore();
  }
});

test("Animeify host failure falls back to Anime Witcher by title match", async () => {
  const restore = installFetch((url, init) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "3", OKLink: "deadOkId" }]);
    }
    if (url.includes("ok.ru/dk")) {
      return json({ error: "userNotFound" });
    }
    if (url.includes("Settings/search_service")) {
      return fsDoc({ app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } });
    }
    if (url.includes("algolia.net")) {
      return json({
        hits: [
          { objectID: "86 Part 2", name: "86 Part 2", details: { year: "2021" } },
        ],
      });
    }
    if (url.includes("86%20Part%202/episodes_summery/summery")) {
      return fsDoc({ episodes: { arrayValue: { values: [{ mapValue: { fields: { doc_id: { stringValue: "003" } } } }] } } });
    }
    if (url.includes("servers2/all_servers")) {
      return fsDoc({ servers: { arrayValue: { values: [
        { mapValue: { fields: {
          name: { stringValue: "PD" }, quality: { stringValue: "720p" },
          link: { stringValue: "https://pixeldrain.com/u/fb123" }, visible: { booleanValue: true },
        } } },
      ] } } });
    }
    if (url.includes("pixeldrain.com/api/file/fb123")) {
      return new Response(MP4, { status: 200, headers: { "Content-Type": "video/mp4", "Content-Length": "1000" } });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/resolve?animeId=x86&episode=3&title=86%202nd%20Season"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.source, "animewitcher");
    assert.equal(body.host, "pixeldrain");
  } finally {
    restore();
  }
});

test("GET /api/watch returns 502 with attempts when everything fails", async () => {
  const restore = installFetch((url) => {
    if (url.includes("load_episodes")) return json([{ Episode: "1", OKLink: "deadOkId" }]);
    if (url.includes("ok.ru/dk")) return json({ error: "userNotFound" });
    if (url.includes("firestore.googleapis.com")) return json({});
    if (url.includes("algolia.net")) return json({ hits: [] });
    if (url.includes("animeify.net")) return json([]);
    return json({});
  });
  try {
    const res = await worker.fetch(new Request(BASE + "/api/watch?animeId=xNope&episode=1&title=Nothing"), {}, {});
    assert.equal(res.status, 502);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    const body = await res.json();
    assert.match(body.error, /fallback failed|every host failed/);
  } finally {
    restore();
  }
});

test("GET /api/watch without animeId or episode is a 400", async () => {
  const res = await worker.fetch(new Request(BASE + "/api/watch?animeId=xSolo"), {}, {});
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /required/);
});
