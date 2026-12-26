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

function fsDoc(fields) {
  return json({ fields });
}

const FAKE_MEGA_KEY = Buffer.alloc(32, 7).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

test("download=1 prefers Anime Witcher Pixeldrain 302 over Animeify Mega", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("load_episodes")) {
      return json([{ Episode: "1", FRFhdQ: "mf_dead", MALink: `HANDLE123!${FAKE_MEGA_KEY}` }]);
    }
    if (url.includes("mediafire.com")) {
      return new Response("forbidden", { status: 403 });
    }
    if (url.includes("g.api.mega.co.nz")) {
      return json([{ g: "https://mega-dl.example/file", s: 325822531 }]);
    }
    if (url.includes("Settings/search_service")) {
      return fsDoc({ app_id: { stringValue: "ALG" }, browseApiKey: { stringValue: "KEY" } });
    }
    if (url.includes("algolia.net")) {
      return json({
        hits: [{ objectID: "Arcane Season 2", name: "Arcane Season 2", details: { year: "2024" } }],
      });
    }
    if (url.includes("Arcane%20Season%202/episodes_summery/summery")) {
      return fsDoc({
        episodes: {
          arrayValue: {
            values: [{ mapValue: { fields: { doc_id: { stringValue: "001" } } } }],
          },
        },
      });
    }
    if (url.includes("servers2/all_servers")) {
      return fsDoc({
        servers: {
          arrayValue: {
            values: [
              {
                mapValue: {
                  fields: {
                    name: { stringValue: "PD" },
                    quality: { stringValue: "1080p" },
                    link: { stringValue: "https://pixeldrain.com/u/JnDikXwn" },
                    visible: { booleanValue: true },
                  },
                },
              },
            ],
          },
        },
      });
    }
    if (url.includes("pixeldrain.com/api/file/JnDikXwn")) {
      return new Response("forbidden", { status: 403 });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=xArcane2&episode=1&quality=fhd&title=Arcane%20Season%202&download=1"),
      {},
      {}
    );
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://pixeldrain.com/api/file/JnDikXwn?download");
  } finally {
    restore();
  }
});

test("alt=1 on AW-only title skips Pixeldrain to try a different host", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("animeify.net")) {
      return json([]);
    }
    if (url.includes("episodes_summery/summery")) {
      return fsDoc({
        episodes: {
          arrayValue: {
            values: [{ mapValue: { fields: { doc_id: { stringValue: "001" } } } }],
          },
        },
      });
    }
    if (url.includes("servers2/all_servers")) {
      return fsDoc({
        servers: {
          arrayValue: {
            values: [
              {
                mapValue: {
                  fields: {
                    name: { stringValue: "PD" },
                    quality: { stringValue: "1080p" },
                    link: { stringValue: "https://pixeldrain.com/u/OnlyPD" },
                    visible: { booleanValue: true },
                  },
                },
              },
              {
                mapValue: {
                  fields: {
                    name: { stringValue: "GD" },
                    quality: { stringValue: "1080p" },
                    link: { stringValue: "https://drive.google.com/file/d/GDFile123/view" },
                    visible: { booleanValue: true },
                  },
                },
              },
            ],
          },
        },
      });
    }
    if (url.includes("googleapis.com/drive/v3/files/GDFile123")) {
      return new Response(null, {
        status: 206,
        headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-0/123456" },
      });
    }
    if (url.includes("pixeldrain.com/api/file/OnlyPD")) {
      return new Response("forbidden", { status: 403 });
    }
    return json({});
  });
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/resolve?animeId=aw:SoloMovie&episode=movie&quality=fhd&alt=1"),
      {},
      {}
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.host, "drive");
    assert.equal(body.source, "animewitcher");
  } finally {
    restore();
  }
});

test("sw.js v24 bypasses /api/ and /healthz; app.js uses single download trigger and auto-switch", () => {
  const sw = fs.readFileSync(path.resolve("docs/sw.js"), "utf8");
  assert.match(sw, /rokanime-shell-v2[4-9]|rokanime-shell-v[3-9]\d/);
  assert.match(sw, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(sw, /url\.pathname === "\/healthz"/);

  const app = fs.readFileSync(path.resolve("docs/app.js"), "utf8");
  const fnMatch = app.match(/function triggerEpisodeDownload[\s\S]*?\n\}/);
  assert.ok(fnMatch, "triggerEpisodeDownload exists");
  assert.doesNotMatch(fnMatch[0], /fetch\(/, "download trigger should not send a duplicate Range fetch");
  assert.match(app, /function tryAutoSwitchAlt/);
  assert.match(app, /autoAltTried/);
});
